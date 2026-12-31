package expo.modules.mnemoprobe

import android.content.Context
import android.content.pm.ApplicationInfo
import android.content.pm.PackageManager
import android.os.Build
import java.security.MessageDigest
import android.util.Base64
import com.google.mlkit.vision.codescanner.GmsBarcodeScanning
import java.math.BigInteger
import java.security.KeyFactory
import java.security.spec.MGF1ParameterSpec
import java.security.spec.RSAPublicKeySpec
import javax.crypto.Cipher
import javax.crypto.spec.OAEPParameterSpec
import javax.crypto.spec.PSource
import android.accounts.Account
import android.app.Activity
import android.app.KeyguardManager
import android.view.WindowManager
import com.google.android.gms.auth.api.identity.AuthorizationRequest
import com.google.android.gms.auth.api.identity.AuthorizationResult
import com.google.android.gms.auth.api.identity.Identity
import com.google.android.gms.common.api.Scope
import expo.modules.kotlin.Promise
import expo.modules.kotlin.functions.Queues
import expo.modules.kotlin.modules.Module
import expo.modules.kotlin.modules.ModuleDefinition

private const val REQUEST = 46317
private const val UNLOCK = 46318
private const val APP_DATA = "https://www.googleapis.com/auth/drive.appdata"
private const val PROBE_PACKAGE = "com.mnemo.app.syncprobe"

// Inspect the installed app signer, not the upload key or a JS-provided flag.
// No certificate history fallback after rotation. A new build must pin its signer.
@Suppress("DEPRECATION")
private fun productionClient(context: Context): String? {
  if (context.packageName != "com.mnemo.app" ||
      (context.applicationInfo.flags and ApplicationInfo.FLAG_DEBUGGABLE) != 0) return null
  return try {
    val pm = context.packageManager
    val pkg = context.packageName
    val meta = pm.getApplicationInfo(pkg, PackageManager.GET_META_DATA).metaData ?: return null
    val expected = meta.getString("com.mnemo.sync.SIGNER") ?: return null
    val signature = if (Build.VERSION.SDK_INT >= 28) {
      pm.getPackageInfo(pkg, PackageManager.GET_SIGNING_CERTIFICATES).signingInfo?.apkContentsSigners?.singleOrNull()
    } else {
      pm.getPackageInfo(pkg, PackageManager.GET_SIGNATURES).signatures?.singleOrNull()
    } ?: return null
    val digest = MessageDigest.getInstance("SHA-256").digest(signature.toByteArray())
      .joinToString("") { "%02x".format(it) }
    if (expected == "sha256/$digest") meta.getString("com.mnemo.sync.CLIENT")?.takeIf { it.isNotBlank() } else null
  } catch (_: Exception) { null }
}

class MnemoProbeModule : Module() {
  private fun allowed(context: Context) =
    context.packageName == PROBE_PACKAGE || productionClient(context) != null

  private var pending: Promise? = null
  private var unlock: Promise? = null

  private fun finish(result: AuthorizationResult?) {
    val promise = pending ?: return
    pending = null
    val token = result?.accessToken
    if (token.isNullOrEmpty() || result?.grantedScopes?.contains(APP_DATA) != true) {
      promise.reject("E_DRIVE_AUTH", "Drive app data permission unavailable. Check consent and the test OAuth registration.", null)
    } else {
      promise.resolve(token)
    }
  }

