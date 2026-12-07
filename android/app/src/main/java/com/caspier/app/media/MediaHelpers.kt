package com.caspier.app.media

import android.annotation.SuppressLint
import android.content.Context
import android.graphics.Bitmap
import android.graphics.BitmapFactory
import android.graphics.Matrix
import android.media.AudioFormat
import android.media.AudioRecord
import android.media.ExifInterface
import android.media.MediaPlayer
import android.media.MediaRecorder
import android.net.Uri
import android.util.Base64
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.Job
import kotlinx.coroutines.isActive
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext
import java.io.ByteArrayOutputStream
import java.io.File
import java.nio.ByteBuffer
import java.nio.ByteOrder
import kotlin.math.sqrt

class VoiceRecorderHelper {
    private var recorder: AudioRecord? = null
    private var recordJob: Job? = null
    private var pcmBuffer: ByteArrayOutputStream? = null
    @Volatile
    private var recording = false

    @SuppressLint("MissingPermission")
    fun start(
        scope: CoroutineScope,
        onAmplitude: (Float) -> Unit,
        onMaxDurationReached: () -> Unit,
    ): Boolean {
        if (recording) return false
        val sampleRate = 16_000
        val minBuf = AudioRecord.getMinBufferSize(
            sampleRate,
            AudioFormat.CHANNEL_IN_MONO,
            AudioFormat.ENCODING_PCM_16BIT,
        )
        if (minBuf <= 0) return false
        val bufSize = maxOf(minBuf * 2, 4096)

        val ar = try {
            AudioRecord(
                MediaRecorder.AudioSource.MIC,
                sampleRate,
                AudioFormat.CHANNEL_IN_MONO,
                AudioFormat.ENCODING_PCM_16BIT,
                bufSize,
            )
        } catch (_: Throwable) {
            return false
        }

        if (ar.state != AudioRecord.STATE_INITIALIZED) {
            ar.release()
            return false
        }

        val out = ByteArrayOutputStream(sampleRate * 2 * 10)
        recorder = ar
        pcmBuffer = out
        recording = true
        ar.startRecording()

        val maxBytes = sampleRate * 2 * 45 // Cap at ~45s to stay well below server WAV limit
        recordJob = scope.launch(Dispatchers.IO) {
            val chunk = ByteArray(2048)
            while (isActive && recording) {
                val read = ar.read(chunk, 0, chunk.size)
                if (read > 0) {
                    out.write(chunk, 0, read)
                    val amp = computeRms(chunk, read)
                    withContext(Dispatchers.Main) {
                        onAmplitude(amp)
                    }
                    if (out.size() >= maxBytes) {
                        withContext(Dispatchers.Main) {
                            onMaxDurationReached()
                        }
                        break
                    }
                }
            }
        }
        return true
    }

    fun stopAndEncodeWavBase64(): String? {
        recording = false
        recordJob?.cancel()
        recordJob = null
        try {
            recorder?.stop()
        } catch (_: Throwable) {
        }
        try {
            recorder?.release()
        } catch (_: Throwable) {
        }
        recorder = null

        val pcm = pcmBuffer?.toByteArray()
        pcmBuffer = null
        if (pcm == null || pcm.size < 3200) return null // < 0.1s too short

        val wav = buildWav(pcm, sampleRate = 16_000, channels = 1, bitsPerSample = 16)
        return Base64.encodeToString(wav, Base64.NO_WRAP)
    }

    fun cancel() {
        recording = false
        recordJob?.cancel()
        recordJob = null
        try {
            recorder?.stop()
        } catch (_: Throwable) {
        }
        try {
            recorder?.release()
        } catch (_: Throwable) {
        }
        recorder = null
        pcmBuffer = null
    }

    private fun computeRms(pcm: ByteArray, len: Int): Float {
        if (len < 2) return 0f
        var sumSq = 0.0
        var samples = 0
        var i = 0
        while (i + 1 < len) {
            val lo = pcm[i].toInt() and 0xFF
            val hi = pcm[i + 1].toInt()
            val sample = (hi shl 8) or lo
            val norm = sample / 32768.0
            sumSq += norm * norm
            samples++
            i += 2
        }
        if (samples == 0) return 0f
        return (sqrt(sumSq / samples).toFloat() * 4.5f).coerceIn(0f, 1f)
    }

