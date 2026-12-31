package matter.phone

import android.annotation.TargetApi
import android.Manifest
import android.app.Activity
import android.app.AlertDialog
import android.content.ClipboardManager
import android.content.pm.PackageManager
import android.graphics.Bitmap
import android.content.Intent
import android.content.res.Configuration
import android.graphics.Color
import android.graphics.drawable.ColorDrawable
import android.net.ConnectivityManager
import android.net.LinkProperties
import android.net.Network
import android.net.NetworkCapabilities
import android.net.NetworkRequest
import android.net.Uri
import android.os.Build
import android.os.Bundle
import android.os.SystemClock
import android.provider.Settings
import android.util.Log
import android.view.HapticFeedbackConstants
import android.view.View
import android.view.WindowInsets
import android.view.WindowInsetsAnimation
import android.view.WindowInsetsController
import android.view.WindowManager
import android.view.accessibility.AccessibilityManager
import android.view.animation.AnimationUtils
import android.view.inputmethod.InputMethodManager
import android.webkit.CookieManager
import android.webkit.RenderProcessGoneDetail
import android.webkit.ValueCallback
import android.webkit.WebChromeClient
import android.webkit.WebResourceError
import android.webkit.WebResourceRequest
import android.webkit.WebResourceResponse
import android.webkit.WebSettings
import android.webkit.WebView
import android.webkit.WebViewClient
import android.widget.FrameLayout
import android.widget.ImageView
import androidx.camera.view.PreviewView
import androidx.webkit.JavaScriptReplyProxy
import androidx.webkit.ScriptHandler
import androidx.webkit.WebViewCompat
import androidx.webkit.WebViewFeature
import org.json.JSONException
import org.json.JSONObject
import java.io.ByteArrayInputStream
import java.io.File
import java.io.FilterInputStream
import java.io.IOException
import java.io.InputStream
import java.net.URI
import java.security.SecureRandom
import java.util.Locale
import java.util.concurrent.Callable
import java.util.concurrent.CancellationException
import java.util.concurrent.ExecutionException
import java.util.concurrent.ExecutorCompletionService
import java.util.concurrent.Executors
import java.util.concurrent.FutureTask
import java.util.concurrent.atomic.AtomicBoolean
import kotlin.math.ceil

private const val TAG = "MatterPhone"
private const val PHONE_PATH = "/.phone/"
private val matter = ServedOrigin.MATTER.base
private const val ASK_CAMERA = 1
private const val WELCOME_URL_PATH = "${PHONE_PATH}index.html"

private data class PairWait(
    val cancellation: RequestCancellation,
    val raw: String,
    val fromCamera: Boolean = false,
)

private data class DocumentConnection(val document: Int, val protocol: ComputerProtocol)

private data class PreviewState(val mode: String, val state: String) {
    companion object {
        fun from(intent: Intent): PreviewState? {
            if (!BuildConfig.DEBUG) return null
            val parts = intent.getStringExtra("pairing-preview")?.split(':', limit = 2) ?: return null
            val mode = parts[0].takeIf { it == "light" || it == "dark" } ?: return null
            val state = parts.getOrNull(1) ?: "pair"
            return PreviewState(mode, state)
        }
    }
}

internal class MatterActivity : Activity() {
    private companion object {
        var processAnswers: KeptResponses? = null
    }

    private lateinit var frame: FrameLayout
    @Volatile private lateinit var browser: WebView
    private lateinit var startupMarkView: ImageView
    private lateinit var startupMark: StartupMark
    private val appearance by lazy { getSharedPreferences("appearance", MODE_PRIVATE) }
    private lateinit var computers: Computers
    private lateinit var protocol: ComputerProtocol
    @Volatile private lateinit var documentConnection: DocumentConnection
    private lateinit var cache: PageCache
    private lateinit var answers: KeptResponses
    private lateinit var connectivity: ConnectivityManager
    private lateinit var shares: PhoneShares
    private lateinit var filePicker: PhoneFilePicker
    private var onlineNetwork: Network? = null
    private val online get() = onlineNetwork != null
    private val validatedTransports = mutableMapOf<Network, Set<Int>>()
    private var networkObserver: JavaScriptReplyProxy? = null
    private var insetsObserver: JavaScriptReplyProxy? = null
    private var pageScript: ScriptHandler? = null
    private var pairingScript: ScriptHandler? = null
    private var lastInsets: RawInsets? = null
    private var pageTakesInsets = false
    private var pageInsets: EdgeInsets? = null
    @Volatile private var pageNavigationPending = false
    private var lastMissingHandlerDocument: Int? = null
    private var backGesture: BackGesture? = null
    private var backLeaves = false
    private var bare = false
    private var keyboardFollowed = false
    private var keyboardMoves = false
    private val bridgeSource by lazy { assetText("bridge.js") }
    private val haptics = HapticGate()
    private var pressedAt: Long? = null
    private var lastDefaultPath: NetworkPath? = null
    private val networkCallback = object : ConnectivityManager.NetworkCallback() {
        override fun onAvailable(network: Network) = onScreen { networkChanged() }
        override fun onCapabilitiesChanged(network: Network, capabilities: NetworkCapabilities) = onScreen {
            // Ignore routine RSSI/bandwidth ticks that don't change path or backing transports.
            val path = capabilities.phonePath()
            if (path != lastDefaultPath) {
                lastDefaultPath = path
                networkChanged()
            }
        }
        override fun onLinkPropertiesChanged(network: Network, linkProperties: LinkProperties) =
            onScreen { networkChanged() }
        override fun onLost(network: Network) = onScreen {
            lastDefaultPath = null
            networkChanged()
        }
    }
    private val validatedNetworkCallback = object : ConnectivityManager.NetworkCallback() {
        override fun onCapabilitiesChanged(network: Network, capabilities: NetworkCapabilities) = onScreen {
            val transports = capabilities.backingTransports()
            if (validatedTransports.put(network, transports) != transports) networkChanged()
        }
        override fun onLost(network: Network) = onScreen {
            if (validatedTransports.remove(network) != null) networkChanged()
        }
    }
    private val transport = HttpTransport()
    private val work = Executors.newCachedThreadPool()
    private val downloads = Executors.newFixedThreadPool(PAGE_DOWNLOADS)
    private val pages = Executors.newSingleThreadExecutor()
    private val cameraFrames = Executors.newSingleThreadExecutor()
    private val random = SecureRandom()
    private var waiting: PairWait? = null
    private var scanner: ScanCamera? = null
    private var cameraPermissionPending = false
    private var started = false
    private var startFailure: PhoneFailure? = null
    private var pageChrome: Pair<Int, Boolean>? = null
    private var refreshing = false
    private val refreshReplies = mutableListOf<() -> Unit>()
    private val nextRefreshReplies = mutableListOf<() -> Unit>()
    private var refreshNeeded = false
    private var retryRequested = false
    private var observer: JavaScriptReplyProxy? = null
    private var welcome: JavaScriptReplyProxy? = null
    private var screen = JSONObject().put("state", "pair")
    private var ready = false
    private var destroyed = false
    private var preview: PreviewState? = null
    @Volatile private var pairingView: WebView? = null
    private var pairingOpenForPage = false
    private val pairingReplies = mutableListOf<() -> Unit>()

    @Volatile private var pageDocument: PageDocument = PageDocument.Empty
    private val page get() = pageDocument.page

