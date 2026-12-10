package matter.phone

import java.io.ByteArrayInputStream
import java.io.FileOutputStream
import java.io.IOException
import java.io.InputStream
import java.net.URI
import java.util.concurrent.CountDownLatch
import java.util.concurrent.Executors
import java.util.concurrent.TimeUnit.SECONDS
import org.junit.Assert.*
import org.junit.Rule
import org.junit.Test
import org.junit.rules.TemporaryFolder

class KeptResponsesTest {
    @get:Rule val folder = TemporaryFolder()

    private val computer = "11111111-1111-4111-8111-111111111111"
    private val other = "22222222-2222-4222-8222-222222222222"
    private val address = address(computer, "app.js")
    private val origin = checkNotNull(Origin.of(URI("https://100.64.2.3")))
    private val record = Paired(Computer(computer, "Computer", origin), "a".repeat(43))
    private val reload = mapOf(
        "If-None-Match" to """"6-a"""",
        "If-Modified-Since" to "Sun, 06 Nov 1994 08:49:37 GMT",
    )
    private val immutable = mapOf(
        "cache-control" to "max-age=31536000, immutable",
        "content-type" to "application/javascript",
        "content-length" to "6",
        "etag" to """W/"6-a"""",
        "access-control-allow-origin" to ServedOrigin.MATTER.base,
    )

    @Test fun aWholeAnswerSurvivesRestartAndServesGetAndHeadWithoutTheComputer() {
        val store = KeptResponses(folder.root)
        assertEquals("abcdef", store.ask(store.access(computer), address, "GET", emptyMap()) { answer() }.text())
        val reopened = KeptResponses(folder.root)
        val access = reopened.access(computer)
        for (method in listOf("GET", "HEAD")) {
            reopened.ask(access, address, method, emptyMap(), ::unexpectedFetch).use {
                assertEquals(200, it.status)
                assertEquals(immutable, it.headers)
                assertEquals(if (method == "HEAD") "" else "abcdef", it.body.readBytes().decodeToString())
            }
        }
    }

    @Test fun aPersonalFileReachesTheComputerEveryTime() {
        val store = KeptResponses(folder.root)
        val personal = address.copy(origin = ServedOrigin.FILES)
        for (bytes in listOf("first!", "second")) {
            val reply = store.ask(store.access(computer), personal, "GET", emptyMap()) {
                answer(bytes, immutable + ("cache-control" to "no-store, immutable"))
            }
            assertEquals(bytes, reply.text())
        }
        assertTrue(folder.root.walk().none { it.isFile })
    }

    @Test fun anUnwritableStoreStillServesTheWholeAnswerAndKeepsNothing() {
        val failures = mutableListOf<KeptResponses.Failure>()
        val store = KeptResponses(folder.root, logFailure = { failures.add(it) },
            openCopy = { throw IOException("Read-only store") })
        val access = store.access(computer)
        for (bytes in listOf("abcdef", "ghijkl")) {
            val reply = store.ask(access, address, "GET", emptyMap()) { answer(bytes) }
            assertEquals(immutable, reply.headers)
            assertEquals(bytes, reply.text())
            assertTrue(folder.root.walk().none { it.isFile })
        }
        assertEquals(listOf(KeptResponses.Failure.WRITE), failures)
    }

    @Test fun aCorruptEntryIsDroppedBeforeAskingTheComputer() {
        val store = KeptResponses(folder.root)
        val access = store.access(computer)
        store.ask(access, address, "GET", emptyMap()) { answer() }.text()
        val entry = folder.root.walk().single { it.isFile }
        entry.writeBytes(byteArrayOf(0, 0, 0, 2, '{'.code.toByte(), 'x'.code.toByte()))

        val reply = store.ask(access, address, "GET", emptyMap()) {
            assertFalse(entry.exists())
            answer("remote")
        }
        assertEquals("remote", reply.text())
        assertEquals("remote", store.ask(access, address, "GET", emptyMap(), ::unexpectedFetch).text())
    }

    @Test fun aCopyFailingHalfwayStillServesEveryByteAndDeletesTheCopy() {
        var full = false
        val store = KeptResponses(folder.root, openCopy = { temp ->
            object : FileOutputStream(temp) {
                override fun write(bytes: ByteArray, offset: Int, length: Int) {
                    if (full) throw IOException("Disk full")
                    super.write(bytes, offset, length)
                }
            }
        })
        val access = store.access(computer)
        val bytes = ByteArray(6)
        store.ask(access, address, "GET", emptyMap()) { answer() }.use { reply ->
            assertEquals(3, reply.body.read(bytes, 0, 3))
            full = true
            assertEquals(3, reply.body.read(bytes, 3, 3))
            assertTrue(folder.root.walk().none { it.isFile })
            assertEquals(-1, reply.body.read())
        }
        assertEquals("abcdef", bytes.decodeToString())
    }

