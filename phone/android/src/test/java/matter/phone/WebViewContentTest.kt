package matter.phone

import android.content.ContextWrapper
import android.webkit.WebView
import java.io.ByteArrayInputStream
import org.junit.Assert.*
import org.junit.Test

class WebViewContentTest {
    @Test fun rendererTerminationIsHandledAndRecoversTheDeadView() {
        val dead = WebView(ContextWrapper(null))
        val recovered = mutableListOf<WebView>()
        val client = object : RendererClient({ recovered += it }) {}

        assertTrue(client.onRenderProcessGone(dead, null))
        assertEquals(listOf(dead), recovered)
    }

    @Test fun webViewOwnsTypeAndLengthWhileRangeHeadersPassThrough() {
        val content = webViewContent(mapOf(
            "CoNtEnT-TyPe" to "video/mp4",
            "CONTENT-LENGTH" to "100",
            "Content-Range" to "bytes 100-199/1000",
            "Accept-Ranges" to "bytes",
        ), stream(), partial = true)
        assertEquals(mapOf("Content-Range" to "bytes 100-199/1000", "Accept-Ranges" to "bytes"), content.headers)
        assertEquals("video/mp4", content.contentType)
    }

    @Test fun availableReportsTheWholeReplyLengthBeforeReading() {
        val content = webViewContent(mapOf("content-length" to "3"), stream())
        assertEquals(3, content.body.available())
        assertEquals("abc", content.body.readBytes().decodeToString())
    }

    @Test fun aSpanReportsTheWholeFileSizeAndSkipsToTheSameByte() {
        val content = webViewContent(mapOf(
            "content-range" to "bytes 100-199/1000", "content-length" to "100",
        ), stream(), partial = true)
        assertEquals(1000, content.body.available())
        assertEquals(101L, content.body.skip(101))
        assertEquals("bc", content.body.readBytes().decodeToString())
    }

    @Test fun aSuffixReportsTheWholeFileSize() {
        val content = webViewContent(mapOf(
            "content-range" to "bytes 997-999/1000", "content-length" to "3",
        ), stream(), partial = true)
        assertEquals(1000, content.body.available())
        assertEquals(997L, content.body.skip(997))
        assertEquals("abc", content.body.readBytes().decodeToString())
    }

    @Test fun unknownLengthsAndEmptyBodiesReportZero() {
        val buffered = ByteArrayInputStream(byteArrayOf(1))
        assertEquals(0, webViewContent(emptyMap(), buffered).body.available())
        assertEquals(0, webViewContent(mapOf(
            "content-range" to "bytes 2-4/*", "content-length" to "3",
        ), stream(), partial = true).body.available())
        assertEquals(0, webViewContent(mapOf("content-length" to "100"), null).body.available())
    }

    @Test fun aThreeGiBReplyKeepsItsLengthHeaderAndReportsZero() {
        val headers = mapOf("Content-Length" to "3221225472", "Content-Type" to "video/mp4")
        val content = webViewContent(headers, ByteArrayInputStream(byteArrayOf(1)))
        assertEquals(mapOf("Content-Length" to "3221225472"), content.headers)
        assertEquals(0, content.body.available())
    }

    private fun stream() = object : ByteArrayInputStream("abc".toByteArray()) {
        override fun available() = 0
    }
}
