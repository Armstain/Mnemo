package expo.modules.mnemoreliability

import android.annotation.SuppressLint
import android.app.PendingIntent
import android.content.ComponentName
import android.content.Context
import android.content.Intent
import android.location.Location
import android.location.LocationManager
import android.net.ConnectivityManager
import android.net.NetworkCapabilities
import android.net.NetworkRequest
import android.net.wifi.WifiManager
import android.os.Build
import android.os.PersistableBundle

internal object PlaceSignals {
  const val ACTION_FIX = "expo.modules.mnemoreliability.PLACE_FIX"
  const val ACTION_WIFI = "expo.modules.mnemoreliability.PLACE_WIFI"
  const val UNKNOWN = 0
  const val IN = 1
  const val OUT = 2
  const val STALE = -1

  private const val RECEIVER = "expo.modules.taskManager.TaskBroadcastReceiver"
  private const val PREFS = "mnemo.place-signals"
  private const val FIX_CODE = 7101
  private const val WIFI_CODE = 7102
  private const val FIX_EVERY_MS = 120_000L
  private const val FIX_EVERY_M = 50f
  private const val ENTER_ACCURACY_M = 100f
  private const val EXIT_ACCURACY_M = 500f
  private const val FAR_M = 1_000f
  private const val FRESH_MS = 10 * 60_000L
  private const val LEARN_FRESH_MS = 2 * 60_000L
  private const val LEARN_WITHIN_MS = 30 * 60_000L
  private const val WIFI_QUIET_MS = 30 * 60_000L
  private const val INSIDE_STALE_MS = 12 * 60 * 60_000L

  private fun prefs(ctx: Context) = ctx.getSharedPreferences(PREFS, Context.MODE_PRIVATE)

