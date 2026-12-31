package expo.modules.mnemovoice

import android.media.AudioFormat
import android.media.MediaCodec
import android.media.MediaExtractor
import android.media.MediaFormat
import android.os.Build
import java.nio.ByteOrder

/** A recording (the app's .m4a, or anything Android can decode) as mono 16 kHz floats in [-1, 1]. */
internal object AudioDecoder {
  const val RATE = 16000
  private const val TIMEOUT_US = 10_000L

  fun decode(path: String): FloatArray {
    val extractor = MediaExtractor()
    var codec: MediaCodec? = null
    try {
      extractor.setDataSource(path)
      val track = (0 until extractor.trackCount).firstOrNull {
        extractor.getTrackFormat(it).getString(MediaFormat.KEY_MIME)?.startsWith("audio/") == true
      } ?: throw IllegalStateException("the recording has no sound in it")
      extractor.selectTrack(track)
      val format = extractor.getTrackFormat(track)
      var rate = format.getInteger(MediaFormat.KEY_SAMPLE_RATE)
      var channels = format.getInteger(MediaFormat.KEY_CHANNEL_COUNT)
      var float = false

      val decoder = MediaCodec.createDecoderByType(format.getString(MediaFormat.KEY_MIME)!!)
      codec = decoder
      decoder.configure(format, null, null, 0)
      decoder.start()

      var mono = FloatArray(RATE * 30)
      var count = 0
      val info = MediaCodec.BufferInfo()
      var inputDone = false
      while (true) {
        if (!inputDone) {
          val i = decoder.dequeueInputBuffer(TIMEOUT_US)
          if (i >= 0) {
            val n = extractor.readSampleData(decoder.getInputBuffer(i)!!, 0)
            if (n < 0) {
              decoder.queueInputBuffer(i, 0, 0, 0, MediaCodec.BUFFER_FLAG_END_OF_STREAM)
              inputDone = true
            } else {
              decoder.queueInputBuffer(i, 0, n, extractor.sampleTime, 0)
              extractor.advance()
            }
          }
        }
        val o = decoder.dequeueOutputBuffer(info, TIMEOUT_US)
        if (o == MediaCodec.INFO_OUTPUT_FORMAT_CHANGED) {
          val out = decoder.outputFormat
          rate = out.getInteger(MediaFormat.KEY_SAMPLE_RATE)
          channels = out.getInteger(MediaFormat.KEY_CHANNEL_COUNT)
          float = Build.VERSION.SDK_INT >= 24 && out.containsKey(MediaFormat.KEY_PCM_ENCODING) &&
            out.getInteger(MediaFormat.KEY_PCM_ENCODING) == AudioFormat.ENCODING_PCM_FLOAT
        } else if (o >= 0) {
          val buf = decoder.getOutputBuffer(o)!!.order(ByteOrder.nativeOrder())
          buf.position(info.offset)
          buf.limit(info.offset + info.size)
          val frames = info.size / ((if (float) 4 else 2) * channels.coerceAtLeast(1))
          if (count + frames > mono.size) mono = mono.copyOf(maxOf(mono.size * 2, count + frames))
          if (float) {
            val samples = buf.asFloatBuffer()
            for (f in 0 until frames) {
              var sum = 0f
              for (c in 0 until channels) sum += samples.get()
              mono[count++] = sum / channels
            }
          } else {
            val samples = buf.asShortBuffer()
            for (f in 0 until frames) {
              var sum = 0f
              for (c in 0 until channels) sum += samples.get()
              mono[count++] = sum / (channels * 32768f)
            }
          }
          decoder.releaseOutputBuffer(o, false)
          if (info.flags and MediaCodec.BUFFER_FLAG_END_OF_STREAM != 0) break
        }
      }
      return resample(mono, count, rate)
    } finally {
      try {
        codec?.stop()
      } catch (e: Exception) {
        // Never started.
      }
      codec?.release()
      extractor.release()
    }
  }

  /** To 16 kHz. Mnemo records at 16 kHz when it writes out on the phone, so this is usually a copy. */
  fun resample(input: FloatArray, count: Int, rate: Int): FloatArray {
    if (rate == RATE) return input.copyOf(count)
    val ratio = rate.toDouble() / RATE
    // Averaging over one output step keeps what's above 8 kHz from folding back into speech.
    val src = if (ratio > 1) {
      val width = ratio.toInt().coerceAtLeast(1)
      val smoothed = FloatArray(count)
      var sum = 0f
      for (i in 0 until count) {
        sum += input[i]
        if (i >= width) sum -= input[i - width]
        smoothed[i] = sum / minOf(i + 1, width)
      }
      smoothed
    } else {
      input
    }
    val n = (count / ratio).toInt()
    val out = FloatArray(n)
    for (i in 0 until n) {
      val pos = i * ratio
      val j = pos.toInt()
      val frac = (pos - j).toFloat()
      val a = src[minOf(j, count - 1)]
      val b = src[minOf(j + 1, count - 1)]
      out[i] = a + (b - a) * frac
    }
    return out
  }
}
