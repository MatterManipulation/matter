package matter.phone

import org.junit.Assert.assertEquals
import org.junit.Assert.assertNotEquals
import org.junit.Assert.assertNull
import org.junit.Test

class KeptResponseRulesTest {
    private val headers = mapOf("cache-control" to "public, ImMuTaBlE", "content-length" to "3")

    @Test fun onlyGetMayBeKept() {
        assertNull(keepResponse("HEAD", emptyMap(), 200, headers))
    }

    @Test fun aRequestForASpanMayNotBeKept() {
        assertNull(keepResponse("GET", mapOf("rAnGe" to "bytes=0-"), 200, headers))
    }

    @Test fun browserValidatorsDoNotPreventKeepingAWholeAnswer() {
        val request = mapOf("IF-NONE-MATCH" to "\"seen\"", "If-Modified-Since" to "Sun, 06 Nov 1994 08:49:37 GMT")
        assertEquals(KeepResponse(3), keepResponse("GET", request, 200, headers))
    }

    @Test fun onlyStatus200MayBeKept() {
        assertNull(keepResponse("GET", emptyMap(), 206, headers))
    }

    @Test fun immutableMustBeADirective() {
        val control = """private="public, immutable, other", max-age=31536000"""
        assertNull(keepResponse("GET", emptyMap(), 200, headers + ("cache-control" to control)))
    }

    @Test fun noStoreOverridesImmutable() {
        val control = """public, extension="one, two", immutable, NO-STORE"""
        assertNull(keepResponse("GET", emptyMap(), 200, headers + ("cache-control" to control)))
    }

    @Test fun lengthMustBeUnambiguousWhenSupplied() {
        assertNull(keepResponse("GET", emptyMap(), 200, headers + ("content-length" to "3, 4")))
    }

    @Test fun theKeyContainsTheWholeAddressAsAsked() {
        val path = "/computers/11111111-1111-4111-8111-111111111111/quarks/a%2Fb.js"
        val url = ServedAddress(ServedOrigin.MATTER, path, "x=%2F&x=/")
        assertEquals("https://matter.localhost$path?x=%2F&x=/", keptAddress(url))
        assertNotEquals(keptAddress(url), keptAddress(url.copy(origin = ServedOrigin.FILES)))
        assertNotEquals(keptAddress(url), keptAddress(url.copy(origin = ServedOrigin.MCP_APPS)))
        assertNotEquals(keptAddress(url), keptAddress(url.copy(path = path.replace('1', '2'))))
        assertNotEquals(keptAddress(url), keptAddress(url.copy(query = "x=/&x=%2F")))
        assertNotEquals(keptAddress(url.copy(query = null)), keptAddress(url.copy(query = "")))
    }
}
