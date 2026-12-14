package app.tauri.exominddictation

import android.Manifest
import android.app.Activity
import android.content.Intent
import android.content.pm.PackageManager
import android.os.Build
import android.os.Bundle
import android.os.Handler
import android.os.Looper
import android.speech.RecognitionListener
import android.speech.RecognitionSupport
import android.speech.RecognitionSupportCallback
import android.speech.RecognizerIntent
import android.speech.SpeechRecognizer
import app.tauri.annotation.Command
import app.tauri.annotation.InvokeArg
import app.tauri.annotation.Permission
import app.tauri.annotation.PermissionCallback
import app.tauri.annotation.TauriPlugin
import app.tauri.plugin.Invoke
import app.tauri.plugin.JSObject
import app.tauri.plugin.Plugin

@InvokeArg
class DictationRequest {
    lateinit var requestId: String
    lateinit var action: String
    lateinit var language: String
    var network: Boolean = false
    var pauseForMs: Long = 4_000
    var minimumMs: Long = 4_000
    var timeoutMs: Long = 60_000
}

@TauriPlugin(permissions = [Permission(strings = [Manifest.permission.RECORD_AUDIO], alias = "microphone")])
class DictationPlugin(private val activity: Activity) : Plugin(activity) {
    private val main = Handler(Looper.getMainLooper())
    private var current: Attempt? = null
    private var permission: Invoke? = null
    private var stopped = false
    private val cancelled = LinkedHashSet<String>()
    private var cancelProbe: (() -> Unit)? = null

    private fun failure(id: String, code: String): JSObject = JSObject()
        .put("requestId", id).put("phase", "failed").put("code", code)

    @Command
    fun control(invoke: Invoke) {
        val request = invoke.parseArgs(DictationRequest::class.java)
        activity.runOnUiThread {
            val id = request.requestId
            val existing = current
            if (request.action == "probe") {
                val available = Attempt(request).available()
                if (!available) invoke.resolve(failure(id, if (request.network) "unavailable" else "offline_unavailable"))
                else if (!request.network && Build.VERSION.SDK_INT >= 33 && existing?.active != true && !stopped) {
                    probeLanguage(request, invoke)
                } else invoke.resolve(JSObject().put("requestId", id).put("phase", "available"))
                return@runOnUiThread
            }
            if (request.action == "start") {
                cancelProbe?.invoke()
                if (id in cancelled || stopped || activity.isDestroyed || activity.isFinishing) {
                    invoke.resolve(failure(id, "interrupted"))
                } else if (permission != null || existing?.active == true) {
                    invoke.resolve(failure(id, "busy"))
                } else {
                    existing?.release()
                    val attempt = Attempt(request)
                    current = attempt
                    main.postDelayed(attempt.timeout, request.timeoutMs)
                    if (!attempt.available()) {
                        attempt.fail(if (request.network) "unavailable" else "offline_unavailable")
                    } else if (activity.checkSelfPermission(Manifest.permission.RECORD_AUDIO) != PackageManager.PERMISSION_GRANTED) {
                        permission = invoke
                        try {
                            requestPermissionForAlias("microphone", invoke, "microphoneResult")
                        } catch (_: Exception) {
                            permission = null
                            attempt.fail("denied")
                            invoke.resolve(attempt.snapshot())
                        }
                        return@runOnUiThread
                    } else {
                        attempt.begin()
                    }
                    invoke.resolve(attempt.snapshot())
                }
                return@runOnUiThread
            }
            if (request.action == "cancel") {
                cancelled.add(id)
                if (cancelled.size > 32) cancelled.remove(cancelled.first())
            }
            if (existing == null || existing.request.requestId != id) {
                invoke.resolve(failure(id, "interrupted"))
                return@runOnUiThread
            }
            when (request.action) {
                "read" -> invoke.resolve(existing.snapshot())
                "stop" -> {
                    existing.finishSpeaking()
                    invoke.resolve(existing.snapshot())
                }
                "cancel" -> {
                    existing.release()
                    invoke.resolve(failure(id, "interrupted"))
                }
                else -> invoke.resolve(failure(id, "unavailable"))
            }
        }
    }

