package expo.modules.mnemovoice

import org.json.JSONArray
import java.util.concurrent.Executors
import java.util.concurrent.ScheduledFuture
import java.util.concurrent.TimeUnit

/** What one recording came out as. */
internal data class Written(val text: String, val language: String, val confidence: Double, val seconds: Double, val ms: Long)

/** The pack's files on the phone. [english] and [lid] are optional: without them every note is read as [mainLanguage]. */
internal data class Pack(
  val main: String,
  val mainLanguage: String,
  val english: String?,
  val vad: String,
  val lid: String?,
)

/**
 * Runs tinyasr on one thread: the native calls aren't thread-safe per object, and the bridge pins that thread to the
 * phone's big cores. One recognizer model (~120 MB of RAM) is kept between notes, and freed after a while unused.
 */
internal object Engine {
  private const val IDLE_SECONDS = 120L
  // Full-context passes' beam width: the library's default and Telegram's benchmark setting.
  private const val BEAM = 4

  private val thread = Executors.newSingleThreadScheduledExecutor { r -> Thread(r, "mnemo-voice").apply { priority = Thread.MAX_PRIORITY } }
  private var models = 0L
  private var modelsPath: String? = null
  private var lid = 0L
  private var lidPath: String? = null
  private var idle: ScheduledFuture<*>? = null

  fun <T> run(job: () -> T, done: (Result<T>) -> Unit) {
    thread.execute {
      idle?.cancel(false)
      val result = runCatching(job)
      idle = thread.schedule(Runnable { release() }, IDLE_SECONDS, TimeUnit.SECONDS)
      done(result)
    }
  }

  fun release() {
    if (models != 0L) TinyAsr.freeModels(models)
    if (lid != 0L) TinyAsr.freeLid(lid)
    models = 0L
    modelsPath = null
    lid = 0L
    lidPath = null
  }

  private fun modelsFor(path: String, vad: String): Long {
    if (modelsPath == path && models != 0L) return models
    // One at a time: two loaded would double the memory.
    if (models != 0L) TinyAsr.freeModels(models)
    models = 0L
    modelsPath = null
    models = TinyAsr.loadModels(path, vad)
    modelsPath = path
    return models
  }

  private fun lidFor(path: String, vad: String): Long {
    if (lidPath == path && lid != 0L) return lid
    if (lid != 0L) TinyAsr.freeLid(lid)
    lid = TinyAsr.loadLid(path, vad)
    lidPath = path
    return lid
  }

  /** Must run on [thread] (through [run]). */
  fun write(audioPath: String, pack: Pack, englishAbove: Double): Written {
    check(TinyAsr.loaded && TinyAsr.available()) { "this build has no on-device speech recognition" }
    val started = System.currentTimeMillis()
    val pcm = AudioDecoder.decode(audioPath)
    val seconds = pcm.size / AudioDecoder.RATE.toDouble()
    if (pcm.isEmpty()) return Written("", pack.mainLanguage, 0.0, 0.0, System.currentTimeMillis() - started)

    // Mixed Bangla and English is written best by the Bangla model (English words included), so English takes over
    // only when the language model is sure the whole note is English.
    var language = pack.mainLanguage
    var confidence = 1.0
    if (pack.english != null && pack.lid != null) {
      val heard = TinyAsr.detect(lidFor(pack.lid, pack.vad), pcm, "${pack.mainLanguage},en")
      if (heard == null) return Written("", pack.mainLanguage, 0.0, seconds, System.currentTimeMillis() - started)
      val (lang, p) = heard.split('\t').let { it[0] to (it.getOrNull(1)?.toDoubleOrNull() ?: 0.0) }
      confidence = p
      if (lang == "en" && p >= englishAbove) language = "en"
    }
    val path = if (language == "en") pack.english!! else pack.main
    val raw = String(TinyAsr.transcribe(modelsFor(path, pack.vad), pcm, language, BEAM), Charsets.UTF_8)
    return Written(join(raw), language, confidence, seconds, System.currentTimeMillis() - started)
  }

  /** The words of every piece, with single spaces. */
  fun join(raw: String): String {
    val words = ArrayList<String>()
    for (line in raw.lineSequence()) {
      if (line.isBlank()) continue
      val piece = JSONArray(line)
      for (i in 0 until piece.length()) {
        val text = piece.optJSONObject(i)?.optString("text")?.trim().orEmpty()
        if (text.isNotEmpty()) words.add(text)
      }
    }
    return words.joinToString(" ")
  }
}