    override fun onCreate(state: Bundle?) {
        super.onCreate(state)
        val reach: (Origin) -> URI = try {
            deviceReach(filesDir)
        } catch (failure: PhoneFailure) {
            startFailure = failure
            val unavailable: (Origin) -> URI = { throw failure }
            unavailable
        }
        answers = processAnswers ?: KeptResponses(cacheDir, logFailure = {
            Log.w(TAG, "Kept resources: ${it.name} failed")
        }).also { processAnswers = it }
        protocol = ComputerProtocol(
            onRefused = { record, code -> computers.sessionRefused(record, code) },
            onRenamed = { record, name ->
                if (computers.renamed(record, name)) onScreen { publishComputers() }
            },
            reach = reach,
            network = ComputerNetwork(refused = { Log.w(TAG, "COMPUTER_NETWORK_REFUSED: $it") }),
            exchange = transport,
        )
        computers = Computers(SessionStore(File(filesDir, "computers")), protocol, answers::drop) { close ->
            work.execute(close)
        }
        cache = PageCache(File(filesDir, "pages"), downloads)
        connectivity = getSystemService(ConnectivityManager::class.java)
        documentConnection = DocumentConnection(computers.requests.document, protocol.connectionAttempt())
        seedValidatedNetworks()
        updateNetwork()
        shares = PhoneShares(this)
        filePicker = PhoneFilePicker(this, work) { computers.requests.document }

        if (BuildConfig.DEBUG) WebView.setWebContentsDebuggingEnabled(true)
        if (appearance.contains("background")) {
            pageChrome = appearance.getInt("background", 0) to appearance.getBoolean("light", false)
        }
        frame = FrameLayout(this)
        browser = webView(pairingScreen = false)
        frame.addView(browser, FrameLayout.LayoutParams(-1, -1))
        val density = resources.displayMetrics.density
        val size = (24 * density).toInt()
        val mark = ImageView(this).apply {
            setImageResource(R.drawable.matter_mark)
            importantForAccessibility = View.IMPORTANT_FOR_ACCESSIBILITY_NO
        }
        startupMarkView = mark
        startupMark = StartupMark { frame.removeView(mark) }
        frame.addView(mark, FrameLayout.LayoutParams(size, size).apply {
            marginStart = (40 * density).toInt()
            topMargin = (62 * density).toInt()
        })
        setContentView(frame)
        bars()
        if (Build.VERSION.SDK_INT >= 34) {
            backGesture = BackGesture(onBackInvokedDispatcher, moved = { progress ->
                if (pairingView == null) browser.evaluateJavascript(backPreview(progress), null)
            }, committed = ::goBack)
            syncBack()
        }
        preview = PreviewState.from(intent)
        paint(preview?.mode)
        if (!ready) showWelcome(failure = PhoneFailure(FailureCode.PHONE_WEBVIEW_UNSUPPORTED))
        connectivity.registerDefaultNetworkCallback(networkCallback)
        connectivity.registerNetworkCallback(
            NetworkRequest.Builder()
                .addCapability(NetworkCapabilities.NET_CAPABILITY_NOT_VPN)
                .addCapability(NetworkCapabilities.NET_CAPABILITY_INTERNET)
                .addCapability(NetworkCapabilities.NET_CAPABILITY_VALIDATED)
                .build(),
            validatedNetworkCallback,
        )
    }

    private fun webView(pairingScreen: Boolean): WebView = WebView(this).apply {
        settings.apply {
            javaScriptEnabled = true
            domStorageEnabled = !pairingScreen
            allowFileAccess = false
            allowContentAccess = false
            cacheMode = WebSettings.LOAD_NO_CACHE
            mediaPlaybackRequiresUserGesture = false
        }
        if (Build.VERSION.SDK_INT >= 29) isForceDarkAllowed = false
        CookieManager.getInstance().setAcceptCookie(false)
        webViewClient = Client(pairingScreen)
        if (!pairingScreen) webChromeClient = object : WebChromeClient() {
            override fun onShowFileChooser(
                view: WebView, reply: ValueCallback<Array<Uri>>, params: FileChooserParams,
            ): Boolean {
                if (view === browser && pairingView == null && preview == null && isPageRoot(view.url)) {
                    filePicker.choose(reply, params)
                } else reply.onReceiveValue(null)
                return true
            }
        }
        val supported = WebViewFeature.isFeatureSupported(WebViewFeature.WEB_MESSAGE_LISTENER) &&
            WebViewFeature.isFeatureSupported(WebViewFeature.DOCUMENT_START_SCRIPT)
        if (supported) {
            val origins = setOf(matter)
            WebViewCompat.addWebMessageListener(this, "MatterPort", origins) { view, message, source, main, reply ->
                if (main && originOf(source) == ServedOrigin.MATTER &&
                    view === (if (pairingScreen) pairingView else browser) &&
                    (pairingScreen || (!pageNavigationPending && isPageRoot(view.url)))) {
                    received(message.data, reply, pairingScreen)
                }
            }
            val script = installBridge(this, pairingScreen)
            if (pairingScreen) pairingScript = script else pageScript = script
        }
        if (!pairingScreen) ready = supported
    }

    private fun installBridge(view: WebView, pairingScreen: Boolean): ScriptHandler =
        WebViewCompat.addDocumentStartJavaScript(view,
            "$bridgeSource(${ServedOrigin.forBridge()}, $pairingScreen, $online, ${pageInsets?.json() ?: "null"})",
            setOf(matter))

    @Suppress("DEPRECATION")
    private fun seedValidatedNetworks() {
        // Seed validated non-VPN backing transports synchronously at cold start so
        // launching with Tailscale VPN already active starts online instead of flashing offline.
        for (network in connectivity.allNetworks) {
            val capabilities = connectivity.getNetworkCapabilities(network) ?: continue
            if (capabilities.hasCapability(NetworkCapabilities.NET_CAPABILITY_NOT_VPN) &&
                capabilities.hasCapability(NetworkCapabilities.NET_CAPABILITY_INTERNET) &&
                capabilities.hasCapability(NetworkCapabilities.NET_CAPABILITY_VALIDATED)) {
                validatedTransports[network] = capabilities.backingTransports()
            }
        }
    }

    private fun networkChanged() {
        protocol.networkChanged()
        updateNetwork()
    }

    private fun updateNetwork() {
        // Read the current default on the UI thread. A queued callback may belong to an old default.
        val active = connectivity.activeNetwork
        val path = active?.let(connectivity::getNetworkCapabilities)?.phonePath()
        val connected = active.takeIf { phoneIsOnline(path, validatedTransports.values) }
        if (connected == onlineNetwork) return
        val wasOnline = online
        onlineNetwork = connected
        if (started) work.execute { transport.networkChanged() }
        if (wasOnline != online) {
            if (ready) {
                pageScript?.remove()
                pageScript = installBridge(browser, pairingScreen = false)
            }
            post(networkObserver, JSONObject().put("online", online))
        } else if (online) {
            post(networkObserver, JSONObject().put("online", true).put("moved", true))
        }
        if (online && page != null && preview == null && startFailure == null) {
            refreshNeeded = true
            refresh()
        }
    }

    override fun onNewIntent(intent: Intent) {
        super.onNewIntent(intent)
        if (!ready) return
        val next = PreviewState.from(intent)
        if (next == null && preview == null) return
        cancelPair()
        closeScanner()
        preview = next
        paint(next?.mode)
        if (next != null) showPreview(next)
        else {
            started = true
            startFailure?.let { showWelcome(failure = it) } ?: refresh(cold = true)
        }
    }

    override fun onStart() {
        super.onStart()
        scanner?.visible(true)
    }

    override fun onStop() {
        scanner?.visible(false)
        super.onStop()
    }

    override fun onResume() {
        super.onResume()
        if (started) protocol.networkChanged()
        updateNetwork()
        if (!ready) return
        if (!started) {
            started = true
            val fixture = preview
            val failure = startFailure
            if (fixture != null) showPreview(fixture)
            else if (failure != null) showWelcome(failure = failure)
            else refresh(cold = true)
        } else if (page != null && preview == null && startFailure == null) refresh()
    }

    override fun onUserInteraction() {
        pressedAt = SystemClock.elapsedRealtime()
    }

    /** Leaving counts as an interaction too, and may come after the focus is gone. */
    override fun onUserLeaveHint() {
        pressedAt = null
    }

    override fun onWindowFocusChanged(hasFocus: Boolean) {
        super.onWindowFocusChanged(hasFocus)
        if (!hasFocus) pressedAt = null
    }

    override fun onConfigurationChanged(configuration: Configuration) {
        super.onConfigurationChanged(configuration)
        frame.requestApplyInsets()
        paint(preview?.mode)
        if (pairingView != null) {
            screen.put("mode", displayMode())
            post(welcome, JSONObject().put("welcome", screen))
        }
    }

    private fun displayMode(): String = preview?.mode ?: if (
        resources.configuration.uiMode and Configuration.UI_MODE_NIGHT_MASK == Configuration.UI_MODE_NIGHT_YES
    ) "dark" else "light"

