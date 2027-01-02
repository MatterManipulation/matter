package matter.phone

import org.json.JSONArray
import org.json.JSONException
import org.json.JSONObject
import java.io.Closeable
import java.io.IOException
import java.io.InputStream
import java.net.IDN
import java.net.URI
import java.net.URISyntaxException
import java.net.URLEncoder
import java.util.Locale
import java.util.concurrent.FutureTask
import java.util.concurrent.TimeUnit
import java.util.concurrent.TimeoutException

private val computerId = Regex("[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}")
private val sessionValue = Regex("[A-Za-z0-9_-]{43}")

internal enum class FailureCode {
    COMPUTER_LINK_UNREADABLE,
    COMPUTER_LINK_REFUSED,
    COMPUTER_LINK_OUTSIDE_NETWORK,
    COMPUTER_ALREADY_ADDED,
    COMPUTER_UNREACHABLE,
    COMPUTER_ANSWERED_WRONG,
    COMPUTER_NOT_ADDED,
    COMPUTER_UNPAIRED,
    COMPUTER_NOT_THE_SAME,
    COMPUTERS_UNREADABLE,
    HOME_FILE_WRITE_FAILED,
    PHONE_PAGE_UNREADABLE,
    PHONE_REQUEST_CANCELLED,
    PHONE_WEBVIEW_UNSUPPORTED,
    PHONE_CAMERA_PERMISSION_DENIED,
    PHONE_CAMERA_UNAVAILABLE,
    PHONE_DEBUG_REACH_UNREADABLE,
}

internal class PhoneFailure(val code: FailureCode, val computer: String? = null) : Exception(code.name) {
    fun json() = JSONObject().put("code", code.name).apply {
        if (computer != null) put("computer", computer)
    }
}

internal class Origin private constructor(val uri: URI) {
    val address: String get() = uri.toString()
    val cookieName: String get() = "__Host-matter-${if (uri.port == -1) 443 else uri.port}"

    companion object {
        fun of(url: URI): Origin? {
            if (!url.scheme.equals("https", ignoreCase = true) || url.rawUserInfo != null) return null
            val authority = url.rawAuthority ?: return null
            if ('@' in authority || '%' in authority) return null
            val rawHost = url.host ?: authority.substringBeforeLast(':', authority)
            if (rawHost.isEmpty()) return null
            val port = if (url.host != null) url.port else {
                if (rawHost == authority) -1 else authority.substringAfterLast(':').toIntOrNull()
                    ?: return null
            }
            if (port !in -1..65535) return null
            val host = if (rawHost.startsWith("[")) rawHost else IDN.toASCII(rawHost)
            return Origin(URI("https", null, host.lowercase(Locale.ROOT), if (port == 443) -1 else port, null, null, null))
        }
    }
}

internal data class PairLink(val origin: Origin, val token: String)

internal fun pairLink(link: String): PairLink {
    try {
        val given = URI(link.trim()).normalize()
        val origin = Origin.of(given)
        if (origin != null && given.rawPath == "/pair" && !given.rawFragment.isNullOrEmpty()) {
            return PairLink(origin, given.rawFragment)
        }
    } catch (_: URISyntaxException) {
        // The bridge returns a code without echoing any of the link.
    } catch (_: IllegalArgumentException) {
        // Invalid host or port.
    }
    throw PhoneFailure(FailureCode.COMPUTER_LINK_UNREADABLE)
}

internal fun at(address: URI, path: String, query: String? = null): URI {
    require(path.startsWith('/') && '#' !in path && '?' !in path)
    return URI("${address.scheme}://${address.rawAuthority}$path" + (query?.let { "?$it" } ?: ""))
}

internal fun cookieFrom(headers: Map<String, List<String>>, name: String): String? =
    headers.entries.asSequence()
        .filter { it.key.equals("set-cookie", ignoreCase = true) }
        .flatMap { it.value.asSequence() }
        .map { it.substringBefore(';') }
        .firstOrNull { it.substringBefore('=').trim() == name }
        ?.substringAfter('=', "")?.trim()?.takeIf(sessionValue::matches)

