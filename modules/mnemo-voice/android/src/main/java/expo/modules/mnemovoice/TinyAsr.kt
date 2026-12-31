package expo.modules.mnemovoice

/** The JNI bridge (src/main/cpp/mnemo_voice.c). Call only from [Engine]'s thread. */
internal object TinyAsr {
  val loaded: Boolean = try {
    System.loadLibrary("mnemovoice")
    true
  } catch (e: Throwable) {
    false
  }

  /** Whether this build has the recognizer in it (scripts/build-tinyasr.sh ran before the build). */
  @JvmStatic external fun available(): Boolean

  @JvmStatic external fun loadModels(asrPath: String, vadPath: String): Long

  @JvmStatic external fun freeModels(handle: Long)

  @JvmStatic external fun loadLid(lidPath: String, vadPath: String): Long

  @JvmStatic external fun freeLid(handle: Long)

  /** "lang\tp", or null when no speech was heard. */
  @JvmStatic external fun detect(handle: Long, pcm: FloatArray, candidates: String): String?

  /** One JSON array of {"text","start","end"} per line, UTF-8. */
  @JvmStatic external fun transcribe(handle: Long, pcm: FloatArray, language: String, beam: Int): ByteArray
}
