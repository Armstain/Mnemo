package expo.modules.mnemoprobe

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

class MnemoProbeModule : Module() {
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
    Constant("isProbe") { appContext.reactContext?.packageName == PROBE_PACKAGE }

    // Protect the code without requesting media access or observing screenshots.
    AsyncFunction("protectRecoveryScreen") { protect: Boolean ->
      val activity = appContext.currentActivity
      if (activity == null || activity.packageName != PROBE_PACKAGE) {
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
      if (activity == null || activity.packageName != PROBE_PACKAGE || unlock != null) {
        promise.resolve(false)
        return@AsyncFunction
      }
      try {
        val lock = activity.getSystemService(KeyguardManager::class.java)
        @Suppress("DEPRECATION")
        val intent = lock?.createConfirmDeviceCredentialIntent("View Mnemo recovery code", null)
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

    // A headless WorkManager task must never open an account picker.
    AsyncFunction("authorizeQuietly") { email: String, promise: Promise ->
      val context = appContext.reactContext
      if (context == null || context.packageName != PROBE_PACKAGE || pending != null) {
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
      if (activity == null || activity.packageName != PROBE_PACKAGE || pending != null) {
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