    @Test fun aDeclaredLengthMismatchFailsAndKeepsNothing() {
        val store = KeptResponses(folder.root)
        val access = store.access(computer)
        val reply = store.ask(access, address, "GET", emptyMap()) { answer("abc") }
        assertThrows(IOException::class.java) { reply.text() }
        assertEquals("abcdef", store.ask(access, address, "GET", emptyMap()) { answer() }.text())
    }

    @Test fun aBrokenTransferCanBeReadAgainOnlyFromTheComputer() {
        val store = KeptResponses(folder.root)
        val access = store.access(computer)
        val cut = object : InputStream() {
            private var read = false
            override fun read(): Int {
                if (read) throw IOException("Connection cut short")
                read = true
                return 'a'.code
            }
        }
        store.ask(access, address, "GET", emptyMap()) { ForwardedAnswer(200, immutable, cut) }.use {
            assertEquals('a'.code, it.body.read())
            assertThrows(IOException::class.java) { it.body.read() }
            assertTrue(folder.root.walk().none { file -> file.isFile })
        }
        assertEquals("abcdef", store.ask(access, address, "GET", emptyMap()) { answer() }.text())
    }

    @Test fun aReaderClosingEarlyLeavesNoEntryOrStage() {
        val store = KeptResponses(folder.root)
        val access = store.access(computer)
        store.ask(access, address, "GET", emptyMap()) { answer() }.use {
            assertEquals('a'.code, it.body.read())
        }
        assertTrue(folder.root.walk().none { it.isFile })
        assertEquals("ABCDEF", store.ask(access, address, "GET", emptyMap()) { answer("ABCDEF") }.text())
    }

    @Test fun aReaderClosingAtContentLengthKeepsTheWholeAnswer() {
        val store = KeptResponses(folder.root)
        val access = store.access(computer)
        store.ask(access, address, "GET", emptyMap()) { answer() }.use {
            assertEquals(6, it.body.read(ByteArray(6)))
        }
        assertEquals("abcdef", store.ask(access, address, "GET", emptyMap(), ::unexpectedFetch).text())
    }

    @Test fun aWholeAnswerWithoutContentLengthCanBeKept() {
        val store = KeptResponses(folder.root)
        val access = store.access(computer)
        assertEquals("abcdef", store.ask(access, address, "GET", emptyMap()) {
            answer(headers = immutable - "content-length")
        }.text())
        assertEquals("abcdef", store.ask(access, address, "GET", emptyMap(), ::unexpectedFetch).text())
    }

    @Test fun oversizeAnswersStillStreamEveryByteAndReachTheComputerAgain() {
        val store = KeptResponses(folder.root, answerLimit = 5)
        val access = store.access(computer)
        for (headers in listOf(immutable, immutable - "content-length")) {
            for (bytes in listOf("abcdef", "ghijkl")) {
                assertEquals(bytes, store.ask(access, address, "GET", emptyMap()) { answer(bytes, headers) }.text())
                assertTrue(folder.root.walk().none { it.isFile })
            }
        }
    }

    @Test fun aKeptSpanCarriesTheRightHeadersAndEndsAtItsLastByte() {
        val store = KeptResponses(folder.root)
        val access = store.access(computer)
        store.ask(access, address, "GET", emptyMap()) { answer() }.text()
        for ((range, expected) in mapOf(
            "bytes=1-3" to ("bytes 1-3/6" to "bcd"),
            "bytes=4-" to ("bytes 4-5/6" to "ef"),
            "bytes=-2" to ("bytes 4-5/6" to "ef"),
        )) {
            val (header, bytes) = expected
            store.ask(access, address, "GET", mapOf("Range" to range), ::unexpectedFetch).use {
                assertEquals(206, it.status)
                assertEquals(header, it.headers["content-range"])
                assertEquals(bytes.length.toString(), it.headers["content-length"])
                assertEquals(bytes, it.body.readBytes().decodeToString())
            }
        }
    }