internal data class Computer(val id: String, val name: String, val origin: Origin) {
    fun json() = JSONObject().put("id", id).put("name", name).put("origin", origin.address)
}

internal class Pairing(private val granted: String?) {
    @Volatile var ended: FailureCode? = if (granted == null) FailureCode.COMPUTER_UNPAIRED else null

    val session: String? get() = granted.takeIf { ended == null }
}

internal class Paired private constructor(val computer: Computer, val pairing: Pairing, val page: String?) {
    constructor(computer: Computer, session: String?, page: String? = null) : this(computer, Pairing(session), page)

    val session: String? get() = pairing.session

    fun credential(): String = session
        ?: throw PhoneFailure(FailureCode.COMPUTER_UNPAIRED, computer.name)

    fun withPage(page: String) = Paired(computer, pairing, page)

    fun withName(name: String) = Paired(computer.copy(name = name), pairing, page)

    init {
        require(computerId.matches(computer.id) && computer.name.isNotBlank() &&
            computer.name.codePointCount(0, computer.name.length) <= 63 &&
            computer.name.none { it.isISOControl() } && computer.name == computer.name.trim())
        require(computer.origin.address.length <= 2048 && (session?.let(sessionValue::matches) != false))
    }
}

/** What a computer removed here said of this phone's pairing there (`Removed` in src/contract/computers.ts). */
internal enum class UnpairedThere(val wire: String) { UNPAIRED("unpaired"), ALREADY("already"), UNCONFIRMED("unconfirmed") }

/** UNPAIR_THERE_MS in src/contract/computers.ts. */
internal const val UNPAIR_WITHIN_MS = 5_000L

internal data class Identity(val id: String, val name: String, val build: String)

internal data class AvailablePage(val record: Paired, val list: PageList, val name: String)

internal enum class Transfer(val connectMs: Int, val idleMs: Int, val totalMs: Int? = null) {
    CONTROL(10_000, 10_000, 10_000),
    APPROVAL(10_000, 130_000, 130_000),
    STREAM(10_000, 30_000),
}

internal data class Asked(
    val url: URI,
    val method: String,
    val headers: Map<String, String>,
    val transfer: Transfer,
    val form: String? = null,
    val cancellation: RequestCancellation? = null,
    val json: String? = null,
)

internal class Answer(
    val status: Int,
    val headers: Map<String, List<String>>,
    val body: InputStream,
) : Closeable {
    override fun close() = body.close()
}

internal fun interface Exchange {
    fun ask(request: Asked): Answer
}

internal fun JSONObject.string(key: String): String = opt(key) as? String ?: throw JSONException(key)