    private fun recognitionIntent(request: DictationRequest) = Intent(RecognizerIntent.ACTION_RECOGNIZE_SPEECH).apply {
        putExtra(RecognizerIntent.EXTRA_LANGUAGE_MODEL, RecognizerIntent.LANGUAGE_MODEL_FREE_FORM)
        putExtra(RecognizerIntent.EXTRA_LANGUAGE, request.language)
        putExtra(RecognizerIntent.EXTRA_PARTIAL_RESULTS, true)
        putExtra(RecognizerIntent.EXTRA_MAX_RESULTS, 1)
        putExtra(RecognizerIntent.EXTRA_SPEECH_INPUT_COMPLETE_SILENCE_LENGTH_MILLIS, request.pauseForMs)
        putExtra(RecognizerIntent.EXTRA_SPEECH_INPUT_POSSIBLY_COMPLETE_SILENCE_LENGTH_MILLIS, request.pauseForMs)
        putExtra(RecognizerIntent.EXTRA_SPEECH_INPUT_MINIMUM_LENGTH_MILLIS, request.minimumMs)
    }

    @android.annotation.TargetApi(33)
    private fun probeLanguage(request: DictationRequest, invoke: Invoke) {
        cancelProbe?.invoke()
        val engine = try { SpeechRecognizer.createOnDeviceSpeechRecognizer(activity) }
        catch (_: Exception) {
            invoke.resolve(failure(request.requestId, "offline_unavailable"))
            return
        }
        var active = true
        lateinit var deadline: Runnable
        fun complete(result: String) {
            if (!active) return
            active = false
            cancelProbe = null
            main.removeCallbacks(deadline)
            runCatching { engine.destroy() }
            invoke.resolve(if (result == "offline_language") failure(request.requestId, result)
                else JSObject().put("requestId", request.requestId).put("phase", result))
        }
        deadline = Runnable { complete("unchecked") }
        cancelProbe = { complete("unchecked") }
        main.postDelayed(deadline, 4_000)
        try {
            engine.checkRecognitionSupport(recognitionIntent(request), activity.mainExecutor,
                object : RecognitionSupportCallback {
                    override fun onSupportResult(support: RecognitionSupport) {
                        val language = request.language.substringBefore('-')
                        val installed = support.installedOnDeviceLanguages.any {
                            it.equals(request.language, true) || it.equals(language, true)
                        }
                        complete(if (installed) "available" else "offline_language")
                    }
                    override fun onError(error: Int) {
                        complete(if (error == SpeechRecognizer.ERROR_LANGUAGE_UNAVAILABLE ||
                            error == SpeechRecognizer.ERROR_LANGUAGE_NOT_SUPPORTED) "offline_language" else "unchecked")
                    }
                })
        } catch (_: Exception) { complete("unchecked") }
    }

    @PermissionCallback
    fun microphoneResult(invoke: Invoke) {
        activity.runOnUiThread {
            if (permission !== invoke) return@runOnUiThread
            permission = null
            val id = invoke.parseArgs(DictationRequest::class.java).requestId
            val attempt = current
            if (attempt == null || !attempt.active || attempt.request.requestId != id || stopped) {
                invoke.resolve(failure(id, "interrupted"))
                return@runOnUiThread
            }
            if (activity.checkSelfPermission(Manifest.permission.RECORD_AUDIO) == PackageManager.PERMISSION_GRANTED) {
                attempt.begin()
            } else {
                attempt.fail("denied")
            }
            invoke.resolve(attempt.snapshot())
        }
    }

    override fun onResume() {
        super.onResume()
        stopped = false
    }

    override fun onStop() {
        stopped = true
        cancelProbe?.invoke()
        current?.release()
        super.onStop()
    }

    override fun onDestroy() {
        stopped = true
        cancelProbe?.invoke()
        current?.release()
        super.onDestroy()
    }