    private fun refresh(cold: Boolean = false, retryingStartup: Boolean = false) {
        if (retryingStartup) retryRequested = true
        if (refreshing || pairingOpenForPage || preview != null || startFailure != null) return
        val retry = pageDocument.retryPage.takeIf { retryRequested }
        retryRequested = false
        refreshNeeded = false
        refreshing = true
        refreshReplies.addAll(nextRefreshReplies)
        nextRefreshReplies.clear()
        val attempt = protocol.connectionAttempt()
        val checking = AtomicBoolean(cold)
        if (cold) frame.postDelayed({
            if (checking.get() && startupMark.showing && preview == null && !destroyed) showWelcome(state = "checking")
        }, 400)
        pages.execute {
            try {
                val paired = computers.all()
                val shown = if (cold) cache.newest() else page
                if (cold) {
                    cache.prune(paired.mapNotNull { it.page }, shown?.page)
                    checking.set(false)
                    if (shown != null) onScreen { if (preview == null) showPage(shown) }
                }
                if (paired.isEmpty()) {
                    onScreen {
                        if (preview == null && shown == null) {
                            if (retry == null) showWelcome() else showPage(retry)
                        }
                    }
                    return@execute
                }
                refreshFrom(attempt, paired, shown, retry)
            } catch (failure: PhoneFailure) {
                refreshFailed(failure)
            } catch (_: IOException) {
                refreshFailed(PhoneFailure(FailureCode.PHONE_PAGE_UNREADABLE))
            } catch (_: JSONException) {
                refreshFailed(PhoneFailure(FailureCode.PHONE_PAGE_UNREADABLE))
            } catch (_: InterruptedException) {
                Thread.currentThread().interrupt()
            } finally {
                checking.set(false)
                onScreen {
                    refreshing = false
                    finishRefreshReplies()
                    if (refreshNeeded || retryRequested) refresh()
                }
            }
        }
    }

    private fun refreshFailed(failure: PhoneFailure) = onScreen {
        if (preview != null || pairingOpenForPage) return@onScreen
        when (refreshFailureView(page != null, failure.code)) {
            RefreshFailureView.KEEP_PAGE -> Unit
            RefreshFailureView.WELCOME -> showWelcome(failure = failure)
            RefreshFailureView.WELCOME_WITH_RETRY -> showWelcome(failure = failure, retry = true)
        }
    }

    private fun refreshFrom(attempt: ComputerProtocol, paired: List<Paired>, shown: KeptPage?, retry: KeptPage?) {
        val probes = ExecutorCompletionService<AvailablePage>(work)
        val pending = paired.withIndex().associate { (index, record) ->
            val cancellation = RequestCancellation()
            probes.submit(Callable { attempt.availablePage(record, cancellation) }) to (index to cancellation)
        }.toMutableMap()
        if (shown == null) onScreen {
            if (preview == null) showWelcome(state = "probing")
        }
        val reachable = mutableMapOf<Int, AvailablePage>()
        val problems = mutableMapOf<Int, Pair<Paired, PhoneFailure>>()
        var chosen: AvailablePage? = null
        var opened = false
        try {
            while (pending.isNotEmpty()) {
                val answer = probes.take()
                val (index, _) = checkNotNull(pending.remove(answer))
                val record = paired[index]
                try {
                    val available = answer.get()
                    if (computers.isCurrent(record)) {
                        runCatching { computers.remember(record, available.list.page) }
                        reachable[index] = available
                    }
                } catch (failure: ExecutionException) {
                    if (computers.isCurrent(record)) {
                        problems[index] = record to (failure.cause as? PhoneFailure
                            ?: PhoneFailure(FailureCode.COMPUTER_ANSWERED_WRONG, record.computer.name))
                    }
                }
                if (shown == null) {
                    val ready = firstPageReady(reachable.filterValues { computers.isCurrent(it.record) },
                        pending.values.mapTo(mutableSetOf()) { it.first })
                    if (ready != null) {
                        val readyIndex = reachable.entries.firstOrNull {
                            it.value.record.computer.id == ready.record.computer.id
                        }?.key
                        try {
                            publish(ready, prepare(ready, attempt))
                            cache.prune(computers.all().mapNotNull { it.page }, page?.page)
                            opened = true
                            break
                        } catch (failure: PhoneFailure) {
                            if (readyIndex != null) {
                                problems[readyIndex] = ready.record to failure
                                reachable.remove(readyIndex)
                            }
                        }
                    }
                }
            }
        } finally {
            for ((future, probe) in pending) {
                probe.second.cancel { work.execute(it) }
                future.cancel(true)
            }
        }
        if (opened) return
        val current = reachable.filterValues { computers.isCurrent(it.record) }
        chosen = pageToShow(shown?.page, current) { it.list.page }
        if (chosen == null && shown == null) {
            if (retry != null) onScreen {
                if (preview == null && page == null) showPage(retry)
            } else {
                // Pick deterministically in roster rank order, preferring a retryable
                // failure over a refused one so Try again isn't hidden by a dead peer.
                val ordered = problems.entries.sortedBy { it.key }.map { it.value }
                val picked = ordered.firstOrNull { !it.second.code.sessionRefused } ?: ordered.firstOrNull()
                picked?.let { (record, failure) -> showComputerFailure(record, failure) }
            }
        } else if (chosen != null && chosen.list.page != shown?.page) {
            val candidates = listOf(chosen) + current.entries.sortedBy { it.key }
                .map { it.value }.filter { it.record.computer.id != chosen.record.computer.id }
            var lastFailure: PhoneFailure? = null
            var lastRecord: Paired = chosen.record
            for (candidate in candidates) {
                if (candidate.list.page == shown?.page) return
                try {
                    publish(candidate, prepare(candidate, attempt))
                    cache.prune(computers.all().mapNotNull { it.page }, page?.page)
                    return
                } catch (failure: PhoneFailure) {
                    lastFailure = failure
                    lastRecord = candidate.record
                }
            }
            val failure = lastFailure ?: return
            if (shown == null && failure.code.sessionRefused) showComputerFailure(lastRecord, failure)
            else throw failure
        }
    }

    private fun showComputerFailure(record: Paired, failure: PhoneFailure) = onScreen {
        if (preview == null && page == null && computers.isCurrent(record)) {
            val forget = record.computer.id.takeIf { failure.code.sessionRefused }
            showWelcome(failure = failure, retry = forget == null, forget = forget)
        }
    }

    private fun finishRefreshReplies() {
        val replies = refreshReplies.toList()
        refreshReplies.clear()
        replies.forEach { it() }
    }

    private fun publish(available: AvailablePage, kept: KeptPage) {
        computers.requireCurrent(available.record)
        val shown = FutureTask {
            when {
                destroyed || preview != null || !computers.isCurrent(available.record) -> false
                pairingOpenForPage -> {
                    refreshNeeded = true
                    false
                }
                else -> {
                    finishRefreshReplies()
                    showPage(kept)
                    true
                }
            }
        }
        runOnUiThread(shown)
        if (shown.get()) cache.markShown(kept)
    }

    private fun prepare(available: AvailablePage, attempt: ComputerProtocol): KeptPage {
        val (record, list, name) = available
        try {
            cache.held(list.page)?.let { return it }
            return cache.keep(
                list,
                record.computer.origin,
                { path, method -> attempt.pageFile(record, path, method) },
                { percent ->
                    onScreen {
                        if (preview == null && page == null) showWelcome(state = "getting", computer = name, progress = percent)
                    }
                },
                { page, paths -> attempt.pageBundle(record, page, paths) },
            ) {
                computers.requireCurrent(record)
                val current = attempt.pageList(record, name)
                current.build == list.build && current.page == list.page
            }
        } catch (_: IOException) {
            throw PhoneFailure(FailureCode.PHONE_PAGE_UNREADABLE, name)
        } catch (_: JSONException) {
            throw PhoneFailure(FailureCode.PHONE_PAGE_UNREADABLE, name)
        }
    }

