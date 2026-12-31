// JNI bridge to tinyasr (on-device speech to text, github.com/dkaraush/tinyasr, Apache-2.0).
// Every call comes from one Kotlin thread (MnemoVoiceModule's executor), which is pinned to the big cores.
// Built without the library (no libtinyasr.a for this ABI), every function reports "not available".

#define _GNU_SOURCE
#include <jni.h>
#include <sched.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>

#ifdef HAVE_TINYASR
#include "tinyasr.h"
#include "tinylid.h"
#endif

#define FN(name) Java_expo_modules_mnemovoice_TinyAsr_##name

static void throw_error(JNIEnv *env, const char *message) {
  jclass cls = (*env)->FindClass(env, "java/lang/IllegalStateException");
  if (cls) (*env)->ThrowNew(env, cls, message);
}

JNIEXPORT jboolean JNICALL FN(available)(JNIEnv *env, jclass cls) {
#ifdef HAVE_TINYASR
  return JNI_TRUE;
#else
  return JNI_FALSE;
#endif
}

#ifdef HAVE_TINYASR

// The header's own recipe: steps wait for their slowest thread, so only the fastest cluster is used.
static int pin_to_big_cores(void) {
  int cap[CPU_SETSIZE], n = 0, max = 0, big = 0;
  for (; n < CPU_SETSIZE; n++) {
    char path[64];
    snprintf(path, sizeof path, "/sys/devices/system/cpu/cpu%d/cpu_capacity", n);
    FILE *f = fopen(path, "r");
    if (f == NULL) break;
    if (fscanf(f, "%d", &cap[n]) != 1) cap[n] = 0;
    fclose(f);
    if (cap[n] > max) max = cap[n];
  }
  cpu_set_t set;
  CPU_ZERO(&set);
  for (int i = 0; i < n; i++)
    if (max > 0 && cap[i] * 10 >= max * 9) {
      CPU_SET(i, &set);
      big++;
    }
  if (big > 0) sched_setaffinity(0, sizeof set, &set);
  return big;
}

static unsigned char *read_file(const char *path, size_t *len) {
  FILE *f = fopen(path, "rb");
  if (f == NULL) return NULL;
  fseek(f, 0, SEEK_END);
  long size = ftell(f);
  fseek(f, 0, SEEK_SET);
  unsigned char *buf = size > 0 ? malloc((size_t)size) : NULL;
  if (buf && fread(buf, 1, (size_t)size, f) != (size_t)size) {
    free(buf);
    buf = NULL;
  }
  fclose(f);
  *len = buf ? (size_t)size : 0;
  return buf;
}

JNIEXPORT jlong JNICALL FN(loadModels)(JNIEnv *env, jclass cls, jstring asr, jstring vad) {
  const char *asr_path = (*env)->GetStringUTFChars(env, asr, NULL);
  const char *vad_path = (*env)->GetStringUTFChars(env, vad, NULL);
  char err[512] = {0};
  tinyasr_models *m = tinyasr_load_file(asr_path, vad_path, err, sizeof err);
  (*env)->ReleaseStringUTFChars(env, asr, asr_path);
  (*env)->ReleaseStringUTFChars(env, vad, vad_path);
  if (m == NULL) {
    throw_error(env, err[0] ? err : "the speech model didn't load");
    return 0;
  }
  int big = pin_to_big_cores();
  // Telegram measured no gain past 2 threads on a Snapdragon 8 Elite's prime cores; 4 caps the rest.
  tinyasr_set_threads(m, big > 0 ? (big > 4 ? 4 : big) : 2);
  return (jlong)(intptr_t)m;
}

JNIEXPORT void JNICALL FN(freeModels)(JNIEnv *env, jclass cls, jlong handle) {
  tinyasr_free((tinyasr_models *)(intptr_t)handle);
}

JNIEXPORT jlong JNICALL FN(loadLid)(JNIEnv *env, jclass cls, jstring lid, jstring vad) {
  const char *lid_path = (*env)->GetStringUTFChars(env, lid, NULL);
  const char *vad_path = (*env)->GetStringUTFChars(env, vad, NULL);
  size_t lid_len = 0, vad_len = 0;
  unsigned char *lid_buf = read_file(lid_path, &lid_len);
  unsigned char *vad_buf = read_file(vad_path, &vad_len);
  (*env)->ReleaseStringUTFChars(env, lid, lid_path);
  (*env)->ReleaseStringUTFChars(env, vad, vad_path);
  TinylidModel *m = lid_buf ? tinylid_load(lid_buf, lid_len) : NULL;
  if (m && (vad_buf == NULL || tinylid_set_vad(m, vad_buf, vad_len) != 0)) {
    tinylid_free(m);
    m = NULL;
  }
  free(lid_buf);
  free(vad_buf);
  if (m == NULL) {
    throw_error(env, "the language model didn't load");
    return 0;
  }
  return (jlong)(intptr_t)m;
}

JNIEXPORT void JNICALL FN(freeLid)(JNIEnv *env, jclass cls, jlong handle) {
  tinylid_free((TinylidModel *)(intptr_t)handle);
}

