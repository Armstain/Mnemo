package expo.modules.mnemoreliability

import android.Manifest
import android.app.PendingIntent
import android.app.job.JobParameters
import android.app.job.JobService
import android.content.Context
import android.content.Intent
import android.content.pm.PackageManager
import android.location.Location
import android.location.LocationManager
import android.os.Build
import android.os.Bundle
import android.os.PersistableBundle
import android.util.Log
import com.google.android.gms.common.api.ApiException
import com.google.android.gms.location.Geofence
import com.google.android.gms.location.GeofenceStatusCodes
import com.google.android.gms.location.GeofencingClient
import com.google.android.gms.location.GeofencingEvent
import com.google.android.gms.location.GeofencingRequest
import com.google.android.gms.location.LocationServices
import expo.modules.interfaces.taskManager.TaskConsumer
import expo.modules.interfaces.taskManager.TaskConsumerInterface
import expo.modules.interfaces.taskManager.TaskInterface
import expo.modules.interfaces.taskManager.TaskManagerUtilsInterface

/**
 * Mnemo's geofences, registered through expo-task-manager like expo-location's own
 * GeofencingTaskConsumer (same event delivery to the `mnemo-geofence` JS task, same restore
 * after a restart), with the part expo-location leaves out: Android's answer. Every
 * registration records an outcome (GeofenceOutcomes), success or the reason it failed.
 * See docs/plans/2026-11-root-fixes.md, A.
 *
 * The task manager stores this class's name and re-creates it by reflection after a restart:
 * keep the name, and the keep rule in proguard-rules.pro.
 */