    private fun received(raw: String?, reply: JavaScriptReplyProxy, pairingScreen: Boolean) {
        val message = try {
            JSONObject(raw ?: return)
        } catch (_: JSONException) {
            return
        }
        val id = message.optInt("id", -1)
        if (id < 0) return
        val operation = message.optString("op")
        if (operation == "welcome" && pairingScreen) {
            welcome = reply
            result(reply, id, screen)
            post(reply, insetsMessage())
            return
        }
        if (pairingScreen) {
            when (operation) {
                "scan" -> requestScanner()
                "cancel" -> if (scanner != null) leaveScanner() else cancelPair()
                "torch" -> scanner?.toggleTorch()
                "close" -> {
                    result(reply, id, null)
                    if (page != null && waiting == null && scanner == null) closeWelcome()
                    return
                }
                "pair" -> if (preview == null) {
                    val rawLink = message.optString("link")
                    try {
                        startPair(rawLink, pairLink(rawLink))
                    } catch (failure: PhoneFailure) {
                        feedback(Haptic.ASK, pairingView)
                        showWelcome(state = "paste", failure = failure)
                    }
                }
                "refresh" -> if (preview == null) refresh(retryingStartup = true)
                "reset" -> if (preview == null) reset()
                "forget" -> if (preview == null) forget(message.optString("computer"))
                else -> {
                    result(reply, id, null, PhoneFailure(FailureCode.COMPUTER_ANSWERED_WRONG))
                    return
                }
            }
            result(reply, id, null)
            return
        }
        if (preview != null) {
            if (operation == "share" || operation == "openExternal") result(reply, id, false)
            return
        }
        when (operation) {
            "refreshPage" -> {
                if (startFailure != null) {
                    result(reply, id, null)
                } else {
                    if (refreshing || pairingOpenForPage) {
                        nextRefreshReplies += { result(reply, id, null) }
                        refreshNeeded = true
                    } else {
                        refreshReplies += { result(reply, id, null) }
                        refresh()
                    }
                }
                return
            }
            "pageStartFailed" -> {
                result(reply, id, null)
                pageFailed()
                return
            }
            "insets" -> {
                insetsObserver = reply
                result(reply, id, pageInsets?.json())
                return
            }
            "network" -> {
                networkObserver = reply
                result(reply, id, online)
                return
            }
            "haptic" -> {
                val kind = when (message.opt("kind")) {
                    "tap" -> Haptic.TAP
                    "done" -> Haptic.DONE
                    "ask" -> Haptic.ASK
                    else -> null
                }
                if (kind != null && pairingView == null) feedback(kind, browser)
                result(reply, id, null)
                return
            }
            "backLeaves" -> {
                backLeaves = message.optBoolean("leaves")
                syncBack()
                result(reply, id, null)
                return
            }
            "bare" -> {
                bare = message.optBoolean("on")
                syncBare()
                result(reply, id, null)
                return
            }
            "clipboard" -> {
                result(reply, id, clipboardText())
                return
            }
            "share" -> {
                share(message.optJSONObject("what"), reply, id)
                return
            }
            "ticket" -> {
                openTicket(message.optString("computer"), reply, id)
                return
            }
            "openExternal" -> {
                val url = message.opt("url") as? String
                result(reply, id, url != null && openExternal(url))
                return
            }
            "pair" -> {
                // Keep the calling page alive so its promise can settle after the screen closes.
                pairingReplies.add { result(reply, id, null) }
                if (!pairingOpenForPage) {
                    pairingOpenForPage = true
                    showWelcome()
                }
                return
            }
            "paint" -> {
                val background = message.optString("background")
                if (background.matches(Regex("#[a-fA-F0-9]{6}"))) {
                    val chrome = Color.parseColor(background) to message.optBoolean("light")
                    if (chrome != pageChrome) {
                        pageChrome = chrome
                        appearance.edit().putInt("background", chrome.first).putBoolean("light", chrome.second).apply()
                        if (pairingView == null) paint(null)
                    }
                }
                result(reply, id, null)
                return
            }
            "observe" -> {
                observer = reply
                result(reply, id, computers.snapshot())
                return
            }
            "snapshot" -> {
                result(reply, id, computers.snapshot())
                return
            }
        }
        work.execute {
            try {
                val value = when (operation) {
                    "remove" -> {
                        val targetId = message.string("computer")
                        val target = computers.find(targetId)
                        // Read before the remove, which ends the record's pairing here.
                        val session = target?.session
                        computers.remove(targetId)
                        // The roster changes at once; the answer waits for what the computer says.
                        onScreen { removed() }
                        val there = target?.let { protocol.unpair(it.computer, session) } ?: UnpairedThere.UNCONFIRMED
                        JSONObject().put("there", there.wire)
                    }
                    else -> throw PhoneFailure(FailureCode.COMPUTER_ANSWERED_WRONG)
                }
                onScreen { result(reply, id, value) }
            } catch (failure: PhoneFailure) {
                onScreen { result(reply, id, null, failure) }
            } catch (_: Exception) {
                onScreen { result(reply, id, null, PhoneFailure(FailureCode.COMPUTER_ANSWERED_WRONG)) }
            }
        }
    }

    private fun openTicket(computer: String, reply: JavaScriptReplyProxy, id: Int) {
        val view = browser
        val connection = documentConnection
        val request = try {
            computers.request(connection.document, computer) { failure ->
                onScreen { if (view === browser) result(reply, id, null, failure) }
            }
        } catch (failure: PhoneFailure) {
            result(reply, id, null, failure)
            return
        }
        work.execute {
            val record = checkNotNull(request.paired)
            try {
                val value = request.ask { cancellation ->
                    connection.protocol.ticket(record, cancellation) { computers.requireCurrent(record) }
                }
                onScreen { if (request.finish()) result(reply, id, value) }
            } catch (failure: Exception) {
                onScreen {
                    if (request.finish()) result(reply, id, null,
                        failure as? PhoneFailure ?: PhoneFailure(FailureCode.COMPUTER_ANSWERED_WRONG))
                }
            }
        }
    }

    private fun removed() {
        publishComputers()
        pages.execute {
            try {
                cache.prune(computers.all().mapNotNull { it.page }, page?.page)
            } catch (_: IOException) {
                onScreen {
                    if (!pairingOpenForPage) {
                        showWelcome(failure = PhoneFailure(FailureCode.PHONE_PAGE_UNREADABLE))
                    }
                }
            }
        }
    }

    private fun publishComputers() =
        post(observer, JSONObject().put("change", computers.snapshot()))

    private fun showPage(kept: KeptPage) {
        val changed = page?.page != kept.page
        pageDocument = PageDocument.Shown(kept)
        pageTakesInsets = pageAcceptsCssInsets(kept)
        closeWelcome()
        syncInsets()
        if (changed) {
            pageNavigationPending = true
            pageChanged()
            browser.loadUrl("$matter/")
        }
    }

    private fun pageFailed() {
        Log.w(TAG, "PHONE_PAGE_UNREADABLE: Matter could not start its page.")
        startupMark.dismiss()
        pageDocument = pageDocument.failed()
        pageTakesInsets = false
        pageNavigationPending = false
        pageChanged()
        showWelcome(failure = PhoneFailure(FailureCode.PHONE_PAGE_UNREADABLE), retry = true)
    }

    private fun closeWelcome() {
        closeScanner()
        val view = pairingView ?: return
        getSystemService(InputMethodManager::class.java).hideSoftInputFromWindow(view.windowToken, 0)
        pairingView = null
        pairingOpenForPage = false
        welcome = null
        pairingScript = null
        frame.removeView(view)
        view.destroy()
        browser.visibility = View.VISIBLE
        syncBack()
        syncBare()
        syncInsets()
        paint(null)
        pairingReplies.forEach { it() }
        pairingReplies.clear()
        if (refreshNeeded) refresh()
    }

    private fun showWelcome(
        state: String = "pair",
        failure: PhoneFailure? = null,
        computer: String? = null,
        code: String? = null,
        link: String? = null,
        progress: Int? = null,
        torch: Boolean? = null,
        torchOn: Boolean? = null,
        retry: Boolean = false,
        forget: String? = null,
    ) {
        screen = welcomeRecovery(failure, retry, forget).put("state", state).put("mode", displayMode())
            .put("computer", computer).put("code", code).put("link", link)
            .put("progress", progress).put("torch", torch).put("torchOn", torchOn)
            .put("returnToPage", page != null)
            .put("pasteBack", true)
        if (pairingView != null) post(welcome, JSONObject().put("welcome", screen))
        else {
            val view = webView(pairingScreen = true)
            pairingView = view
            syncBack()
            syncBare()
            browser.visibility = View.INVISIBLE
            frame.addView(view, FrameLayout.LayoutParams(-1, -1))
            if (startupMark.showing) startupMarkView.bringToFront()
            syncInsets()
            paint(preview?.mode)
            view.loadUrl("$matter$WELCOME_URL_PATH")
        }
    }

    private fun requestScanner() {
        if (scanner != null || waiting != null || cameraPermissionPending ||
            (refreshing && !pairingOpenForPage)) return
        if (checkSelfPermission(Manifest.permission.CAMERA) == PackageManager.PERMISSION_GRANTED) {
            openScanner()
        } else {
            cameraPermissionPending = true
            requestPermissions(arrayOf(Manifest.permission.CAMERA), ASK_CAMERA)
        }
    }