  override fun definition() = ModuleDefinition {
    Name("MnemoProbe")
    Constant("productionClient") { appContext.reactContext?.let { productionClient(it) } ?: "" }
    Constant("isProbe") { appContext.reactContext?.packageName == PROBE_PACKAGE }

    // Protect the code without requesting media access or observing screenshots.
    AsyncFunction("protectRecoveryScreen") { protect: Boolean ->
      val activity = appContext.currentActivity
      if (activity == null || !allowed(activity)) {
        false
      } else {
        val flag = WindowManager.LayoutParams.FLAG_SECURE
        if (protect) activity.window.addFlags(flag) else activity.window.clearFlags(flag)
        true
      }
    }.runOnQueue(Queues.MAIN)

    // Android 9/10 cannot combine strong biometrics and device credentials
    // in a BiometricPrompt. Use the system lock screen on older versions.
    AsyncFunction("confirmScreenLock") { promise: Promise ->
      val activity = appContext.currentActivity
      if (activity == null || !allowed(activity) || unlock != null) {
        promise.resolve(false)
        return@AsyncFunction
      }
      try {
        val lock = activity.getSystemService(KeyguardManager::class.java)
        @Suppress("DEPRECATION")
        val intent = lock?.createConfirmDeviceCredentialIntent("Confirm Mnemo access", null)
        if (lock?.isDeviceSecure != true || intent == null) {
          promise.resolve(false)
          return@AsyncFunction
        }
        unlock = promise
        activity.startActivityForResult(intent, UNLOCK)
      } catch (_: Exception) {
        unlock = null
        promise.resolve(false)
      }
    }.runOnQueue(Queues.MAIN)

    // Google Play services owns the camera UI. Mnemo never receives frames.
    AsyncFunction("scanBrowser") { promise: Promise ->
      val activity = appContext.currentActivity
      if (activity == null || !allowed(activity)) {
        promise.reject("E_PROBE", "Open Sync Lab.", null)
        return@AsyncFunction
      }
      GmsBarcodeScanning.getClient(activity).startScan()
        .addOnSuccessListener { result -> promise.resolve(result.rawValue ?: "") }
        .addOnCanceledListener { promise.resolve(null) }
        .addOnFailureListener { promise.reject("E_SCAN", "Scanner unavailable.", null) }
    }.runOnQueue(Queues.MAIN)

    AsyncFunction("sealBrowser") { modulus: String, payload: String ->
      require(appContext.reactContext?.let { allowed(it) } == true)
      require(modulus.length == 342 && payload.matches(Regex("[a-f0-9]{128}")))
      val n = BigInteger(1, Base64.decode(modulus, Base64.URL_SAFE or Base64.NO_PADDING or Base64.NO_WRAP))
      require(n.bitLength() == 2048 && n.testBit(0))
      val key = KeyFactory.getInstance("RSA").generatePublic(RSAPublicKeySpec(n, BigInteger.valueOf(65537L)))
      val cipher = Cipher.getInstance("RSA/ECB/OAEPWithSHA-256AndMGF1Padding")
      cipher.init(Cipher.ENCRYPT_MODE, key, OAEPParameterSpec("SHA-256", "MGF1", MGF1ParameterSpec.SHA256, PSource.PSpecified.DEFAULT))
      val bytes = ByteArray(64) { i -> payload.substring(i * 2, i * 2 + 2).toInt(16).toByte() }
      try {
        cipher.doFinal(bytes).joinToString("") { "%02x".format(it) }
      } finally {
        bytes.fill(0)
      }
    }

    // A headless WorkManager task must never open an account picker.
    AsyncFunction("authorizeQuietly") { email: String, promise: Promise ->
      val context = appContext.reactContext
      if (context == null || !allowed(context) || pending != null) {
        promise.resolve(null)
        return@AsyncFunction
      }
      try {
        val request = AuthorizationRequest.builder().setRequestedScopes(listOf(Scope(APP_DATA)))
        if (email.isNotEmpty()) request.setAccount(Account(email, "com.google"))
        Identity.getAuthorizationClient(context.applicationContext).authorize(request.build())
          .addOnFailureListener { promise.resolve(null) }
          .addOnSuccessListener { result ->
            val granted = !result.hasResolution() && result.grantedScopes?.contains(APP_DATA) == true
            promise.resolve(if (granted) result.accessToken else null)
          }
      } catch (_: Exception) {
        promise.resolve(null)
      }
    }.runOnQueue(Queues.MAIN)

    AsyncFunction("authorize") { promise: Promise ->
      val activity = appContext.currentActivity
      if (activity == null || !allowed(activity) || pending != null) {
        promise.reject("E_PROBE", "Open the lab app and try again.", null)
        return@AsyncFunction
      }
      pending = promise
      try {
        val request = AuthorizationRequest.builder()
          .setRequestedScopes(listOf(Scope(APP_DATA))).build()
        Identity.getAuthorizationClient(activity).authorize(request)
          .addOnFailureListener { finish(null) }
          .addOnSuccessListener { result ->
            if (!result.hasResolution()) {
              finish(result)
            } else {
              try {
                activity.startIntentSenderForResult(result.pendingIntent!!.intentSender, REQUEST, null, 0, 0, 0)
              } catch (_: Exception) {
                finish(null)
              }
            }
          }
      } catch (_: Exception) {
        finish(null)
      }
    }.runOnQueue(Queues.MAIN)

    OnActivityResult { activity, (code, result, data) ->
      if (code == UNLOCK) {
        val promise = unlock
        unlock = null
        promise?.resolve(result == Activity.RESULT_OK)
      }
      if (code == REQUEST && pending != null) {
        try {
          finish(if (result == Activity.RESULT_OK && data != null)
            Identity.getAuthorizationClient(activity).getAuthorizationResultFromIntent(data)
          else null)
        } catch (_: Exception) {
          finish(null)
        }
      }
    }
  }
}