internal class ComputerProtocol(
    private val onRefused: (Paired, FailureCode) -> Unit = { _, _ -> },
    private val onRenamed: (Paired, String) -> Unit = { _, _ -> },
    private val reach: (Origin) -> URI = { it.uri },
    private val network: ComputerNetwork = ComputerNetwork(),
    private val exchange: Exchange,
) {
    fun connectionAttempt() = ComputerProtocol(onRefused, onRenamed, reach, network.connectionAttempt(), exchange)

    fun networkChanged() = network.networkChanged()

    fun checkLink(link: PairLink) {
        network.check(reach(link.origin).host, pairing = true)
    }

    fun pair(
        link: PairLink, code: String, deviceName: String, cancellation: RequestCancellation? = null,
        reached: () -> Unit = {},
    ): Paired {
        val origin = link.origin
        contacting {
            ask(origin, "/pair", method = "HEAD", transfer = Transfer.CONTROL, cancellation = cancellation).use {
                if (it.status != 200) throw PhoneFailure(FailureCode.COMPUTER_UNREACHABLE)
            }
        }
        reached()
        val form = mapOf("token" to link.token, "code" to code, "name" to "Matter on $deviceName")
            .entries.joinToString("&") { (key, value) ->
                "$key=${URLEncoder.encode(value, Charsets.UTF_8.name())}"
            }
        val session = contacting {
            val asked = try {
                ask(origin, "/pair", method = "POST", transfer = Transfer.APPROVAL, form = form, cancellation = cancellation)
            } catch (_: IOException) {
                // The computer answered just before: cut off while it asks there, the link is spent.
                throw PhoneFailure(FailureCode.COMPUTER_LINK_REFUSED)
            }
            asked.use {
                if (it.status == 403) throw PhoneFailure(FailureCode.COMPUTER_LINK_REFUSED)
                val received = if (it.status == 204) cookieFrom(it.headers, origin.cookieName) else null
                received ?: throw PhoneFailure(FailureCode.COMPUTER_ANSWERED_WRONG)
            }
        }
        val said = try {
            whoIs(origin, session, null, cancellation)
        } catch (failure: PhoneFailure) {
            if (failure.code != FailureCode.COMPUTER_UNPAIRED) throw failure
            throw PhoneFailure(FailureCode.COMPUTER_ANSWERED_WRONG)
        }
        return try {
            Paired(Computer(said.id, said.name, origin), session)
        } catch (_: IllegalArgumentException) {
            throw PhoneFailure(FailureCode.COMPUTER_ANSWERED_WRONG)
        }
    }

    fun identify(paired: Paired, cancellation: RequestCancellation? = null): Identity = checkingSession(paired) {
        val computer = paired.computer
        val said = whoIs(computer.origin, paired.credential(), computer.name, cancellation)
        if (said.id != computer.id) throw PhoneFailure(FailureCode.COMPUTER_NOT_THE_SAME, computer.name)
        if (said.name != computer.name) onRenamed(paired, said.name)
        said
    }

    fun ticket(paired: Paired, cancellation: RequestCancellation? = null, stillAdded: () -> Unit): JSONObject {
        val (id, name, origin) = paired.computer
        // One round trip when the computer returns its identity alongside the
        // ticket; an older Matter that answers `{ ticket }` alone falls back to
        // `GET /computer`.
        val (ticket, said) = checkingSession(paired) {
            contacting(name) {
                ask(origin, "/computer/ticket", paired.credential(), method = "POST", transfer = Transfer.CONTROL,
                    cancellation = cancellation, computer = name).use { answer ->
                    val body = computerJson(answer, name)
                    val issued = body.string("ticket")
                    val computer = body.optJSONObject("computer")?.let {
                        Identity(it.string("id"), it.string("name"), it.string("build"))
                    }
                    if (computer != null && computer.id != id) {
                        throw PhoneFailure(FailureCode.COMPUTER_NOT_THE_SAME, name)
                    }
                    issued to computer
                }
            }
        }
        if (said == null) identify(paired, cancellation)
        else if (said.name != name) onRenamed(paired, said.name)
        stillAdded()
        val reached = reach(origin)
        val scheme = if (reached.scheme == "https") "wss" else "ws"
        return JSONObject().put("door", "$scheme://${reached.rawAuthority}/").put("ticket", ticket)
    }

    /** Asks a computer just removed here to end this phone's pairing there, with the session it held,
     * and says what it answered by [withinMs], read as a computer reads it (`unpairThere`,
     * src/server/computers.ts): Matter's own word first, then 204; anything else is unconfirmed. A record
     * holding no session asks nothing and is unconfirmed: its computer may have refused it, or its address
     * answered as another computer, which may still list this phone. Its request ends at the limit. */
    fun unpair(computer: Computer, session: String?, withinMs: Long = UNPAIR_WITHIN_MS): UnpairedThere {
        if (session == null) return UnpairedThere.UNCONFIRMED
        val cancellation = RequestCancellation()
        val asking = FutureTask {
            try {
                ask(computer.origin, "/computer/unpair", session, method = "POST", transfer = Transfer.CONTROL,
                    cancellation = cancellation, computer = computer.name).use {
                    when {
                        it.saysNotPaired() -> UnpairedThere.ALREADY
                        it.status == 204 -> UnpairedThere.UNPAIRED
                        else -> UnpairedThere.UNCONFIRMED
                    }
                }
            } catch (_: Exception) {
                UnpairedThere.UNCONFIRMED
            }
        }
        // Its own thread, so a lookup or connection that hangs past the limit can't hold the answer.
        Thread(asking, "unpair").apply { isDaemon = true }.start()
        return try {
            asking.get(withinMs, TimeUnit.MILLISECONDS)
        } catch (_: TimeoutException) {
            cancellation.cancel { it() }
            UnpairedThere.UNCONFIRMED
        } catch (_: Exception) {
            UnpairedThere.UNCONFIRMED
        }
    }

    fun availablePage(record: Paired, cancellation: RequestCancellation? = null): AvailablePage {
        val identity = identify(record, cancellation)
        val name = identity.name
        val list = pageList(record, name, cancellation)
        if (list.build != identity.build) throw PhoneFailure(FailureCode.PHONE_PAGE_UNREADABLE, name)
        return AvailablePage(record, list, name)
    }

    fun pageList(
        paired: Paired, name: String = paired.computer.name, cancellation: RequestCancellation? = null,
    ) = checkingSession(paired) {
        contacting(name) {
            ask(paired.computer.origin, "/computer/page", paired.credential(), transfer = Transfer.CONTROL,
                cancellation = cancellation, computer = name).use {
                PageList.parse(computerJson(it, name))
            }
        }
    }

    fun pageFile(paired: Paired, path: String, method: String = "GET") = checkingSession(paired) {
        val answer = ask(paired.computer.origin, path, paired.credential(), method, computer = paired.computer.name)
        if (answer.saysNotPaired()) {
            answer.close()
            throw PhoneFailure(FailureCode.COMPUTER_UNPAIRED, paired.computer.name)
        }
        answer
    }

    /** Streams missing page files in one framed response; returns null when an older desktop answers 404. */
    fun pageBundle(
        paired: Paired, page: String, paths: List<String>, cancellation: RequestCancellation? = null,
    ): Answer? = checkingSession(paired) {
        val payload = JSONObject().put("page", page).put("files", JSONArray(paths)).toString()
        val answer = ask(paired.computer.origin, "/computer/page/bundle", paired.credential(),
            method = "POST", transfer = Transfer.STREAM, json = payload, cancellation = cancellation,
            computer = paired.computer.name)
        if (answer.saysNotPaired()) {
            answer.close()
            throw PhoneFailure(FailureCode.COMPUTER_UNPAIRED, paired.computer.name)
        }
        if (answer.status == 404) {
            answer.close()
            return@checkingSession null
        }
        if (answer.status != 200) {
            val status = answer.status
            answer.close()
            throw IOException("Page bundle returned $status")
        }
        answer
    }

    fun forward(
        paired: Paired, address: ComputerPath, method: String, query: String?, headers: Map<String, String>,
        cancellation: RequestCancellation? = null,
    ) = checkingSession(paired) {
        val answer = ask(paired.computer.origin, address.path, paired.credential(), method, query, forwardedHeaders(headers),
            cancellation = cancellation, computer = paired.computer.name)
        // A resource can itself be missing. Keep its HTTP status for WebView.
        if (answer.saysNotPaired()) {
            answer.close()
            throw PhoneFailure(FailureCode.COMPUTER_UNPAIRED, paired.computer.name)
        }
        answer
    }

    private inline fun <T> checkingSession(paired: Paired, work: () -> T): T = try {
        work()
    } catch (failure: PhoneFailure) {
        if (failure.code.sessionRefused && paired.session != null) onRefused(paired, failure.code)
        throw failure
    }

    private fun whoIs(
        origin: Origin, session: String, computer: String?, cancellation: RequestCancellation? = null,
    ): Identity = contacting(computer) {
        ask(origin, "/computer", session, transfer = Transfer.CONTROL, cancellation = cancellation, computer = computer).use {
            val body = computerJson(it, computer)
            Identity(body.string("id"), body.string("name"), body.string("build"))
        }
    }

    private fun ask(
        origin: Origin,
        path: String,
        session: String? = null,
        method: String = "GET",
        query: String? = null,
        passed: Map<String, String> = emptyMap(),
        transfer: Transfer = Transfer.STREAM,
        form: String? = null,
        cancellation: RequestCancellation? = null,
        computer: String? = null,
        json: String? = null,
    ): Answer {
        val target = reach(origin)
        cancellation?.checkActive()
        network.check(target.host, computer)
        val headers = passed + mapOf("Origin" to origin.address, "Host" to origin.uri.rawAuthority)
        val authenticated = if (session == null) headers else headers + ("Cookie" to "${origin.cookieName}=$session")
        val request = Asked(at(target, path, query), method, authenticated, transfer, form, cancellation, json)
        cancellation?.checkActive()
        return exchange.ask(request)
    }
}