    override fun onRequestPermissionsResult(request: Int, permissions: Array<String>, results: IntArray) {
        super.onRequestPermissionsResult(request, permissions, results)
        if (request == ASK_CAPTURE_CAMERA) {
            filePicker.cameraPermission(results.firstOrNull() == PackageManager.PERMISSION_GRANTED)
            return
        }
        if (request != ASK_CAMERA) return
        cameraPermissionPending = false
        if (pairingView == null) return
        if (results.firstOrNull() == PackageManager.PERMISSION_GRANTED) openScanner()
        else showWelcome(failure = PhoneFailure(FailureCode.PHONE_CAMERA_PERMISSION_DENIED))
    }

    @Deprecated("Receives the system picker or camera result")
    override fun onActivityResult(request: Int, code: Int, data: Intent?) {
        super.onActivityResult(request, code, data)
        filePicker.result(request, code, data)
    }

    private fun openScanner() {
        val cameraView = PreviewView(this).apply {
            implementationMode = PreviewView.ImplementationMode.COMPATIBLE
            setBackgroundColor(Color.BLACK)
        }
        frame.addView(cameraView, frame.indexOfChild(pairingView), FrameLayout.LayoutParams(-1, -1))
        showWelcome(state = "scanner")
        val active = ScanCamera(this, cameraView, cameraFrames, found = { raw, link ->
            if (preview == null) {
                closeScanner()
                startPair(raw, link, fromCamera = true)
            }
        }, ready = { hasTorch, torchIsOn ->
            showWelcome(state = "scanner", torch = hasTorch, torchOn = torchIsOn)
        }, failed = {
            closeScanner()
            showWelcome(failure = PhoneFailure(FailureCode.PHONE_CAMERA_UNAVAILABLE))
        })
        scanner = active
        paint(preview?.mode)
    }

    private fun closeScanner() {
        val active = scanner ?: return
        scanner = null
        active.close()
        frame.removeView(active.view)
        paint(preview?.mode)
    }

    private fun leaveScanner() {
        closeScanner()
        showWelcome()
    }

    private fun startPair(raw: String, link: PairLink, fromCamera: Boolean = false) {
        val view = pairingView ?: return
        if (waiting != null || (refreshing && !pairingOpenForPage) || startFailure != null) return
        val attempt = PairWait(RequestCancellation(), raw, fromCamera)
        val code = String.format(Locale.ROOT, "%04d", random.nextInt(10_000))
        waiting = attempt
        getSystemService(InputMethodManager::class.java).hideSoftInputFromWindow(view.windowToken, 0)
        showWelcome(state = "reaching")
        work.execute {
            val failure = try {
                protocol.checkLink(link)
                computers.add(link, code, phoneName(), attempt.cancellation) {
                    onScreen {
                        if (waiting === attempt) showWelcome(state = "waiting", code = code)
                    }
                }
                null
            } catch (failure: PhoneFailure) {
                failure
            } catch (_: CancellationException) {
                return@execute
            } catch (_: Exception) {
                PhoneFailure(FailureCode.COMPUTER_ANSWERED_WRONG)
            }
            onScreen {
                if (waiting !== attempt) return@onScreen
                waiting = null
                if (failure == null) {
                    feedback(Haptic.DONE, pairingView)
                    publishComputers()
                    if (page != null) {
                        refreshNeeded = true
                        closeWelcome()
                    } else refresh()
                } else {
                    feedback(Haptic.ASK, pairingView)
                    if (attempt.fromCamera) showWelcome(state = "pair", failure = failure)
                    else showWelcome(state = "paste", failure = failure, link = attempt.raw)
                }
            }
        }
    }

    private fun phoneName(): String {
        val configured = Settings.Global.getString(contentResolver, "device_name")
        return deviceName(configured, {
            // Some manufacturers publish a retail name separately from Build.MODEL.
            try {
                ProcessBuilder("/system/bin/getprop", "ro.product.marketname").start()
                    .inputStream.bufferedReader().use { it.readLine() }
            } catch (_: IOException) {
                null
            }
        }, Build.MODEL)
    }

    private fun cancelPair() {
        val attempt = waiting ?: return
        if (!attempt.cancellation.cancel { close -> work.execute(close) }) return
        waiting = null
        if (attempt.fromCamera) showWelcome(state = "pair")
        else showWelcome(state = "paste", link = attempt.raw)
    }

    private fun reset() {
        if (refreshing || startFailure != null || computers.snapshot().getBoolean("ok")) return
        refreshing = true
        pages.execute {
            try {
                computers.reset {
                    answers.clear()
                    cache.prune(emptyList(), null)
                }
                onScreen {
                    refreshing = false
                    pageDocument = PageDocument.Empty
                    pageTakesInsets = false
                    showWelcome()
                }
            } catch (failure: PhoneFailure) {
                onScreen {
                    refreshing = false
                    showWelcome(state = "resetFailed", failure = failure)
                }
            }
        }
    }

    private fun forget(id: String) {
        if (refreshing || id.isBlank() || screen.optString("forget") != id) return
        refreshing = true
        pages.execute {
            try {
                val target = computers.find(id)
                val session = target?.session
                computers.remove(id)
                // Not waited for: the welcome screen says nothing of what the computer answers.
                if (target != null) work.execute { protocol.unpair(target.computer, session) }
                cache.prune(computers.all().mapNotNull { it.page }, page?.page)
                onScreen {
                    refreshing = false
                    refresh()
                }
            } catch (failure: Exception) {
                onScreen {
                    refreshing = false
                    val stillPresent = id.takeIf { computers.find(id) != null }
                    showWelcome(
                        failure = failure as? PhoneFailure ?: PhoneFailure(FailureCode.PHONE_PAGE_UNREADABLE),
                        retry = stillPresent == null,
                        forget = stillPresent,
                    )
                }
            }
        }
    }

    private fun showPreview(fixture: PreviewState) {
        closeWelcome()
        val problem = FailureCode.entries.firstOrNull { it.name == fixture.state }
        val example = "Studio Mac"
        when {
            problem != null -> showWelcome(
                state = when (problem) {
                    FailureCode.COMPUTER_LINK_UNREADABLE, FailureCode.COMPUTER_LINK_REFUSED,
                    FailureCode.COMPUTER_ALREADY_ADDED,
                    FailureCode.COMPUTER_UNREACHABLE, FailureCode.COMPUTER_ANSWERED_WRONG,
                    FailureCode.COMPUTER_NOT_ADDED, FailureCode.HOME_FILE_WRITE_FAILED -> "paste"
                    else -> "pair"
                },
                failure = PhoneFailure(problem, example),
                link = if (problem == FailureCode.COMPUTER_LINK_UNREADABLE) "studio.local"
                    else "https://pc.test/pair#demo",
                retry = problem == FailureCode.PHONE_PAGE_UNREADABLE,
                forget = "preview".takeIf { problem.sessionRefused },
            )
            fixture.state == "waiting" -> showWelcome(state = "waiting", code = "4821")
            fixture.state == "getting" -> showWelcome(state = "getting", computer = example, progress = 58)
            fixture.state == "keyboard" -> showWelcome(state = "paste")
            fixture.state == "probing" -> showWelcome(state = "probing")
            fixture.state == "reset-confirmation" -> showWelcome(failure = PhoneFailure(FailureCode.COMPUTERS_UNREADABLE))
            fixture.state == "reset-failed" -> showWelcome(state = "resetFailed", failure = PhoneFailure(FailureCode.HOME_FILE_WRITE_FAILED))
            else -> showWelcome()
        }
    }

    private fun openExternal(raw: String): Boolean = openExternal(raw) { link ->
        launchActivity {
            startActivity(Intent(Intent.ACTION_VIEW, Uri.parse(link.toString()).normalizeScheme())
                .addCategory(Intent.CATEGORY_BROWSABLE))
        }
    }

    /** The clipboard's text, empty where it holds none, or null while the page isn't in front (a pairing screen may be over it) or nobody pressed. */
    private fun clipboardText(): String? {
        if (!hasWindowFocus() || pairingView != null) return null
        val exploring = getSystemService(AccessibilityManager::class.java).isTouchExplorationEnabled
        if (!clipboardReadable(pressedAt, SystemClock.elapsedRealtime(), exploring)) return null
        val clip = getSystemService(ClipboardManager::class.java).primaryClip ?: return ""
        return (0 until clip.itemCount).firstNotNullOfOrNull { clip.getItemAt(it).text }?.toString().orEmpty()
    }

