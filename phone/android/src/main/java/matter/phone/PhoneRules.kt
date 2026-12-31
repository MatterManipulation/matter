package matter.phone

import org.json.JSONObject
import java.net.URI
import java.net.URISyntaxException
import java.util.Locale

/** Probes finish independently. Their keys are positions in the roster. */
internal fun <T> pageToShow(shown: String?, reachable: Map<Int, T>, fingerprint: (T) -> String): T? =
    reachable.entries.minWithOrNull(compareBy({ fingerprint(it.value) != shown }, { it.key }))?.value

internal fun <T> firstPageReady(reachable: Map<Int, T>, pending: Set<Int>): T? {
    val best = reachable.minByOrNull { it.key } ?: return null
    return best.value.takeUnless { pending.any { rank -> rank < best.key } }
}

internal sealed interface PageDocument {
    data object Empty : PageDocument
    data class Shown(val kept: KeptPage) : PageDocument
    data class Failed(val kept: KeptPage) : PageDocument

    val page get() = (this as? Shown)?.kept
    val retryPage get() = (this as? Failed)?.kept

    fun failed(): PageDocument = page?.let(::Failed) ?: this
}

internal enum class RefreshFailureView { KEEP_PAGE, WELCOME, WELCOME_WITH_RETRY }

internal fun refreshFailureView(hasKeptPage: Boolean, code: FailureCode): RefreshFailureView = when {
    hasKeptPage -> RefreshFailureView.KEEP_PAGE
    code == FailureCode.COMPUTERS_UNREADABLE -> RefreshFailureView.WELCOME
    else -> RefreshFailureView.WELCOME_WITH_RETRY
}

internal fun pageLeaves(answer: String?, askedDocument: Int, currentDocument: Int): Boolean =
    askedDocument == currentDocument && answer == "false"

internal enum class PageBack { IGNORE, HANDLED, MISSING_HANDLER, LEAVE }

internal fun pageBack(
    answer: String?, askedDocument: Int, currentDocument: Int, lastMissingHandlerDocument: Int?, navigationPending: Boolean,
): PageBack = when {
    navigationPending || askedDocument != currentDocument -> PageBack.IGNORE
    pageLeaves(answer, askedDocument, currentDocument) -> PageBack.LEAVE
    answer == "true" -> PageBack.HANDLED
    lastMissingHandlerDocument == askedDocument -> PageBack.LEAVE
    else -> PageBack.MISSING_HANDLER
}

/** Tells the page how far a back gesture is, 0 to 1, or null once it is cancelled. An older page has no such function. */
internal fun backPreview(progress: Float?): String = "window.matterBackPreview?.($progress)"

/** The pairing screen over a page answers Back itself. */
internal fun systemTakesBack(pageLeaves: Boolean, pairing: Boolean): Boolean = pageLeaves && !pairing

internal val FailureCode.sessionRefused: Boolean
    get() = this == FailureCode.COMPUTER_UNPAIRED || this == FailureCode.COMPUTER_NOT_THE_SAME

internal fun welcomeRecovery(failure: PhoneFailure?, retry: Boolean, forget: String?): JSONObject =
    JSONObject().put("retry", retry).put("forget", forget).put("failure", failure?.json()).apply {
        if (forget != null && failure?.code?.sessionRefused == true) put("pairAgain", true)
    }

internal fun deviceName(configured: String?, marketing: () -> String?, model: String): String =
    configured?.trim()?.takeIf { it.isNotEmpty() }
        ?: marketing()?.trim()?.takeIf { it.isNotEmpty() }
        ?: model

private fun parsedUri(raw: String): URI? = try {
    URI(raw)
} catch (_: URISyntaxException) {
    null
}

internal fun externalLink(raw: String): URI? {
    val uri = parsedUri(raw) ?: return null
    return when (uri.scheme?.lowercase(Locale.ROOT)) {
        "http", "https" -> uri.takeIf { it.host != null && it.rawUserInfo == null }
        "mailto" -> uri.takeIf { it.isOpaque && it.rawSchemeSpecificPart.isNotBlank() }
        else -> null
    }
}

internal data class ServedAddress(val origin: ServedOrigin, val path: String, val query: String?)

internal fun shareAddress(raw: String): ServedAddress? {
    val url = parsedUri(raw) ?: return null
    val origin = ServedOrigin.of(url.scheme, url.rawAuthority) ?: return null
    return ServedAddress(origin, url.rawPath.ifEmpty { "/" }, url.rawQuery)
}

internal enum class Haptic { TAP, DONE, ASK }

internal class HapticGate {
    private var last: Long? = null

    fun take(now: Long): Boolean {
        if (last?.let { now - it < 100 } == true) return false
        last = now
        return true
    }
}

/** As long as a browser counts a press. */
private const val PRESS_MS = 5_000L

/** Whether the page may read the clipboard now. A screen reader's click reaches no activity as a press, so none is asked while it explores by touch. */
internal fun clipboardReadable(pressedAt: Long?, now: Long, exploring: Boolean): Boolean =
    exploring || (pressedAt != null && now - pressedAt <= PRESS_MS)

internal fun openExternal(raw: String, launch: (URI) -> Boolean): Boolean =
    externalLink(raw)?.let(launch) ?: false