// The device-session marker in src/contract/computer-paths.ts.
private fun Answer.saysNotPaired() =
    headers.entries.firstOrNull { it.key.equals("matter-not-paired", ignoreCase = true) }?.value?.singleOrNull() == "1"

private fun computerJson(answer: Answer, computer: String?): JSONObject {
    if (answer.saysNotPaired()) throw PhoneFailure(FailureCode.COMPUTER_UNPAIRED, computer)
    if (answer.status == 404 || answer.status == 503) throw PhoneFailure(FailureCode.COMPUTER_UNREACHABLE, computer)
    if (answer.status != 200) throw PhoneFailure(FailureCode.COMPUTER_ANSWERED_WRONG, computer)
    // Control routes contain only short JSON metadata, including a bounded page inventory.
    return JSONObject(answer.body.readAtMost(2 * 1024 * 1024).toString(Charsets.UTF_8))
}

private inline fun <T> contacting(computer: String? = null, work: () -> T): T = try {
    work()
} catch (_: IOException) {
    throw PhoneFailure(FailureCode.COMPUTER_UNREACHABLE, computer)
} catch (_: JSONException) {
    throw PhoneFailure(FailureCode.COMPUTER_ANSWERED_WRONG, computer)
} catch (_: IllegalArgumentException) {
    throw PhoneFailure(FailureCode.COMPUTER_ANSWERED_WRONG, computer)
}