// "lang<TAB>p", or null when there is no speech.
JNIEXPORT jstring JNICALL FN(detect)(JNIEnv *env, jclass cls, jlong handle, jfloatArray pcm, jstring candidates) {
  const char *cands = (*env)->GetStringUTFChars(env, candidates, NULL);
  jsize n = (*env)->GetArrayLength(env, pcm);
  jfloat *audio = (*env)->GetFloatArrayElements(env, pcm, NULL);
  char lang[32] = {0};
  float p = 0;
  int found = tinylid_detect((TinylidModel *)(intptr_t)handle, audio, (size_t)n, cands, lang, sizeof lang, &p);
  (*env)->ReleaseFloatArrayElements(env, pcm, audio, JNI_ABORT);
  (*env)->ReleaseStringUTFChars(env, candidates, cands);
  if (found != 1) return NULL;
  char out[64];
  snprintf(out, sizeof out, "%s\t%.3f", lang, p);
  return (*env)->NewStringUTF(env, out);
}

static int append(char **buf, size_t *len, size_t *cap, const char *s) {
  size_t add = strlen(s) + 1;
  if (*len + add + 1 > *cap) {
    size_t next = (*cap ? *cap * 2 : 4096);
    while (next < *len + add + 1) next *= 2;
    char *grown = realloc(*buf, next);
    if (grown == NULL) return 0;
    *buf = grown;
    *cap = next;
  }
  memcpy(*buf + *len, s, add - 1);
  *len += add - 1;
  (*buf)[(*len)++] = '\n';
  (*buf)[*len] = 0;
  return 1;
}

// One JSON array of {"text","start","end"} per line, as tinyasr_file_next gives them, as UTF-8 bytes
// (NewStringUTF wants modified UTF-8, and CheckJNI aborts on a 4-byte character).
JNIEXPORT jbyteArray JNICALL FN(transcribe)(JNIEnv *env, jclass cls, jlong handle, jfloatArray pcm, jstring language,
                                            jint beam) {
  const char *lang = (*env)->GetStringUTFChars(env, language, NULL);
  char err[512] = {0};
  tinyasr_file *f = tinyasr_file_new((tinyasr_models *)(intptr_t)handle, lang, (uint32_t)beam, err, sizeof err);
  (*env)->ReleaseStringUTFChars(env, language, lang);
  if (f == NULL) {
    throw_error(env, err[0] ? err : "couldn't start writing out");
    return NULL;
  }
  jsize n = (*env)->GetArrayLength(env, pcm);
  jfloat *audio = (*env)->GetFloatArrayElements(env, pcm, NULL);
  char *buf = NULL;
  size_t len = 0, cap = 0;
  int ok = 1;
  const size_t CHUNK = 16000;
  for (size_t i = 0; i < (size_t)n && ok; i += CHUNK) {
    size_t take = (size_t)n - i < CHUNK ? (size_t)n - i : CHUNK;
    tinyasr_file_push(f, audio + i, take);
    const char *piece;
    while (ok && (piece = tinyasr_file_next(f)) != NULL) ok = append(&buf, &len, &cap, piece);
  }
  (*env)->ReleaseFloatArrayElements(env, pcm, audio, JNI_ABORT);
  if (ok) {
    tinyasr_file_finish(f);
    const char *piece;
    while (ok && (piece = tinyasr_file_next(f)) != NULL) ok = append(&buf, &len, &cap, piece);
  }
  tinyasr_file_free(f);
  if (!ok) {
    free(buf);
    throw_error(env, "out of memory while writing out");
    return NULL;
  }
  jbyteArray result = (*env)->NewByteArray(env, (jsize)len);
  if (result && len > 0) (*env)->SetByteArrayRegion(env, result, 0, (jsize)len, (const jbyte *)buf);
  free(buf);
  return result;
}

#else

JNIEXPORT jlong JNICALL FN(loadModels)(JNIEnv *env, jclass cls, jstring asr, jstring vad) {
  throw_error(env, "this build has no on-device speech recognition");
  return 0;
}
JNIEXPORT void JNICALL FN(freeModels)(JNIEnv *env, jclass cls, jlong handle) {}
JNIEXPORT jlong JNICALL FN(loadLid)(JNIEnv *env, jclass cls, jstring lid, jstring vad) {
  throw_error(env, "this build has no on-device speech recognition");
  return 0;
}
JNIEXPORT void JNICALL FN(freeLid)(JNIEnv *env, jclass cls, jlong handle) {}
JNIEXPORT jstring JNICALL FN(detect)(JNIEnv *env, jclass cls, jlong handle, jfloatArray pcm, jstring candidates) {
  return NULL;
}
JNIEXPORT jbyteArray JNICALL FN(transcribe)(JNIEnv *env, jclass cls, jlong handle, jfloatArray pcm, jstring language,
                                            jint beam) {
  throw_error(env, "this build has no on-device speech recognition");
  return NULL;
}

#endif