    @Test fun reloadingAKeptAddressDoesNotAskTheComputer() {
        val store = KeptResponses(folder.root)
        val asked = address.copy(query = "a=%2F&b=/")
        store.ask(store.access(computer), asked, "GET", emptyMap()) { answer() }.text()

        val protocol = ComputerProtocol { unexpectedFetch() }
        assertEquals("abcdef", forward(KeptResponses(folder.root), protocol, asked, reload))
    }

    @Test fun reloadingAKeptAddressFinishesWhileAnotherExchangeIsPending() {
        val store = KeptResponses(folder.root)
        store.ask(store.access(computer), address, "GET", emptyMap()) { answer() }.text()
        val miss = address(computer, "missing.js")
        val entered = CountDownLatch(1)
        val release = CountDownLatch(1)
        val protocol = ComputerProtocol { asked ->
            if (asked.url.path != computerPath(miss.origin, miss.path)?.path) unexpectedFetch()
            entered.countDown()
            check(release.await(10, SECONDS))
            Answer(200, emptyMap(), ByteArrayInputStream("remote".toByteArray()))
        }
        val requests = Executors.newFixedThreadPool(2)
        try {
            val slow = requests.submit<String> { forward(store, protocol, miss, emptyMap()) }
            assertTrue("The miss must reach the computer first", entered.await(5, SECONDS))
            val kept = requests.submit<String> { forward(store, protocol, address, reload) }
            assertEquals("abcdef", kept.get(5, SECONDS))
            release.countDown()
            assertEquals("remote", slow.get(5, SECONDS))
        } finally {
            release.countDown()
            requests.shutdown()
            assertTrue(requests.awaitTermination(5, SECONDS))
        }
    }

    @Test fun anUnanswerableSpanGoesToTheComputer() {
        val store = KeptResponses(folder.root)
        val access = store.access(computer)
        store.ask(access, address, "GET", emptyMap()) { answer() }.text()
        for (request in listOf(
            mapOf("Range" to "bytes=0-1,3-4"),
            mapOf("Range" to "bytes=6-"),
        )) {
            assertEquals("remote", store.ask(access, address, "GET", request) { answer("remote") }.text())
        }
        assertEquals("abcdef", store.ask(access, address, "GET", emptyMap(), ::unexpectedFetch).text())
    }

    @Test fun touchingAnEntryMakesTheOtherComputerTheFirstToBeEvicted() {
        val replyHeaders = mapOf("cache-control" to "immutable", "content-length" to "440")
        val store = KeptResponses(folder.root, capacity = 1024)
        val access = store.access(computer)
        val second = address(other, "second.js")
        val third = address(computer, "third.js")
        val bytes = "z".repeat(440)
        store.ask(access, address, "GET", emptyMap()) { answer(bytes, replyHeaders) }.text()
        store.ask(store.access(other), second, "GET", emptyMap()) { answer(bytes, replyHeaders) }.text()
        store.ask(access, address, "HEAD", emptyMap(), ::unexpectedFetch).use {
            assertEquals(200, it.status)
        }
        store.ask(access, third, "GET", emptyMap()) { answer(bytes, replyHeaders) }.text()

        val reopened = KeptResponses(folder.root, capacity = 1024)
        assertEquals(bytes, reopened.ask(reopened.access(computer), address, "GET", emptyMap(), ::unexpectedFetch).text())
        assertEquals(bytes, reopened.ask(reopened.access(computer), third, "GET", emptyMap(), ::unexpectedFetch).text())
        assertEquals("remote", reopened.ask(reopened.access(other), second, "GET", emptyMap()) {
            answer("remote", emptyMap())
        }.text())
    }

    @Test fun droppingOneComputerErasesItsEntriesAndRetiresItsInFlightTransfer() {
        val store = KeptResponses(folder.root)
        val old = store.access(computer)
        val second = address(other, "app.js")
        val inFlight = address(computer, "pending.js")
        store.ask(old, address, "GET", emptyMap()) { answer() }.text()
        store.ask(store.access(other), second, "GET", emptyMap()) { answer("123456") }.text()
        store.ask(old, inFlight, "GET", emptyMap()) { answer() }.use {
            assertEquals('a'.code, it.body.read())
            store.drop(computer)
            assertEquals("bcdef", it.body.readBytes().decodeToString())
        }

        val reopened = KeptResponses(folder.root)
        val replacement = reopened.access(computer)
        assertEquals("123456", reopened.ask(reopened.access(other), second, "GET", emptyMap(), ::unexpectedFetch).text())
        for (removed in listOf(address, inFlight)) {
            assertEquals("remote", reopened.ask(replacement, removed, "GET", emptyMap()) { answer("remote") }.text())
        }
    }