class MnemoGeofencingConsumer(context: Context, taskManagerUtils: TaskManagerUtilsInterface?) :
  TaskConsumer(context, taskManagerUtils), TaskConsumerInterface {

  private var task: TaskInterface? = null
  private var pendingIntent: PendingIntent? = null
  private var client: GeofencingClient? = null
  private var regions: MutableMap<String, PersistableBundle> = HashMap()

  override fun taskType(): String = "geofencing"

  override fun didRegister(task: TaskInterface) {
    this.task = task
    start()
  }

  override fun didUnregister() {
    stop()
    context?.applicationContext?.let { PlaceSignals.quiet(it) }
    task = null
    pendingIntent = null
    client = null
    regions.clear()
  }

  override fun setOptions(options: Map<String, Any>) {
    super.setOptions(options)
    stop()
    start()
  }

  override fun canReceiveCustomBroadcast(action: String?): Boolean =
    action == PlaceSignals.ACTION_FIX || action == PlaceSignals.ACTION_WIFI

  override fun didReceiveBroadcast(intent: Intent) {
    val ctx = context?.applicationContext ?: return
    when (intent.action) {
      PlaceSignals.ACTION_FIX, PlaceSignals.ACTION_WIFI -> {
        if (task == null || regions.isEmpty()) return
        if (geofencesDropped(ctx)) {
          GeofenceOutcomes.trace(ctx, "location is back: setting geofences again")
          start()
        }
        val send = { id: String, inside: Boolean, at: Long, source: String -> dispatch(ctx, id, inside, at, source) }
        if (intent.action == PlaceSignals.ACTION_WIFI) return PlaceSignals.onWifi(ctx, regions, send)
        @Suppress("DEPRECATION")
        val fix = intent.getParcelableExtra<Location>(LocationManager.KEY_LOCATION_CHANGED) ?: return
        return PlaceSignals.onFix(ctx, fix, regions, send)
      }
    }
    val event = GeofencingEvent.fromIntent(intent)
    if (event == null) {
      context?.let { GeofenceOutcomes.trace(it, "heard a broadcast with no geofencing event") }
      return
    }
    context?.let { ctx ->
      val what = if (event.hasError()) "error ${event.errorCode}" else when (event.geofenceTransition) {
        Geofence.GEOFENCE_TRANSITION_ENTER -> "enter"
        Geofence.GEOFENCE_TRANSITION_EXIT -> "exit"
        else -> "transition ${event.geofenceTransition}"
      }
      val ids = event.triggeringGeofences.orEmpty().joinToString(",") { "p:${it.requestId.takeLast(4)}" }
      val known = event.triggeringGeofences.orEmpty().count { regions.containsKey(it.requestId) }
      GeofenceOutcomes.trace(ctx, "heard $what $ids (task ${if (task != null) "ready" else "missing"}, $known/${regions.size} known)")
    }
    if (event.hasError()) {
      // Android stopped watching (usually "not available": location accuracy turned off). Its
      // geofences are gone until set again; say so, and tell the JS task as expo-location does.
      val code = event.errorCode
      context?.let { GeofenceOutcomes.record(it, "dropped", regions.size, restored = false, code = code, message = errorText(code)) }
      task?.execute(null, Error(errorText(code)))
      return
    }
    val eventType = when (event.geofenceTransition) {
      Geofence.GEOFENCE_TRANSITION_ENTER -> EVENT_ENTER
      Geofence.GEOFENCE_TRANSITION_EXIT -> EVENT_EXIT
      else -> return
    }
    val inside = eventType == EVENT_ENTER
    val at = event.triggeringLocation?.time ?: System.currentTimeMillis()
    for (geofence in event.triggeringGeofences ?: return) {
      val region = regions[geofence.requestId] ?: continue
      if (inside && System.currentTimeMillis() - at > LATE_MS && PlaceSignals.leftSince(ctx, region, at)) {
        GeofenceOutcomes.trace(ctx, "late enter p:${geofence.requestId.takeLast(4)} dropped: already outside")
        PlaceSignals.saw(ctx, geofence.requestId, false, System.currentTimeMillis())
        continue
      }
      PlaceSignals.saw(ctx, geofence.requestId, inside, at)
      dispatch(ctx, geofence.requestId, inside, at, "geofence")
    }
  }

  private fun dispatch(ctx: Context, id: String, inside: Boolean, at: Long, source: String) {
    val region = PersistableBundle(regions[id] ?: return)
    region.putInt("state", if (inside) STATE_INSIDE else STATE_OUTSIDE)
    val data = PersistableBundle()
    data.putInt("eventType", if (inside) EVENT_ENTER else EVENT_EXIT)
    data.putLong("at", at)
    data.putString("source", source)
    data.putPersistableBundle("region", region)
    if (source != "geofence") GeofenceOutcomes.trace(ctx, "$source: ${if (inside) "enter" else "exit"} p:${id.takeLast(4)}")
    taskManagerUtils.scheduleJob(ctx, task, listOf(data))
  }

  private fun geofencesDropped(ctx: Context): Boolean {
    val state = GeofenceOutcomes.read(ctx)?.get("state")
    return (state == "dropped" || state == "no-provider") && permitted(ctx) && locationOn(ctx)
  }

  override fun didExecuteJob(jobService: JobService, params: JobParameters): Boolean {
    val ctx = context?.applicationContext
    val current = task ?: run {
      ctx?.let { GeofenceOutcomes.trace(it, "job ran without a task") }
      return false
    }
    val items = taskManagerUtils.extractDataFromJobParams(params)
    ctx?.let { GeofenceOutcomes.trace(it, "job ran: ${items.size} for JS") }
    for (item in items) {
      val region = Bundle()
      region.putAll(item.getPersistableBundle("region"))
      val bundle = Bundle()
      bundle.putInt("eventType", item.getInt("eventType"))
      bundle.putDouble("at", item.getLong("at").toDouble())
      bundle.putString("source", item.getString("source") ?: "geofence")
      bundle.putBundle("region", region)
      current.execute(bundle, null) {
        ctx?.let { GeofenceOutcomes.trace(it, "JS finished") }
        jobService.jobFinished(params, false)
      }
    }
    // Still running: the callback above finishes the job once JS is done.
    return true
  }

  private fun start() {
    val ctx = context?.applicationContext ?: return
    val restored = !GeofenceOutcomes.fromApp
    GeofenceOutcomes.fromApp = false

    val fences = ArrayList<Geofence>()
    regions = HashMap()
    val list = (task?.options?.get("regions") as? List<*>).orEmpty().mapNotNull { it as? Map<*, *> }
    for (r in list) {
      val id = r["identifier"] as? String ?: continue
      val latitude = (r["latitude"] as? Number)?.toDouble() ?: continue
      val longitude = (r["longitude"] as? Number)?.toDouble() ?: continue
      val radius = (r["radius"] as? Number)?.toFloat() ?: continue
      fences.add(
        Geofence.Builder()
          .setRequestId(id)
          .setCircularRegion(latitude, longitude, radius)
          .setExpirationDuration(Geofence.NEVER_EXPIRE)
          .setTransitionTypes(Geofence.GEOFENCE_TRANSITION_ENTER or Geofence.GEOFENCE_TRANSITION_EXIT)
          .build(),
      )
      regions[id] = PersistableBundle().apply {
        putString("identifier", id)
        putDouble("latitude", latitude)
        putDouble("longitude", longitude)
        putDouble("radius", radius.toDouble())
        putInt("state", STATE_UNKNOWN)
      }
    }

    if (fences.isEmpty()) {
      PlaceSignals.quiet(ctx)
      return GeofenceOutcomes.record(ctx, "off", 0, restored)
    }
    if (!permitted(ctx)) return GeofenceOutcomes.record(ctx, "no-permission", fences.size, restored)
    PlaceSignals.listen(ctx)
    if (!locationOn(ctx)) return GeofenceOutcomes.record(ctx, "no-provider", fences.size, restored)

    val intent = taskManagerUtils.createTaskIntent(ctx, task)
    val request = GeofencingRequest.Builder()
      .setInitialTrigger(GeofencingRequest.INITIAL_TRIGGER_ENTER or GeofencingRequest.INITIAL_TRIGGER_EXIT)
      .addGeofences(fences)
      .build()
    val geofencing = LocationServices.getGeofencingClient(ctx)
    pendingIntent = intent
    client = geofencing
    try {
      geofencing.addGeofences(request, intent)
        .addOnSuccessListener { GeofenceOutcomes.record(ctx, "ok", fences.size, restored) }
        .addOnFailureListener { e ->
          val code = (e as? ApiException)?.statusCode
          Log.w(TAG, "Android refused the geofences", e)
          GeofenceOutcomes.record(ctx, "refused", fences.size, restored, code, errorText(code))
        }
    } catch (e: SecurityException) {
      GeofenceOutcomes.record(ctx, "no-permission", fences.size, restored, message = e.message)
    }
  }

  private fun stop() {
    pendingIntent?.let {
      client?.removeGeofences(it)
      it.cancel()
    }
    pendingIntent = null
  }

  private fun permitted(ctx: Context): Boolean {
    val fine = ctx.checkSelfPermission(Manifest.permission.ACCESS_FINE_LOCATION) == PackageManager.PERMISSION_GRANTED
    val background = Build.VERSION.SDK_INT < Build.VERSION_CODES.Q ||
      ctx.checkSelfPermission(Manifest.permission.ACCESS_BACKGROUND_LOCATION) == PackageManager.PERMISSION_GRANTED
    return fine && background
  }

  private fun locationOn(ctx: Context): Boolean {
    val manager = ctx.getSystemService(Context.LOCATION_SERVICE) as? LocationManager ?: return true
    return if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.P) {
      manager.isLocationEnabled
    } else {
      manager.isProviderEnabled(LocationManager.GPS_PROVIDER) || manager.isProviderEnabled(LocationManager.NETWORK_PROVIDER)
    }
  }

  companion object {
    private const val TAG = "MnemoGeofencing"
    private const val LATE_MS = 5 * 60_000L

    // The values expo-location's JS (GeofencingEventType, GeofencingRegionState) uses, which
    // lib/geofence-task.ts reads: the events reach JS exactly as before.
    private const val EVENT_ENTER = 1
    private const val EVENT_EXIT = 2
    private const val STATE_UNKNOWN = 0
    private const val STATE_INSIDE = 1
    private const val STATE_OUTSIDE = 2

    fun errorText(code: Int?): String = when (code) {
      GeofenceStatusCodes.GEOFENCE_NOT_AVAILABLE -> "Geofencing not available."
      GeofenceStatusCodes.GEOFENCE_TOO_MANY_GEOFENCES -> "Too many geofences."
      GeofenceStatusCodes.GEOFENCE_TOO_MANY_PENDING_INTENTS -> "Too many pending intents."
      // GEOFENCE_INSUFFICIENT_LOCATION_PERMISSION, GEOFENCE_REQUEST_TOO_FREQUENT: by value, as
      // older Play Services builds don't name them.
      1004 -> "Insufficient location permission."
      1005 -> "Requests too frequent."
      null -> "Unknown geofencing error."
      else -> "Geofencing error $code."
    }
  }
}