    private fun feedback(kind: Haptic, view: View?) {
        if (view == null || !haptics.take(SystemClock.elapsedRealtime())) return
        val effect = when (kind) {
            Haptic.TAP -> if (Build.VERSION.SDK_INT >= 34) HapticFeedbackConstants.SEGMENT_TICK
                else HapticFeedbackConstants.CLOCK_TICK
            Haptic.DONE -> if (Build.VERSION.SDK_INT >= 30) HapticFeedbackConstants.CONFIRM
                else HapticFeedbackConstants.VIRTUAL_KEY
            Haptic.ASK -> if (Build.VERSION.SDK_INT >= 30) HapticFeedbackConstants.REJECT
                else HapticFeedbackConstants.LONG_PRESS
        }
        view.performHapticFeedback(effect)
    }

    private fun share(what: JSONObject?, reply: JavaScriptReplyProxy, id: Int) {
        if (pairingView == null && what != null) {
            when (val kind = what.opt("kind")) {
                "text", "link" -> {
                    val field = if (kind == "text") "text" else "url"
                    val text = what.opt(field) as? String
                    result(reply, id, text != null && shares.text(text))
                    return
                }
                "file" -> {
                    val name = what.opt("name") as? String
                    val address = (what.opt("address") as? String)?.let(::shareAddress)
                    if (name != null && address != null) {
                        shareFile(address, name, reply, id)
                        return
                    }
                }
            }
        }
        result(reply, id, false)
    }

    private fun shareFile(address: ServedAddress, name: String, reply: JavaScriptReplyProxy, id: Int) {
        val view = browser
        val document = computers.requests.document
        val computer = computerPath(address.origin, address.path)
        val request = try {
            computers.request(document, computer?.id) { onScreen { if (view === browser) result(reply, id, false) } }
        } catch (_: PhoneFailure) {
            result(reply, id, false)
            return
        }
        work.execute {
            val saved = try {
                request.ask {
                    shares.cache(name) {
                        serve(address, "GET", emptyMap(), document, request)
                    }
                }
            } catch (_: Exception) {
                null
            }
            runOnUiThread {
                if (!request.finish() || destroyed) saved?.discard()
                else if (pairingView == null && preview == null && saved != null) {
                    result(reply, id, shares.file(saved))
                } else {
                    saved?.discard()
                    result(reply, id, false)
                }
            }
        }
    }

    @Deprecated("Android delivers Back here after the keyboard closes; from Android 14 on, BackGesture does")
    override fun onBackPressed() = goBack()

    @Suppress("DEPRECATION")
    private fun goBack() {
        when {
            scanner != null -> leaveScanner()
            waiting != null -> cancelPair()
            else -> {
                val view = pairingView ?: browser
                val document = computers.requests.document
                val back = if (view === browser) "window.matterBack?.()" else "window.matterPairingBack?.()"
                if (view === browser && (pageNavigationPending || page == null)) return
                view.evaluateJavascript(back) { handled ->
                    if (destroyed || view !== (pairingView ?: browser)) return@evaluateJavascript
                    val currentDocument = computers.requests.document
                    if (view === browser) {
                        when (pageBack(handled, document, currentDocument, lastMissingHandlerDocument, pageNavigationPending)) {
                            PageBack.IGNORE -> Unit
                            PageBack.HANDLED -> lastMissingHandlerDocument = null
                            PageBack.MISSING_HANDLER -> lastMissingHandlerDocument = document
                            PageBack.LEAVE -> super.onBackPressed()
                        }
                    } else if (pageLeaves(handled, document, currentDocument)) {
                        if (page != null) closeWelcome() else super.onBackPressed()
                    }
                }
            }
        }
    }

    private fun syncBack() {
        // Registered again while the keyboard is open, BackGesture would take the Back that closes it.
        if ((lastInsets?.ime?.bottom ?: 0) > 0) return
        backGesture?.take(!systemTakesBack(backLeaves, pairing = pairingView != null))
    }

    /** The system's bars go while a view has its whole page bare, from Android 11 on. A swipe from an edge shows them for a moment. */
    private fun syncBare() {
        if (Build.VERSION.SDK_INT < 30) return
        val controller = window.insetsController ?: return
        controller.systemBarsBehavior = WindowInsetsController.BEHAVIOR_SHOW_TRANSIENT_BARS_BY_SWIPE
        if (bare && pairingView == null) controller.hide(WindowInsets.Type.systemBars())
        else controller.show(WindowInsets.Type.systemBars())
    }

    private fun onScreen(action: () -> Unit) = runOnUiThread {
        if (!destroyed) action()
    }

    private fun result(to: JavaScriptReplyProxy, id: Int, value: Any?, failure: PhoneFailure? = null) {
        val message = JSONObject().put("id", id)
        if (failure == null) message.put("value", value ?: JSONObject.NULL)
        else message.put("failure", failure.json())
        post(to, message)
    }

    private fun post(to: JavaScriptReplyProxy?, message: JSONObject) {
        to?.postMessage(message.toString())
    }

    private fun pageChanged() {
        computers.requests.replaceDocument()
        documentConnection = DocumentConnection(computers.requests.document, protocol.connectionAttempt())
        observer = null
        networkObserver = null
        insetsObserver = null
        backLeaves = false
        syncBack()
        bare = false
        syncBare()
        filePicker.pageChanged()
    }

    private fun replaceRenderer(view: WebView, pairingScreen: Boolean) {
        frame.removeView(view)
        view.destroy()
        if (pairingScreen) {
            welcome = null
            pairingScript = null
            val replacement = webView(pairingScreen = true)
            pairingView = replacement
            frame.addView(replacement, FrameLayout.LayoutParams(-1, -1))
            paint(preview?.mode)
            replacement.loadUrl("$matter$WELCOME_URL_PATH")
        } else {
            pairingReplies.clear()
            refreshReplies.clear()
            nextRefreshReplies.clear()
            pageScript = null
            val replacement = webView(pairingScreen = false)
            browser = replacement
            filePicker.rendererGone()
            pageChanged()
            frame.addView(replacement, 0, FrameLayout.LayoutParams(-1, -1))
            replacement.visibility = if (pairingView == null) View.VISIBLE else View.INVISIBLE
            paint(preview?.mode)
            if (page != null) {
                pageNavigationPending = true
                replacement.loadUrl("$matter/")
            }
        }
        if (startupMark.showing) startupMarkView.bringToFront()
    }

    private inner class Client(private val pairingScreen: Boolean) : RendererClient({ view ->
        if (!destroyed && view === (if (pairingScreen) pairingView else browser)) replaceRenderer(view, pairingScreen)
    }) {
        override fun shouldInterceptRequest(view: WebView, request: WebResourceRequest): WebResourceResponse? {
            val document = computers.requests.document
            if (view !== (if (pairingScreen) pairingView else browser)) return empty(404, "Not Found")
            val origin = originOf(request.url)
            val path = request.url.encodedPath ?: "/"
            if (pairingScreen) {
                return if (origin == ServedOrigin.MATTER && path.startsWith(PHONE_PATH) &&
                    request.method in setOf("GET", "HEAD")) pairingAsset(path, request.method == "HEAD")
                else empty(404, "Not Found")
            }
            if (origin == null) return null
            return serve(ServedAddress(origin, path, request.url.encodedQuery), request.method,
                request.requestHeaders, document)
        }

        override fun shouldOverrideUrlLoading(view: WebView, request: WebResourceRequest): Boolean {
            if (!request.isForMainFrame) return false
            val path = request.url.encodedPath
            if (pairingScreen) {
                return originOf(request.url) != ServedOrigin.MATTER || path != WELCOME_URL_PATH
            }
            if (originOf(request.url) == ServedOrigin.MATTER && path == "/") return false
            if (originOf(request.url) == null && preview == null && request.hasGesture()) {
                openExternal(request.url.toString())
            }
            return true
        }

        override fun onPageStarted(view: WebView, url: String, icon: Bitmap?) {
            if (view !== (if (pairingScreen) pairingView else browser)) return
            if (pairingScreen) welcome = null
            else {
                if (!pageNavigationPending) pageChanged()
                pageNavigationPending = false
            }
        }

        override fun onPageCommitVisible(view: WebView, url: String) {
            if (!startupMark.showing) return
            view.postVisualStateCallback(0, object : WebView.VisualStateCallback() {
                override fun onComplete(requestId: Long) {
                    if (view === (pairingView ?: browser)) startupMark.dismiss()
                }
            })
        }

        override fun onReceivedError(view: WebView, request: WebResourceRequest, error: WebResourceError) {
            documentFailed(view, request)
        }

        override fun onReceivedHttpError(view: WebView, request: WebResourceRequest, error: WebResourceResponse) {
            documentFailed(view, request)
        }

        private fun documentFailed(view: WebView, request: WebResourceRequest) {
            if (!pairingScreen && request.isForMainFrame && view === browser) pageNavigationPending = false
            val front = !destroyed && view === (pairingView ?: browser) && view.visibility == View.VISIBLE
            if (!startupMark.documentFailed(request.isForMainFrame, front)) return
            if (pairingScreen) {
                view.visibility = View.INVISIBLE
                Log.e(TAG, "PHONE_PAGE_UNREADABLE: Matter could not open the pairing screen.")
                AlertDialog.Builder(this@MatterActivity)
                    .setMessage("Matter couldn’t open. Reinstall the app and try again.")
                    .setPositiveButton(android.R.string.ok) { _, _ -> finish() }
                    .setCancelable(false)
                    .show()
            } else pageFailed()
        }

        override fun onPageFinished(view: WebView, url: String) {
            if (view !== pairingView || url != "$matter$WELCOME_URL_PATH") return
            when (preview?.state) {
                "keyboard" -> {
                    view.requestFocus()
                    view.evaluateJavascript("document.querySelector('input').focus()") {
                        getSystemService(InputMethodManager::class.java).showSoftInput(view, InputMethodManager.SHOW_IMPLICIT)
                    }
                }
                "scanner" -> requestScanner()
                "reset-confirmation" -> view.evaluateJavascript("document.querySelector('dialog').showModal()", null)
            }
        }
    }