private fun InputStream.readAtMost(limit: Int): ByteArray {
    val output = java.io.ByteArrayOutputStream()
    val buffer = ByteArray(8192)
    while (true) {
        val n = read(buffer)
        if (n == -1) return output.toByteArray()
        if (output.size() + n > limit) throw JSONException("Oversize control answer")
        output.write(buffer, 0, n)
    }
}

internal enum class ServedOrigin(val label: String, val base: String) {
    MATTER("matter", "https://matter.localhost"),
    FILES("files", "https://files.localhost"),
    MCP_APPS("mcp-apps", "https://mcp-apps.localhost");

    companion object {
        fun of(scheme: String?, authority: String?): ServedOrigin? =
            entries.firstOrNull { it.base == "$scheme://$authority" }

        fun forBridge() = JSONObject().put("files", FILES.base).put("apps", MCP_APPS.base)
    }
}

internal data class ComputerPath(val id: String, val path: String)

internal fun computerPath(origin: ServedOrigin, path: String): ComputerPath? {
    val match = Regex("^/computers/(${computerId.pattern})(/.*)$").matchEntire(path) ?: return null
    val (id, rest) = match.destructured
    val prefix = if (origin == ServedOrigin.MATTER) "" else "/${origin.label}"
    return ComputerPath(id, prefix + rest)
}

private val namingHeaders = setOf("access-control-allow-origin", "content-security-policy")
private val privateHeaders = setOf("connection", "keep-alive", "transfer-encoding", "date", "set-cookie", "set-cookie2")
private val policyToken = Regex("[^\\s;]+")

internal fun asThisPage(headers: Map<String, List<String>>, from: Origin, computer: String? = null): Map<String, String> {
    val origins = ServedOrigin.entries.associate { origin ->
        if (origin == ServedOrigin.MATTER) from.address to origin.base
        else "${from.address}/${origin.label}/" to
            (if (computer == null) "${origin.base}/" else "${origin.base}/computers/$computer/")
    }
    return headers.mapNotNull { (name, values) ->
        val key = name.lowercase(Locale.ROOT)
        if (key in privateHeaders) return@mapNotNull null
        val value = values.joinToString(", ")
        key to if (key in namingHeaders) policyToken.replace(value) { origins[it.value] ?: it.value } else value
    }.toMap()
}
