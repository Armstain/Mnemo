package expo.modules.mnemoprobe

import android.app.Activity
import com.google.android.gms.auth.api.identity.AuthorizationRequest
import com.google.android.gms.auth.api.identity.AuthorizationResult
import com.google.android.gms.auth.api.identity.Identity
import com.google.android.gms.common.api.Scope
import expo.modules.kotlin.Promise
import expo.modules.kotlin.functions.Queues
import expo.modules.kotlin.modules.Module
import expo.modules.kotlin.modules.ModuleDefinition

private const val REQUEST = 46317
private const val APP_DATA = "https://www.googleapis.com/auth/drive.appdata"
private const val PROBE_PACKAGE = "com.mnemo.app.syncprobe"

class MnemoProbeModule : Module() {
  private var pending: Promise? = null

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