    @Test fun onlyAnExplicitRefusalDropsKeptAnswers() {
        val store = KeptResponses(folder.root)
        var saved = listOf(record)
        val sessions = object : Sessions {
            override fun read() = saved
            override fun write(computers: List<Paired>) { saved = computers }
        }
        lateinit var computers: Computers
        var response: () -> Answer = { answer(404) }
        val protocol = ComputerProtocol(onRefused = { record, code -> computers.sessionRefused(record, code) }) { request ->
            assertEquals("/computer/ticket", request.url.path)
            response()
        }
        computers = Computers(sessions, protocol, store::drop)
        val access = computers.whileCurrent(record) { store.access(computer) }!!
        store.ask(access, address, "GET", emptyMap()) { answer() }.text()

        val gateway = assertThrows(PhoneFailure::class.java) { protocol.ticket(record) {} }
        assertEquals(FailureCode.COMPUTER_UNREACHABLE, gateway.code)
        assertNotNull(saved.single().session)
        assertEquals("abcdef", store.ask(access, address, "GET", emptyMap(), ::unexpectedFetch).text())

        response = ::unpaired
        val refused = assertThrows(PhoneFailure::class.java) { protocol.ticket(record) {} }
        assertEquals(FailureCode.COMPUTER_UNPAIRED, refused.code)
        assertEquals(computer, saved.single().computer.id)
        assertNull(saved.single().session)
        val current = computers.whileCurrent(record) { store.access(computer) }!!
        assertEquals("remote", store.ask(current, address, "GET", emptyMap()) { answer("remote") }.text())
    }

    @Test fun aFailedDropBlocksKeptAnswersForOldAndNewAccess() {
        val store = KeptResponses(folder.root, erase = { throw IOException("Cannot erase") })
        val old = store.access(computer)
        store.ask(old, address, "GET", emptyMap()) { answer() }.text()
        val entry = folder.root.walk().single { it.isFile }
        assertEquals("abcdef", store.ask(old, address, "GET", emptyMap(), ::unexpectedFetch).text())

        assertThrows(KeptResponseFailure::class.java) { store.drop(computer) }
        assertTrue(entry.isFile)
        assertEquals("remote", store.ask(old, address, "GET", emptyMap()) { answer("remote") }.text())
        val current = store.access(computer)
        for (bytes in listOf("first!", "second")) {
            assertEquals(bytes, store.ask(current, address, "GET", emptyMap()) { answer(bytes) }.text())
        }
    }

    @Test fun openingAfterAppExitDiscardsTheUnpublishedCopyAndPreviousFormat() {
        val store = KeptResponses(folder.root)
        val pending = store.ask(store.access(computer), address, "GET", emptyMap()) { answer() }
        pending.use {
            assertEquals('a'.code, it.body.read())
            val oldFormat = folder.newFolder("forwarded-answers-0").resolve("old.answer")
            oldFormat.writeText("old bytes")
            val reopened = KeptResponses(folder.root)
            assertEquals("remote", reopened.ask(reopened.access(computer), address, "GET", emptyMap()) {
                answer("remote", emptyMap())
            }.text())
            assertFalse(oldFormat.exists())
            assertTrue(folder.root.walk().none { file -> file.isFile })
        }
    }

    private fun address(id: String, name: String) =
        ServedAddress(ServedOrigin.MATTER, "/computers/$id/quarks/example/revision/$name", null)

    private fun answer(bytes: String = "abcdef", headers: Map<String, String> = immutable) =
        ForwardedAnswer(200, headers, ByteArrayInputStream(bytes.toByteArray()))

    private fun forward(
        store: KeptResponses, protocol: ComputerProtocol, url: ServedAddress, headers: Map<String, String>,
    ): String = store.ask(store.access(computer), url, "GET", headers) {
        val path = checkNotNull(computerPath(url.origin, url.path))
        val fetched = protocol.forward(record, path, "GET", url.query, headers)
        ForwardedAnswer(fetched.status, asThisPage(fetched.headers, origin, computer), fetched.body)
    }.text()

    private fun unexpectedFetch(): Nothing = throw AssertionError("Asked the computer for a kept answer")

    private fun ForwardedAnswer.text() = use { it.body.readBytes().decodeToString() }
}
