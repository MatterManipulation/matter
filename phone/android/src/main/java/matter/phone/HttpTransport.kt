package matter.phone

import java.io.ByteArrayInputStream
import java.io.Closeable
import java.io.FilterInputStream
import java.io.IOException
import java.io.InputStream
import java.net.HttpURLConnection
import java.net.Proxy
import java.net.SocketTimeoutException
import java.util.concurrent.Executors
import java.util.concurrent.TimeUnit

internal class HttpTransport : Exchange, Closeable {
    private val timers = Executors.newSingleThreadScheduledExecutor()
    private val active = mutableSetOf<HttpURLConnection>()
    private var closed = false

    override fun ask(request: Asked): Answer {
        val connection = request.url.toURL().openConnection(Proxy.NO_PROXY) as HttpURLConnection
        val detach = request.cancellation?.attach(connection::disconnect)
        val totalMs = request.transfer.totalMs
        val started = System.nanoTime()
        val timer = try {
            synchronized(this) {
                if (closed) throw IOException("Connection closed")
                active.add(connection)
                totalMs?.let { timers.schedule({ connection.disconnect() }, it.toLong(), TimeUnit.MILLISECONDS) }
            }
        } catch (failure: Exception) {
            detach?.invoke()
            throw failure
        }
        fun current() {
            request.cancellation?.checkActive()
            if (totalMs != null && System.nanoTime() - started >= TimeUnit.MILLISECONDS.toNanos(totalMs.toLong())) {
                throw SocketTimeoutException("Computer request timed out")
            }
        }
        fun finished() {
            timer?.cancel(false)
            detach?.invoke()
            synchronized(this) { active.remove(connection) }
        }
        try {
            connection.instanceFollowRedirects = false
            connection.useCaches = false
            connection.connectTimeout = request.transfer.connectMs
            connection.readTimeout = request.transfer.idleMs
            connection.requestMethod = request.method
            // A HEAD's length and a range's bytes are the file's own; anything else comes compressed, and Android
            // reads it decoded and drops the header and length it came under.
            if (request.method == "HEAD" || request.headers.keys.any { it.equals("range", ignoreCase = true) }) {
                connection.setRequestProperty("Accept-Encoding", "identity")
            }
            // Control probes (identity, tickets, pairing) run on a fresh connection so
            // a stale pooled socket after sleep or network switch never stalls wake recovery.
            if (request.transfer == Transfer.CONTROL) {
                connection.setRequestProperty("Connection", "close")
            }
            request.headers.forEach { (name, value) -> connection.setRequestProperty(name, value) }
            request.form?.let { form ->
                val body = form.toByteArray(Charsets.UTF_8)
                connection.doOutput = true
                connection.setRequestProperty("Content-Type", "application/x-www-form-urlencoded")
                connection.setFixedLengthStreamingMode(body.size)
                connection.outputStream.use { it.write(body) }
            }
            request.json?.let { json ->
                val body = json.toByteArray(Charsets.UTF_8)
                connection.doOutput = true
                connection.setRequestProperty("Content-Type", "application/json")
                connection.setFixedLengthStreamingMode(body.size)
                connection.outputStream.use { it.write(body) }
            }
            current()
            val status = connection.responseCode
            current()
            if (status < 100) throw IOException("Missing HTTP response")
            val headers = connection.headerFields.filterKeys { it != null }
            val stream = (if (status >= 400) connection.errorStream else connection.inputStream)
                ?: ByteArrayInputStream(byteArrayOf())
            return Answer(status, headers, object : FilterInputStream(stream) {
                override fun read(): Int = super.read().also { current() }
                override fun read(data: ByteArray, start: Int, length: Int): Int =
                    super.read(data, start, length).also { current() }

                override fun close() {
                    try {
                        // Closing a consumed body returns its connection to Android's HTTP pool.
                        super.close()
                    } finally {
                        finished()
                    }
                }
            })
        } catch (failure: Exception) {
            finished()
            connection.disconnect()
            throw failure
        }
    }

    /** Tears down active HTTP connections when the phone changes network,
     * so requests hung on a vanished interface fail fast instead of waiting 10–30s. */
    fun networkChanged() {
        val disconnect = synchronized(this) { active.toList() }
        disconnect.forEach(HttpURLConnection::disconnect)
    }

    override fun close() {
        val disconnect = synchronized(this) {
            closed = true
            active.toList()
        }
        timers.shutdownNow()
        disconnect.forEach(HttpURLConnection::disconnect)
    }
}

internal data class WebViewContent(val contentType: String?, val headers: Map<String, String>, val body: InputStream)

internal fun webViewContent(
    headers: Map<String, String>, body: InputStream?, partial: Boolean = false, localLength: Long? = null,
): WebViewContent {
    fun header(name: String) = headers.entries.firstOrNull { it.key.equals(name, true) }?.value
    val range = if (partial) header("content-range") else null
    val length = header("content-length")?.toLongOrNull()
    val size = if (partial) {
        range?.takeIf { it.startsWith("bytes ") }?.substringAfter('/', "")?.toLongOrNull()
    } else length ?: localLength
    val available = size?.takeIf { it in 0..Int.MAX_VALUE.toLong() }?.toInt() ?: 0
    val keepLength = (size ?: length ?: 0) > Int.MAX_VALUE
    val responseHeaders = headers.filterKeys { name ->
        !name.equals("content-type", true) && (keepLength || !name.equals("content-length", true))
    }
    val stream = body?.let { spanStream(it, range, available) } ?: ByteArrayInputStream(byteArrayOf())
    return WebViewContent(header("content-type"), responseHeaders, stream)
}

private fun spanStream(stream: InputStream, contentRange: String?, size: Int): InputStream {
    val offset = contentRange?.removePrefix("bytes ")?.substringBefore('-')?.toLongOrNull()
        ?.takeIf { it > 0 } ?: 0
    return object : FilterInputStream(stream) {
        private var before = offset

        // WebView reads the whole resource size before it computes a range or reads the body.
        override fun available(): Int = size

        // WebView can skip to the span's absolute offset even on a 206 stream.
        override fun skip(count: Long): Long {
            if (count <= 0) return 0
            val skipped = minOf(count, before)
            before -= skipped
            return skipped + super.skip(count - skipped)
        }

        override fun read(): Int {
            before = 0
            return super.read()
        }

        override fun read(data: ByteArray, start: Int, length: Int): Int {
            before = 0
            return super.read(data, start, length)
        }
    }
}
