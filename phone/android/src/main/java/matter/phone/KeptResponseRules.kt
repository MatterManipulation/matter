package matter.phone

import java.util.Locale

// WebView cannot receive a 304 through interception. Only range headers affect a forwarded answer.
internal fun forwardedHeaders(headers: Map<String, String>): Map<String, String> =
    headers.filterKeys { it.equals("range", true) || it.equals("if-range", true) }

internal fun keptAddress(address: ServedAddress): String =
    address.origin.base + address.path + (address.query?.let { "?$it" } ?: "")

internal data class KeepResponse(val length: Long?)

private val directive = Regex("""[ \t]*([!#$%&'*+.^_`|~0-9A-Za-z-]+)(?:[ \t]*=[ \t]*("(?:[^"\\]|\\.)*"|[!#$%&'*+.^_`|~0-9A-Za-z-]+))?[ \t]*(,|$)""")
private val decimal = Regex("[0-9]+")

internal fun keepResponse(
    method: String, request: Map<String, String>, status: Int, headers: Map<String, String>,
): KeepResponse? {
    if (method != "GET" || forwardedHeaders(request).isNotEmpty() || status != 200) return null
    val control = headers["cache-control"] ?: return null
    var immutable = false
    var next = 0
    while (next < control.length) {
        val part = directive.matchAt(control, next) ?: return null
        val name = part.groupValues[1]
        if (name.equals("no-store", true)) return null
        if (name.equals("immutable", true) && part.groups[2] == null) immutable = true
        next = part.range.last + 1
    }
    if (!immutable) return null
    val length = headers["content-length"]?.let {
        it.trim().takeIf(decimal::matches)?.toLongOrNull() ?: return null
    }
    return KeepResponse(length)
}

internal data class KeptSpan(val start: Long, val length: Long)
internal data class KeptReply(val status: Int, val headers: Map<String, String>, val span: KeptSpan)

private val range = Regex("bytes=([0-9]*)-([0-9]*)", RegexOption.IGNORE_CASE)
private val entityTag = Regex("""(?:W/)?"[!#-~\x80-\xFF]*"""")

internal fun keptReply(
    request: Map<String, String>, headers: Map<String, String>, length: Long,
): KeptReply? {
    val askedHeaders = forwardedHeaders(request)
    val conditions = askedHeaders.mapKeys { it.key.lowercase(Locale.ROOT) }
    if (conditions.size != askedHeaders.size) return null
    val whole = KeptReply(200, headers, KeptSpan(0, length))
    val requested = conditions["range"] ?: return whole.takeIf { "if-range" !in conditions }
    conditions["if-range"]?.trim()?.let { asked ->
        val tag = headers["etag"]?.takeIf(entityTag::matches)
        if (tag == null || !entityTag.matches(asked) || asked.startsWith("W/")) return null
        if (asked != tag) return whole
    }
    if (headers["content-encoding"]?.equals("identity", true) == false) return null
    val match = range.matchEntire(requested.trim()) ?: return null
    val (first, last) = match.destructured
    if (first.isEmpty() && last.isEmpty()) return null
    val start = if (first.isNotEmpty()) first.toLongOrNull() ?: return null else {
        val suffix = last.toLongOrNull() ?: return null
        maxOf(0, length - suffix)
    }
    val end = if (first.isNotEmpty() && last.isNotEmpty()) {
        minOf(length - 1, last.toLongOrNull() ?: return null)
    } else length - 1
    if (start > end) return null
    val span = KeptSpan(start, end - start + 1)
    return KeptReply(206, headers + mapOf(
        "content-range" to "bytes ${span.start}-$end/$length",
        "content-length" to span.length.toString(),
    ), span)
}