    private fun serve(
        url: ServedAddress, method: String, requestHeaders: Map<String, String>, document: Int, prepared: PageRequest? = null,
    ): WebResourceResponse {
        val askedAt = if (BuildConfig.DEBUG) SystemClock.elapsedRealtime() else 0L
        val (origin, path, query) = url
        if (method != "GET" && method != "HEAD") return empty(405, "Method Not Allowed")
        val head = method == "HEAD"
        val address = computerPath(origin, path)
        if (address != null) {
            val connection = documentConnection
            if (pageNavigationPending || connection.document != document) return empty(502, "Bad Gateway")
            val request = try {
                prepared ?: computers.request(document, address.id)
            } catch (_: PhoneFailure) {
                return empty(404, "Not Found")
            }
            val paired = checkNotNull(request.paired)
            val timing = if (BuildConfig.DEBUG) ForwardedTiming(askedAt) else null
            var streaming = false
            return try {
                val answer = request.ask { cancellation ->
                    val access = computers.whileCurrent(paired) {
                        cancellation.checkActive()
                        answers.access(address.id)
                    } ?: throw PhoneFailure(FailureCode.COMPUTER_NOT_ADDED)
                    answers.ask(access, url, method, requestHeaders) {
                        timing?.fetched = true
                        val fetched = connection.protocol.forward(paired, address, method, query, requestHeaders, cancellation)
                        ForwardedAnswer(fetched.status, asThisPage(fetched.headers, paired.computer.origin, address.id),
                            fetched.body)
                    }
                }
                if (answer.status !in 100..599 || answer.status in 300..399) {
                    answer.close()
                    empty(502, "Bad Gateway").also { timing?.observe(it, hasBody = false) }
                } else {
                    val body = if (head || answer.status == 204) {
                        answer.close()
                        null
                    } else request.body(answer.body, finishOnClose = prepared == null)
                    try {
                        request.ask {
                            response(answer.status, answer.headers, body, answer.length)
                                .also { timing?.observe(it, hasBody = body != null) }
                        }.also { streaming = body != null }
                    } catch (failure: Exception) {
                        if (body != null) closeAfterFailure(body, failure)
                        throw failure
                    }
                }
            } catch (_: Exception) {
                empty(502, "Bad Gateway").also { timing?.observe(it, hasBody = false) }
            } finally {
                if (prepared == null && !streaming) request.finish()
            }
        }
        if (origin != ServedOrigin.MATTER) return empty(404, "Not Found")
        val kept = page?.file(path) ?: return empty(404, "Not Found")
        return try {
            val body = if (head) null else kept.file.inputStream().let { prepared?.body(it) ?: it }
            response(200, kept.headers, body, kept.file.length())
        } catch (_: IOException) {
            empty(500, "Page Read Failed")
        }
    }

    private fun pairingAsset(path: String, head: Boolean): WebResourceResponse {
        val asset = path.removePrefix(PHONE_PATH)
        if (!asset.matches(Regex("(?:fonts/)?[a-zA-Z0-9._-]+")) || asset.startsWith('.')) {
            return empty(404, "Not Found")
        }
        val mime = when (asset.substringAfterLast('.')) {
            "html" -> "text/html; charset=utf-8"
            "css" -> "text/css; charset=utf-8"
            "js" -> "text/javascript; charset=utf-8"
            "ttf" -> "font/ttf"
            "woff2" -> "font/woff2"
            else -> return empty(404, "Not Found")
        }
        // The bridge's source lives in assets for document-start registration only.
        if (asset == "bridge.js") return empty(404, "Not Found")
        return try {
            val body = if (head) null else assets.open(asset)
            response(200, mapOf("content-type" to mime, "cache-control" to "no-store"),
                body, body?.available()?.toLong())
        } catch (_: IOException) {
            empty(404, "Not Found")
        }
    }

    private fun assetText(path: String) = assets.open(path).bufferedReader().use { it.readText() }

    @Suppress("DEPRECATION")
    private fun paint(mode: String?) {
        val colors = if (mode == null) this else {
            val config = Configuration(resources.configuration)
            val night = if (mode == "dark") Configuration.UI_MODE_NIGHT_YES else Configuration.UI_MODE_NIGHT_NO
            config.uiMode = (config.uiMode and Configuration.UI_MODE_NIGHT_MASK.inv()) or night
            createConfigurationContext(config)
        }
        val (background, light) = when {
            scanner != null -> Color.BLACK to false
            pairingView == null && mode == null && pageChrome != null -> checkNotNull(pageChrome)
            else -> colors.getColor(R.color.matter_window) to colors.resources.getBoolean(R.bool.matter_light_bars)
        }
        window.setBackgroundDrawable(ColorDrawable(background))
        frame.setBackgroundColor(background)
        browser.setBackgroundColor(background)
        pairingView?.setBackgroundColor(if (scanner == null) background else Color.TRANSPARENT)
        if (Build.VERSION.SDK_INT >= 30) {
            val icons = WindowInsetsController.APPEARANCE_LIGHT_STATUS_BARS or
                WindowInsetsController.APPEARANCE_LIGHT_NAVIGATION_BARS
            window.insetsController?.setSystemBarsAppearance(if (light) icons else 0, icons)
        } else {
            val icons = View.SYSTEM_UI_FLAG_LIGHT_STATUS_BAR or View.SYSTEM_UI_FLAG_LIGHT_NAVIGATION_BAR
            window.decorView.systemUiVisibility =
                (window.decorView.systemUiVisibility and icons.inv()) or (if (light) icons else 0)
        }
    }

    @Suppress("DEPRECATION")
    private fun bars() {
        window.statusBarColor = Color.TRANSPARENT
        window.navigationBarColor = Color.TRANSPARENT
        if (Build.VERSION.SDK_INT >= 29) window.isNavigationBarContrastEnforced = false
        if (Build.VERSION.SDK_INT >= 28) {
            window.attributes = window.attributes.apply {
                layoutInDisplayCutoutMode = WindowManager.LayoutParams.LAYOUT_IN_DISPLAY_CUTOUT_MODE_SHORT_EDGES
            }
        }
        if (Build.VERSION.SDK_INT >= 30) window.setDecorFitsSystemWindows(false)
        else window.decorView.systemUiVisibility = View.SYSTEM_UI_FLAG_LAYOUT_STABLE or
            View.SYSTEM_UI_FLAG_LAYOUT_FULLSCREEN or View.SYSTEM_UI_FLAG_LAYOUT_HIDE_NAVIGATION
        frame.setOnApplyWindowInsetsListener { _, insets ->
            val density = resources.displayMetrics.density
            lastInsets = if (Build.VERSION.SDK_INT >= 30) {
                // As they are with the bars there: nothing under them moves as they go.
                val bars = insets.getInsetsIgnoringVisibility(
                    WindowInsets.Type.systemBars() or WindowInsets.Type.displayCutout(),
                )
                val ime = insets.getInsets(WindowInsets.Type.ime())
                RawInsets(
                    bars = EdgeInsets(bars.left, bars.top, bars.right, bars.bottom),
                    ime = EdgeInsets(ime.left, ime.top, ime.right, ime.bottom),
                    density = density,
                )
            } else {
                val cutout = if (Build.VERSION.SDK_INT >= 28) insets.displayCutout else null
                legacyRawInsets(
                    system = EdgeInsets(
                        insets.systemWindowInsetLeft, insets.systemWindowInsetTop,
                        insets.systemWindowInsetRight, insets.systemWindowInsetBottom,
                    ),
                    stable = EdgeInsets(
                        insets.stableInsetLeft, insets.stableInsetTop,
                        insets.stableInsetRight, insets.stableInsetBottom,
                    ),
                    cutout = EdgeInsets(
                        cutout?.safeInsetLeft ?: 0, cutout?.safeInsetTop ?: 0,
                        cutout?.safeInsetRight ?: 0, cutout?.safeInsetBottom ?: 0,
                    ),
                    density = density,
                )
            }
            syncInsets()
            syncBack()
            if (Build.VERSION.SDK_INT >= 30) WindowInsets.CONSUMED
            else {
                val consumed = insets.consumeSystemWindowInsets()
                if (Build.VERSION.SDK_INT >= 28) consumed.consumeDisplayCutout() else consumed
            }
        }
        if (Build.VERSION.SDK_INT >= 30) frame.setWindowInsetsAnimationCallback(KeyboardMotion())
        frame.requestApplyInsets()
    }

