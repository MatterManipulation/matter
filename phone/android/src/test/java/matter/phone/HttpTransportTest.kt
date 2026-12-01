package matter.phone

import java.net.InetAddress
import java.net.ServerSocket
import java.net.URI
import java.util.concurrent.CompletableFuture
import org.junit.Assert.assertEquals
import org.junit.Test

class HttpTransportTest {
    @Test fun aFileComesCompressedUnlessItsLengthOrARangeIsAskedFor() {
        assertEquals(false, asksPlainly("GET"))
        assertEquals(true, asksPlainly("HEAD"))
        assertEquals(true, asksPlainly("GET", mapOf("range" to "bytes=1-3")))
    }

    private fun asksPlainly(method: String, headers: Map<String, String> = emptyMap()): Boolean =
        ServerSocket(0, 1, InetAddress.getLoopbackAddress()).use { server ->
            val asked = CompletableFuture.supplyAsync {
                server.accept().use { socket ->
                    val lines = socket.getInputStream().bufferedReader().lineSequence().takeWhile { it.isNotEmpty() }.toList()
                    socket.getOutputStream().write("HTTP/1.1 204 No Content\r\nConnection: close\r\n\r\n".toByteArray())
                    lines
                }
            }
            HttpTransport().use { transport ->
                transport.ask(Asked(URI("http://127.0.0.1:${server.localPort}/a.js"), method, headers, Transfer.CONTROL)).close()
            }
            asked.get().any { it.equals("Accept-Encoding: identity", ignoreCase = true) }
        }
}
