package expo.modules.mnemovoice

import expo.modules.kotlin.Promise
import expo.modules.kotlin.modules.Module
import expo.modules.kotlin.modules.ModuleDefinition
import java.io.File
import java.util.zip.GZIPInputStream

/** On-device speech to text with tinyasr, for JS (lib/phone-voice.ts). Nothing leaves the phone. */
class MnemoVoiceModule : Module() {
  private fun path(uri: String) = uri.removePrefix("file://")

  override fun definition() = ModuleDefinition {
    Name("MnemoVoice")

    Function("isAvailable") {
      return@Function TinyAsr.loaded && TinyAsr.available()
    }

    // pack: { main, mainLanguage, english?, vad, lid?, englishAbove }, file URIs or paths.
    AsyncFunction("transcribe") { audio: String, options: Map<String, Any?>, promise: Promise ->
      fun text(key: String) = (options[key] as? String)?.let { path(it) }
      val main = text("main")
      val vad = text("vad")
      if (main == null || vad == null) {
        promise.reject("ERR_PHONE_VOICE", "the speech pack's files weren't given", null)
        return@AsyncFunction
      }
      val pack = Pack(main, options["mainLanguage"] as? String ?: "bn", text("english"), vad, text("lid"))
      val englishAbove = (options["englishAbove"] as? Number)?.toDouble() ?: 1.1
      Engine.run({ Engine.write(path(audio), pack, englishAbove) }) { result ->
        result.fold(
          { w ->
            promise.resolve(
              mapOf("text" to w.text, "language" to w.language, "confidence" to w.confidence, "seconds" to w.seconds, "ms" to w.ms),
            )
          },
          { e -> promise.reject("ERR_PHONE_VOICE", e.message ?: e.javaClass.simpleName, e) },
        )
      }
    }

    // The packs are downloaded gzipped; tinyasr reads them unpacked.
    AsyncFunction("gunzip") { source: String, target: String, promise: Promise ->
      Engine.run({
        val out = File(path(target))
        val part = File(out.path + ".part")
        GZIPInputStream(File(path(source)).inputStream().buffered(1 shl 16)).use { input ->
          part.outputStream().buffered(1 shl 16).use { input.copyTo(it, 1 shl 16) }
        }
        if (out.exists()) out.delete()
        check(part.renameTo(out)) { "couldn't move the unpacked file into place" }
        out.length()
      }) { result ->
        result.fold({ size -> promise.resolve(size.toDouble()) }, { e -> promise.reject("ERR_PHONE_VOICE", e.message ?: "unpack failed", e) })
      }
    }

    AsyncFunction("release") { promise: Promise ->
      Engine.run({ Engine.release() }) { promise.resolve(null) }
    }
  }
}