    private fun buildWav(pcm: ByteArray, sampleRate: Int, channels: Int, bitsPerSample: Int): ByteArray {
        val byteRate = sampleRate * channels * bitsPerSample / 8
        val blockAlign = channels * bitsPerSample / 8
        val totalDataLen = pcm.size + 36
        val header = ByteBuffer.allocate(44).order(ByteOrder.LITTLE_ENDIAN).apply {
            put("RIFF".toByteArray(Charsets.US_ASCII))
            putInt(totalDataLen)
            put("WAVE".toByteArray(Charsets.US_ASCII))
            put("fmt ".toByteArray(Charsets.US_ASCII))
            putInt(16)
            putShort(1.toShort())
            putShort(channels.toShort())
            putInt(sampleRate)
            putInt(byteRate)
            putShort(blockAlign.toShort())
            putShort(bitsPerSample.toShort())
            put("data".toByteArray(Charsets.US_ASCII))
            putInt(pcm.size)
        }.array()

        return ByteArray(44 + pcm.size).apply {
            System.arraycopy(header, 0, this, 0, 44)
            System.arraycopy(pcm, 0, this, 44, pcm.size)
        }
    }
}

object AudioPlaybackHelper {
    private var player: MediaPlayer? = null

    fun playWavBase64(context: Context, base64Audio: String, onFinished: () -> Unit = {}) {
        stop()
        val raw = try {
            Base64.decode(base64Audio, Base64.DEFAULT)
        } catch (_: Throwable) {
            onFinished()
            return
        }
        val tmp = try {
            File.createTempFile("caspier_tts_", ".wav", context.cacheDir).apply {
                writeBytes(raw)
            }
        } catch (_: Throwable) {
            onFinished()
            return
        }

        try {
            val mp = MediaPlayer()
            player = mp
            mp.setDataSource(tmp.absolutePath)
            mp.setOnCompletionListener {
                tmp.delete()
                stop()
                onFinished()
            }
            mp.setOnErrorListener { _, _, _ ->
                tmp.delete()
                stop()
                onFinished()
                true
            }
            mp.prepare()
            mp.start()
        } catch (_: Throwable) {
            tmp.delete()
            stop()
            onFinished()
        }
    }

    fun stop() {
        try {
            player?.stop()
        } catch (_: Throwable) {
        }
        try {
            player?.release()
        } catch (_: Throwable) {
        }
        player = null
    }
}

object ImagePickerHelper {
    suspend fun encodeQuestionImageBase64(context: Context, uri: Uri): String? =
        withContext(Dispatchers.IO) {
            val cr = context.contentResolver
            val orientation = try {
                cr.openInputStream(uri)?.use { stream ->
                    ExifInterface(stream).getAttributeInt(
                        ExifInterface.TAG_ORIENTATION,
                        ExifInterface.ORIENTATION_NORMAL,
                    )
                } ?: ExifInterface.ORIENTATION_NORMAL
            } catch (_: Throwable) {
                ExifInterface.ORIENTATION_NORMAL
            }

            val bounds = BitmapFactory.Options().apply { inJustDecodeBounds = true }
            cr.openInputStream(uri)?.use { BitmapFactory.decodeStream(it, null, bounds) }
            if (bounds.outWidth <= 0 || bounds.outHeight <= 0) return@withContext null

            var sample = 1
            val maxBound = maxOf(bounds.outWidth, bounds.outHeight)
            while (maxBound / sample > 1400) {
                sample *= 2
            }

            val decodeOpts = BitmapFactory.Options().apply { inSampleSize = sample }
            val decoded = cr.openInputStream(uri)?.use {
                BitmapFactory.decodeStream(it, null, decodeOpts)
            } ?: return@withContext null

            val rotated = rotateBitmap(decoded, orientation)
            val maxDim = maxOf(rotated.width, rotated.height)
            val scaled = if (maxDim > 1280) {
                val ratio = 1280f / maxDim.toFloat()
                Bitmap.createScaledBitmap(
                    rotated,
                    (rotated.width * ratio).toInt().coerceAtLeast(1),
                    (rotated.height * ratio).toInt().coerceAtLeast(1),
                    true,
                ).also {
                    if (it !== rotated) rotated.recycle()
                }
            } else {
                rotated
            }

            var quality = 82
            var bytes: ByteArray
            do {
                val out = ByteArrayOutputStream()
                scaled.compress(Bitmap.CompressFormat.JPEG, quality, out)
                bytes = out.toByteArray()
                quality -= 10
            } while (bytes.size > 750_000 && quality >= 40)

            scaled.recycle()
            if (bytes.isEmpty() || bytes.size > 950_000) return@withContext null
            Base64.encodeToString(bytes, Base64.NO_WRAP)
        }

    private fun rotateBitmap(bmp: Bitmap, orientation: Int): Bitmap {
        val deg = when (orientation) {
            ExifInterface.ORIENTATION_ROTATE_90 -> 90f
            ExifInterface.ORIENTATION_ROTATE_180 -> 180f
            ExifInterface.ORIENTATION_ROTATE_270 -> 270f
            else -> return bmp
        }
        val m = Matrix().apply { postRotate(deg) }
        return Bitmap.createBitmap(bmp, 0, 0, bmp.width, bmp.height, m, true).also {
            if (it !== bmp) bmp.recycle()
        }
    }
}