  private fun intent(ctx: Context, action: String, code: Int): PendingIntent {
    val intent = Intent(action).setComponent(ComponentName(ctx, RECEIVER))
    val mutable = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S) PendingIntent.FLAG_MUTABLE else 0
    return PendingIntent.getBroadcast(ctx, code, intent, PendingIntent.FLAG_UPDATE_CURRENT or mutable)
  }

  private fun locations(ctx: Context) = ctx.getSystemService(Context.LOCATION_SERVICE) as? LocationManager

  @SuppressLint("MissingPermission")
  fun listen(ctx: Context) {
    runCatching {
      locations(ctx)?.requestLocationUpdates(LocationManager.PASSIVE_PROVIDER, FIX_EVERY_MS, FIX_EVERY_M, intent(ctx, ACTION_FIX, FIX_CODE))
    }.onFailure { GeofenceOutcomes.trace(ctx, "passive location refused: ${it.message}") }
    runCatching {
      val wifi = NetworkRequest.Builder().addTransportType(NetworkCapabilities.TRANSPORT_WIFI).build()
      ctx.getSystemService(ConnectivityManager::class.java)?.registerNetworkCallback(wifi, intent(ctx, ACTION_WIFI, WIFI_CODE))
    }.onFailure { GeofenceOutcomes.trace(ctx, "wifi watch refused: ${it.message}") }
  }

  fun quiet(ctx: Context) {
    runCatching { locations(ctx)?.removeUpdates(intent(ctx, ACTION_FIX, FIX_CODE)) }
    runCatching { ctx.getSystemService(ConnectivityManager::class.java)?.unregisterNetworkCallback(intent(ctx, ACTION_WIFI, WIFI_CODE)) }
  }

  fun saw(ctx: Context, id: String, inside: Boolean, at: Long): Int {
    val p = prefs(ctx)
    if (p.getLong("sideAt:$id", 0) > at) return STALE
    val before = p.getInt("side:$id", UNKNOWN)
    p.edit().putInt("side:$id", if (inside) IN else OUT).putLong("sideAt:$id", at).apply()
    if (inside && System.currentTimeMillis() - at < LEARN_FRESH_MS) currentBssid(ctx)?.let { learn(ctx, it, id) }
    return before
  }

  fun onFix(
    ctx: Context,
    fix: Location,
    regions: Map<String, PersistableBundle>,
    dispatch: (id: String, inside: Boolean, at: Long, source: String) -> Unit,
  ) {
    if (!fix.hasAccuracy()) return
    val acc = fix.accuracy
    val here = currentBssid(ctx)
    for ((id, r) in regions) {
      val radius = r.getDouble("radius").toFloat()
      val d = distance(fix, r)
      val inside = when {
        d <= radius && acc <= maxOf(radius, ENTER_ACCURACY_M) -> true
        d - acc > radius && acc <= EXIT_ACCURACY_M -> false
        else -> continue
      }
      if (!inside && here != null && d - acc > radius + FAR_M && prefs(ctx).getString("wifi:$here", null) == id) forget(ctx, here, id)
      val before = saw(ctx, id, inside, fix.time)
      if (before != UNKNOWN && before != STALE && before != (if (inside) IN else OUT)) dispatch(id, inside, fix.time, "location")
    }
  }

  fun onWifi(
    ctx: Context,
    regions: Map<String, PersistableBundle>,
    dispatch: (id: String, inside: Boolean, at: Long, source: String) -> Unit,
  ) {
    val bssid = currentBssid(ctx) ?: return
    val p = prefs(ctx)
    val now = System.currentTimeMillis()
    val id = p.getString("wifi:$bssid", null)
    if (id == null) {
      regions.keys
        .firstOrNull { p.getInt("side:$it", UNKNOWN) == IN && now - p.getLong("sideAt:$it", 0) < LEARN_WITHIN_MS }
        ?.let { learn(ctx, bssid, it) }
      return
    }
    val region = regions[id] ?: return
    if (now - p.getLong("wifiAt:$id", 0) < WIFI_QUIET_MS) return
    if (p.getInt("side:$id", UNKNOWN) == IN && now - p.getLong("sideAt:$id", 0) < INSIDE_STALE_MS) return
    @SuppressLint("MissingPermission")
    val last = runCatching { locations(ctx)?.getLastKnownLocation(LocationManager.PASSIVE_PROVIDER) }.getOrNull()
    if (last != null && now - last.time < FRESH_MS && distance(last, region) - last.accuracy > region.getDouble("radius") + FAR_M) {
      forget(ctx, bssid, id)
      return
    }
    p.edit().putLong("wifiAt:$id", now).apply()
    saw(ctx, id, true, now)
    dispatch(id, true, now, "wifi")
  }

  @SuppressLint("MissingPermission")
  fun leftSince(ctx: Context, region: PersistableBundle, at: Long): Boolean {
    val last = runCatching { locations(ctx)?.getLastKnownLocation(LocationManager.PASSIVE_PROVIDER) }.getOrNull() ?: return false
    return last.time > at && last.hasAccuracy() && last.accuracy <= EXIT_ACCURACY_M &&
      distance(last, region) - last.accuracy > region.getDouble("radius")
  }

  private fun learn(ctx: Context, bssid: String, id: String) {
    val p = prefs(ctx)
    if (p.getString("wifi:$bssid", null) == id) return
    p.edit().putString("wifi:$bssid", id).apply()
    GeofenceOutcomes.trace(ctx, "wifi learned for p:${id.takeLast(4)}")
  }

  private fun forget(ctx: Context, bssid: String, id: String) {
    prefs(ctx).edit().remove("wifi:$bssid").apply()
    GeofenceOutcomes.trace(ctx, "wifi forgotten for p:${id.takeLast(4)}: seen far away")
  }

  private fun distance(fix: Location, r: PersistableBundle): Float {
    val out = FloatArray(1)
    Location.distanceBetween(fix.latitude, fix.longitude, r.getDouble("latitude"), r.getDouble("longitude"), out)
    return out[0]
  }

  @Suppress("DEPRECATION")
  private fun currentBssid(ctx: Context): String? {
    val wifi = ctx.applicationContext.getSystemService(Context.WIFI_SERVICE) as? WifiManager ?: return null
    val bssid = runCatching { wifi.connectionInfo?.bssid }.getOrNull() ?: return null
    return bssid.lowercase().takeIf { it != "02:00:00:00:00:00" && it != "00:00:00:00:00:00" }
  }
}