    private inner class Attempt(val request: DictationRequest) : RecognitionListener {
        private var recognizer: SpeechRecognizer? = null
        private var phase = "preparing"
        private var level: Float? = null
        private var text = ""
        private var code: String? = null
        val active get() = current === this && phase != "failed" && phase != "result"
        val timeout = Runnable { if (active) fail("timeout") }
        private val expiry = Runnable { if (current === this) release() }

        fun available(): Boolean = try {
            if (request.network) SpeechRecognizer.isRecognitionAvailable(activity)
            else Build.VERSION.SDK_INT >= 31 && SpeechRecognizer.isOnDeviceRecognitionAvailable(activity)
        } catch (_: Exception) { false }

        fun begin() {
            if (!active) return
            try {
                val engine = when {
                    request.network -> SpeechRecognizer.createSpeechRecognizer(activity)
                    Build.VERSION.SDK_INT >= 31 -> SpeechRecognizer.createOnDeviceSpeechRecognizer(activity)
                    else -> return fail("offline_unavailable")
                }
                recognizer = engine
                engine.setRecognitionListener(this)
                engine.startListening(recognitionIntent(request))
            } catch (_: SecurityException) {
                fail("denied")
            } catch (_: Exception) {
                fail("unavailable")
            }
        }

        fun snapshot(): JSObject {
            val result = JSObject().put("requestId", request.requestId).put("phase", phase)
            code?.let { result.put("code", it) }
            level?.let { result.put("level", it.toDouble()) }
            if (text.isNotEmpty()) result.put("text", text)
            return result
        }

        fun finishSpeaking() {
            if (!active || phase == "processing") return
            if (recognizer == null) return fail("interrupted")
            phase = "processing"
            try { recognizer?.stopListening() } catch (_: Exception) { fail("interrupted") }
        }

        private fun shutdown() {
            main.removeCallbacks(timeout)
            val engine = recognizer
            recognizer = null
            runCatching { engine?.cancel() }
            runCatching { engine?.destroy() }
            if (current === this) {
                val pending = permission
                permission = null
                pending?.resolve(failure(request.requestId, code ?: "interrupted"))
            }
        }

        fun release() {
            if (current !== this) return
            phase = "failed"
            text = ""
            shutdown()
            main.removeCallbacks(expiry)
            current = null
        }

        fun fail(reason: String) {
            if (!active) return
            code = reason
            phase = "failed"
            shutdown()
            main.postDelayed(expiry, 15_000)
        }

        private fun transcript(bundle: Bundle?): String = bundle
            ?.getStringArrayList(SpeechRecognizer.RESULTS_RECOGNITION)?.firstOrNull()?.take(8000).orEmpty()

        override fun onReadyForSpeech(params: Bundle?) { if (active && phase == "preparing") phase = "listening" }
        override fun onBeginningOfSpeech() { if (active && phase == "preparing") phase = "listening" }
        override fun onRmsChanged(rmsdB: Float) {
            if (active && rmsdB.isFinite()) level = ((rmsdB + 2f) / 14f).coerceIn(0f, 1f)
        }
        override fun onBufferReceived(buffer: ByteArray?) {}
        override fun onEndOfSpeech() { if (active) phase = "processing" }
        override fun onPartialResults(partialResults: Bundle?) {
            if (active) transcript(partialResults).takeIf { it.isNotBlank() }?.let { text = it }
        }
        override fun onResults(results: Bundle?) {
            if (!active) return
            val finalText = transcript(results)
            if (finalText.isBlank()) return fail("no_match")
            text = finalText
            phase = "result"
            shutdown()
            main.postDelayed(expiry, 15_000)
        }
        override fun onError(error: Int) = fail(when (error) {
            SpeechRecognizer.ERROR_INSUFFICIENT_PERMISSIONS -> "denied"
            SpeechRecognizer.ERROR_SPEECH_TIMEOUT, SpeechRecognizer.ERROR_NO_MATCH -> "no_match"
            SpeechRecognizer.ERROR_NETWORK -> "network"
            SpeechRecognizer.ERROR_NETWORK_TIMEOUT -> "network_timeout"
            SpeechRecognizer.ERROR_SERVER_DISCONNECTED -> "disconnected"
            SpeechRecognizer.ERROR_SERVER -> "service"
            SpeechRecognizer.ERROR_RECOGNIZER_BUSY, SpeechRecognizer.ERROR_AUDIO -> "busy"
            SpeechRecognizer.ERROR_LANGUAGE_UNAVAILABLE, SpeechRecognizer.ERROR_LANGUAGE_NOT_SUPPORTED ->
                if (request.network) "language" else "offline_language"
            else -> "unavailable"
        })
        override fun onEvent(eventType: Int, params: Bundle?) {}
    }
}