    /** The keyboard on its way up or down, from Android 11 on: the page hears its whole way as it starts, and where it rests. */
    @TargetApi(30)
    private inner class KeyboardMotion : WindowInsetsAnimation.Callback(DISPATCH_MODE_STOP) {
        private var from = 0
        private var told = false

        override fun onPrepare(animation: WindowInsetsAnimation) {
            if (animation.typeMask and WindowInsets.Type.ime() == 0) return
            from = lastInsets?.ime?.bottom ?: 0
            told = false
            keyboardMoves = true
            keyboardFollowed = true
            tellKeyboard(listOf(from))
        }

        override fun onProgress(insets: WindowInsets, running: List<WindowInsetsAnimation>): WindowInsets {
            val motion = running.find { it.typeMask and WindowInsets.Type.ime() != 0 }
            if (told || motion == null) return insets
            // It rests for a frame more. Down it is told so, once: told again, it would falter. Up it is told to
            // go at once, and again once it has moved: what stands on it is over it from the first, never behind.
            val to = lastInsets?.ime?.bottom ?: 0
            told = motion.fraction > 0 || to < from
            val rest = if (motion.fraction > 0 || to > from) 0f else ceil(1000 / browser.display.refreshRate)
            val way = keyboardWay(from, to) { motion.interpolator?.getInterpolation(it) ?: it }
            val began = System.currentTimeMillis() - SystemClock.uptimeMillis() +
                AnimationUtils.currentAnimationTimeMillis() + (rest - motion.fraction * motion.durationMillis).toLong()
            tellKeyboard(way, ", ${motion.durationMillis}, $began")
            return insets
        }

        override fun onEnd(animation: WindowInsetsAnimation) {
            if (animation.typeMask and WindowInsets.Type.ime() == 0) return
            keyboardMoves = false
            tellKeyboard(listOf(lastInsets?.ime?.bottom ?: 0))
        }
    }

    private fun tellKeyboard(heights: List<Int>, motion: String = "") =
        browser.evaluateJavascript(keyboardAt(heights, frame.height, resources.displayMetrics.density, motion)) { follows ->
            // The page doesn't make its room: it comes off the page's height.
            if (follows != "true" && keyboardFollowed && (lastInsets?.ime?.bottom ?: 0) > frame.paddingBottom) {
                keyboardFollowed = false
                syncInsets()
            }
        }

    private fun syncInsets() {
        val now = lastInsets ?: return
        val raw = now.copy(ime = now.ime.copy(bottom = keyboardRoom(frame.paddingBottom, now.ime.bottom, keyboardFollowed && pairingView == null)))
        val layout = resolveInsets(
            raw,
            pageTakesInsets = pairingView != null ||
                pageClearsBars(pageTakesInsets, resources.configuration.smallestScreenWidthDp),
        )
        frame.setPadding(layout.padding.left, layout.padding.top, layout.padding.right, layout.padding.bottom)
        applyPageInsets(layout.css)
        // After the layout these insets bring, whose height it says.
        frame.post { if (!destroyed && !keyboardMoves) tellKeyboard(listOf(lastInsets?.ime?.bottom ?: 0)) }
    }

    private fun applyPageInsets(next: EdgeInsets?) {
        if (next == pageInsets) return
        pageInsets = next
        if (ready) {
            pageScript?.remove()
            pageScript = installBridge(browser, pairingScreen = false)
            pairingView?.let {
                pairingScript?.remove()
                pairingScript = installBridge(it, pairingScreen = true)
            }
        }
        val message = insetsMessage()
        post(insetsObserver, message)
        post(welcome, message)
    }

    /** The insets with the height they go with: `bridge.js` applies them only at that height. */
    private fun insetsMessage(): JSONObject =
        JSONObject().put("insets", pageInsets?.json() ?: JSONObject.NULL)
            .put("height", (frame.height - frame.paddingTop - frame.paddingBottom) / resources.displayMetrics.density)

    override fun onDestroy() {
        destroyed = true
        connectivity.unregisterNetworkCallback(networkCallback)
        connectivity.unregisterNetworkCallback(validatedNetworkCallback)
        closeScanner()
        filePicker.close()
        pairingReplies.clear()
        pairingView?.let {
            frame.removeView(it)
            it.destroy()
        }
        computers.close()
        transport.close()
        work.shutdownNow()
        downloads.shutdown()
        pages.shutdownNow()
        cameraFrames.shutdown()
        frame.removeView(browser)
        browser.destroy()
        super.onDestroy()
    }
}

private class ForwardedTiming(private val askedAt: Long) {
    var fetched = false
    private val reported = AtomicBoolean()

    fun observe(response: WebResourceResponse, hasBody: Boolean) {
        if (!hasBody) {
            report(firstByte = false)
            return
        }
        response.data = object : FilterInputStream(response.data) {
            override fun read(): Int = observed(single = true) { super.read() }

            override fun read(bytes: ByteArray, offset: Int, length: Int): Int =
                observed { super.read(bytes, offset, length) }

            override fun close() {
                report(firstByte = false)
                super.close()
            }
        }
    }

    private inline fun observed(single: Boolean = false, read: () -> Int): Int {
        val result = try {
            read()
        } catch (failure: Exception) {
            report(firstByte = false)
            throw failure
        }
        if (single || result != 0) report(firstByte = result >= 0)
        return result
    }

    private fun report(firstByte: Boolean) {
        if (!reported.compareAndSet(false, true)) return
        val source = if (fetched) "fetched" else "kept"
        val elapsed = SystemClock.elapsedRealtime() - askedAt
        val time = if (firstByte) "first_byte_ms=$elapsed" else "first_byte_ms=none elapsed_ms=$elapsed"
        Log.d(TAG, "forwarded $source $time")
    }
}

private fun originOf(url: Uri): ServedOrigin? = ServedOrigin.of(url.scheme, url.encodedAuthority)

private fun isPageRoot(raw: String?): Boolean {
    val url = raw?.let(Uri::parse) ?: return false
    return originOf(url) == ServedOrigin.MATTER && url.encodedPath == "/"
}

private fun noBody() = ByteArrayInputStream(byteArrayOf())

private fun empty(status: Int, reason: String) =
    WebResourceResponse("text/plain", "UTF-8", status, reason, emptyMap(), noBody())

private fun response(
    status: Int, headers: Map<String, String>, body: InputStream?, localLength: Long? = null,
): WebResourceResponse {
    val content = webViewContent(headers, body, partial = status == 206, localLength = localLength)
    val type = content.contentType
    val mime = type?.substringBefore(';')?.trim()
    val encoding = type?.split(';')?.drop(1)?.firstNotNullOfOrNull { part ->
        val (key, value) = part.trim().split('=', limit = 2).let { it[0] to it.getOrNull(1) }
        value?.trim()?.trim('"')?.takeIf { key.equals("charset", true) }
    }
    val reason = when (status) {
        200 -> "OK"
        204 -> "No Content"
        206 -> "Partial Content"
        404 -> "Not Found"
        else -> "HTTP $status"
    }
    return WebResourceResponse(mime, encoding, status, reason, content.headers, content.body)
}

internal abstract class RendererClient(private val recover: (WebView) -> Unit) : WebViewClient() {
    final override fun onRenderProcessGone(view: WebView, detail: RenderProcessGoneDetail?): Boolean {
        recover(view)
        return true
    }
}
