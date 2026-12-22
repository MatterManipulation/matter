package matter.phone

import org.json.JSONArray
import org.junit.Assert.*
import org.junit.Test
import java.io.ByteArrayInputStream
import java.io.File
import java.io.IOException
import java.net.URI

private const val ID = "3beaf358-9860-45aa-a5c1-31dee998eaa1"
private const val OTHER = "b30ac3e4-623d-4513-a137-54ba95ac0a84"
private const val ADDRESS = "https://100.64.2.3:8443"
private val token = "x".repeat(43)
private val origin = pairLink("$ADDRESS/pair#link").origin

internal fun answer(status: Int, body: String = "", headers: Map<String, List<String>> = emptyMap()) =
    Answer(status, headers, ByteArrayInputStream(body.toByteArray()))

private fun said(id: String = ID) = answer(200, """{"id":"$id","name":"Desktop","build":"build-a"}""")
internal fun unpaired() = answer(404, headers = mapOf("Matter-Not-Paired" to listOf("1")))

private fun approved() = answer(204, headers = mapOf("Set-Cookie" to
    listOf("__Host-matter-8443=$token; Path=/; Secure; HttpOnly")))

private fun code(expected: FailureCode, action: () -> Unit): PhoneFailure {
    val failure = assertThrows(PhoneFailure::class.java, action)
    assertEquals(expected.name, failure.json().getString("code"))
    assertFalse(failure.json().has("session"))
    return failure
}

class ComputerProtocolTest {
    private val paired = Paired(Computer(ID, "Desktop", origin), token)

    @Test fun pairingReadsTheOriginAndFragmentFromTheWholeLink() {
        val given = pairLink("  HTTPS://Example.Test:443/pair?from=desktop#one%2Ftwo  ")
        assertEquals("https://example.test", given.origin.address)
        assertEquals("__Host-matter-443", given.origin.cookieName)
        assertEquals("one%2Ftwo", given.token)
        assertEquals("https://xn--bcher-kva.test:8443",
            pairLink("https://bücher.test:8443/pair#link").origin.address)
    }

    @Test fun invalidLinksFailWithoutReturningTheirContents() {
        for (link in listOf("", "http://example.test/pair#link", "$ADDRESS/pair", "$ADDRESS/other#link",
            "https://person@example.test/pair#link", "https://example.test:99999/pair#link")) {
            assertEquals(setOf("code"), code(FailureCode.COMPUTER_LINK_UNREADABLE) { pairLink(link) }.json().keys().asSequence().toSet())
        }
    }

    @Test fun aDoubleSlashStaysInThePathAndTheOriginalQuerySurvives() {
        val request = at(URI("https://ours.test:8443"), "//elsewhere.test/x%2Fy", "name=a%26b")
        assertEquals("ours.test:8443", request.rawAuthority)
        assertEquals("//elsewhere.test/x%2Fy", request.rawPath)
        assertEquals("name=a%26b", request.rawQuery)
        val path = computerPath(ServedOrigin.FILES, "/computers/$ID//elsewhere.test/x")
        assertEquals(ComputerPath(ID, "/files//elsewhere.test/x"), path)
    }

    @Test fun renamingUsesExactOriginTokensAndStripsCookies() {
        val alternate = "https://100.64.2.3:84430"
        val source = "$ADDRESS/files/"
        val csp = "img-src $source $alternate;\tframe-src $ADDRESS/mcp-apps/ $source" + "other"
        val headers = asThisPage(mapOf("Content-Security-Policy" to listOf(csp),
            "Access-Control-Allow-Origin" to listOf(ADDRESS),
            "Set-Cookie" to listOf("private"),
            "X-Other" to listOf(ADDRESS)), origin, ID)
        assertEquals("https://matter.localhost", headers["access-control-allow-origin"])
        assertEquals("img-src https://files.localhost/computers/$ID/ $alternate;\t" +
            "frame-src https://mcp-apps.localhost/computers/$ID/ ${source}other", headers["content-security-policy"])
        assertEquals(ADDRESS, headers["x-other"])
        assertFalse(headers.containsKey("set-cookie"))
    }

    @Test fun theBridgeAdvertisesTheFilesAndAppDocumentOrigins() {
        val served = ServedOrigin.forBridge()
        assertEquals("https://files.localhost", served.getString("files"))
        assertEquals("https://mcp-apps.localhost", served.getString("apps"))
        assertEquals(setOf("files", "apps"), served.keys().asSequence().toSet())
    }

    @Test fun theCookieIsReadOnlyUnderItsExactNameAndPort() {
        val name = "__Host-matter-8443"
        val headers = mapOf("sEt-CoOkIe" to listOf("${name}0=other; Secure", "$name = $token ; HttpOnly"))
        assertEquals(token, cookieFrom(headers, name))
        assertNull(cookieFrom(headers, "__Host-matter-443"))
        assertNull(cookieFrom(mapOf("Set-Cookie" to listOf("$name=short")), name))
    }

    @Test fun aPairingPostsTheApprovalCodeAndKeepsOnlyTheAcceptedComputer() {
        val protocol = ComputerProtocol { asked ->
            when {
                asked.method == "HEAD" && asked.url.path == "/pair" -> answer(200)
                asked.method == "POST" && asked.url.path == "/pair" &&
                    asked.form == "token=link&code=0421&name=Matter+on+Pixel+8" &&
                    asked.headers == mapOf("Host" to "100.64.2.3:8443", "Origin" to ADDRESS) &&
                    asked.transfer.totalMs == 130_000 -> approved()
                asked.method == "GET" && asked.url.path == "/computer" &&
                    asked.headers["Cookie"] == "__Host-matter-8443=$token" &&
                    asked.transfer.totalMs == 10_000 -> said()
                else -> answer(404)
            }
        }
        assertEquals(ID, protocol.pair(pairLink("$ADDRESS/pair#link"), "0421", "Pixel 8").computer.id)
    }

    @Test fun pairingRefusalTransportFailureAndUnexpectedReplyHaveDifferentCodes() {
        val link = pairLink("$ADDRESS/pair#link")
        code(FailureCode.COMPUTER_LINK_REFUSED) { ComputerProtocol { if (it.method == "HEAD") answer(200) else answer(403) }.pair(link, "0421", "Pixel") }
        val unreachable = code(FailureCode.COMPUTER_UNREACHABLE) {
            ComputerProtocol { throw IOException() }.pair(link, "0421", "Pixel")
        }
        val badApproval = code(FailureCode.COMPUTER_ANSWERED_WRONG) {
            ComputerProtocol { if (it.method == "HEAD") answer(200) else answer(204) }.pair(link, "0421", "Pixel")
        }
        val missingIdentity = code(FailureCode.COMPUTER_ANSWERED_WRONG) {
            ComputerProtocol {
                when {
                    it.method == "HEAD" -> answer(200)
                    it.url.path == "/pair" -> approved()
                    else -> unpaired()
                }
            }
                .pair(link, "0421", "Pixel")
        }
        for (failure in listOf(unreachable, badApproval, missingIdentity)) {
            assertFalse(failure.json().has("computer"))
        }
    }

    @Test fun aPairingProbesBeforeItAsksForApproval() {
        val calls = mutableListOf<String>()
        val protocol = ComputerProtocol { request ->
            calls += "${request.method} ${request.url.path}"
            when {
                request.method == "HEAD" && request.url.path == "/pair" -> {
                    assertEquals(10_000, request.transfer.totalMs)
                    answer(200)
                }
                request.method == "POST" -> approved()
                else -> said()
            }
        }
        protocol.pair(pairLink("$ADDRESS/pair#link"), "0421", "Pixel") {
            calls += "show approval"
        }
        assertEquals(listOf("HEAD /pair", "show approval", "POST /pair", "GET /computer"), calls)
    }

    @Test fun sharedNetworkCasesUseOnlyTheConfiguredResolverAndNeverSendAPairingRequest() {
        val cases = JSONArray(File("../network-cases.json").readText())
        for (i in 0 until cases.length()) {
            val case = cases.getJSONObject(i)
            val host = case.getString("host")
            val addresses = case.getJSONArray("addresses")
            val network = ComputerNetwork { resolved ->
                assertEquals(host, resolved)
                assertTrue("Looked up a name outside ts.net", host.endsWith(".ts.net"))
                List(addresses.length()) { checkNotNull(literalAddress(addresses.getString(it))) }
            }
            when (val inside = case.get("inside")) {
                true -> network.check(host, pairing = true)
                false, "unknown" -> {
                    val expected = if (inside == false) FailureCode.COMPUTER_LINK_OUTSIDE_NETWORK
                        else FailureCode.COMPUTER_UNREACHABLE
                    assertEquals(host, expected,
                        assertThrows(PhoneFailure::class.java) { network.check(host, pairing = true) }.code)
                }
                else -> error("Invalid network case: $inside")
            }
        }

        val protocol = ComputerProtocol(network = ComputerNetwork { throw AssertionError("Looked up an outside domain") }) {
            throw AssertionError("Asked a computer outside the network")
        }
        code(FailureCode.COMPUTER_LINK_OUTSIDE_NETWORK) {
            protocol.checkLink(pairLink("https://evilts.net/pair#link"))
        }
    }

    @Test fun aLookupExceptionIsUnreachableAtPairing() {
        val protocol = ComputerProtocol(network = ComputerNetwork {
            throw java.net.UnknownHostException()
        }) { error("Sent a request to an unresolved name") }
        code(FailureCode.COMPUTER_UNREACHABLE) {
            protocol.checkLink(pairLink("https://away.example.ts.net/pair#test"))
        }
    }

    @Test fun twoForwardsReuseTheDocumentsCheckUntilTheNetworkChanges() {
        val origin = pairLink("https://studio.example.ts.net/pair#test").origin
        val record = Paired(Computer(ID, "Desktop", origin), token)
        var available = true
        var lookups = 0
        val client = ComputerProtocol(network = ComputerNetwork {
            lookups++
            if (available) listOf(checkNotNull(literalAddress("100.64.2.3"))) else emptyList()
        }) { answer(200, "file") }
        val document = client.connectionAttempt()
        fun forward() = document.forward(record, ComputerPath(ID, "/asset"), "GET", null, emptyMap()).use {
            it.body.readBytes().decodeToString()
        }
        assertEquals("file", forward())
        available = false
        assertEquals("file", forward())
        assertEquals(1, lookups)
        client.networkChanged()
        code(FailureCode.COMPUTER_UNREACHABLE) { forward() }
        assertEquals(2, lookups)
        available = true
        assertEquals("file", forward())
        assertEquals(3, lookups)
    }

    @Test fun aNewRequestChecksTheNetworkAgainAndDoesNotRevokeTheSession() {
        val origin = pairLink("https://studio.example.ts.net/pair#test").origin
        val record = Paired(Computer(ID, "Desktop", origin), token)
        var address = "100.64.0.1"
        var sent = 0
        val protocol = ComputerProtocol(
            onRefused = { _, _ -> error("Revoked a computer that moved outside the network") },
            network = ComputerNetwork { listOf(checkNotNull(literalAddress(address))) },
        ) {
            sent++
            assertEquals("studio.example.ts.net", it.url.host)
            said()
        }
        assertEquals(ID, protocol.identify(record).id)
        address = "192.0.2.1"
        for (ask in listOf<() -> Unit>(
            { protocol.availablePage(record) }, { protocol.pageFile(record, "/").close() },
            { protocol.ticket(record) {} },
            { protocol.forward(record, ComputerPath(ID, "/asset"), "GET", null, emptyMap()).close() },
        )) {
            assertEquals("Desktop", code(FailureCode.COMPUTER_UNREACHABLE, ask).computer)
        }
        assertEquals(1, sent)
        assertEquals(token, record.session)
    }

    @Test fun aRefusalIsSavedAndReopenedWithoutReusingTheOldCredential() {
        var saved = encodeRoster(listOf(paired))
        val store = object : Sessions {
            override fun read() = decodeRoster(saved)
            override fun write(computers: List<Paired>) { saved = encodeRoster(computers) }
        }
        lateinit var computers: Computers
        var exchanges = 0
        val protocol = ComputerProtocol(onRefused = { record, code -> computers.sessionRefused(record, code) }) {
            exchanges++
            unpaired()
        }
        computers = Computers(store, protocol)
        code(FailureCode.COMPUTER_UNPAIRED) { protocol.identify(computers.all().single()) }
        val reopened = Computers(store, protocol)
        code(FailureCode.COMPUTER_UNPAIRED) { protocol.identify(reopened.all().single()) }
        assertEquals(1, exchanges)
        assertFalse(JSONArray(saved).getJSONObject(0).has("session"))
        assertEquals(ID, reopened.all().single().computer.id)
    }

    @Test fun thePageSourceUsesTheNameFromTheCurrentIdentity() {
        val protocol = ComputerProtocol { request ->
            when (request.url.path) {
                "/computer" -> answer(200, """{"id":"$ID","name":"Studio Mac","build":"build-a"}""")
                "/computer/page" -> answer(200, """{"build":"build-a","page":"page-a","files":["/"]}""")
                else -> answer(404)
            }
        }
        val available = protocol.availablePage(paired)
        assertEquals("Studio Mac", available.name)
        assertEquals("page-a", available.list.page)
    }

    @Test fun ticketBuysInOneRoundTripWhenComputerIdentityIsReturnedAndFallsBackForOlderMatters() {
        val oneRtt = ComputerProtocol { request ->
            if (request.method == "POST" && request.url.path == "/computer/ticket" &&
                request.transfer.totalMs == 10_000) {
                answer(200, """{"ticket":"one-use","computer":{"id":"$ID","name":"Desktop","build":"build-a"}}""")
            } else throw AssertionError("Unexpected fallback request: ${request.method} ${request.url.path}")
        }
        val fast = oneRtt.ticket(paired) {}
        assertEquals("wss://100.64.2.3:8443/", fast.getString("door"))
        assertEquals("one-use", fast.getString("ticket"))
        assertEquals(setOf("door", "ticket"), fast.keys().asSequence().toSet())

        var legacyIdentified = false
        val legacy = ComputerProtocol { request ->
            if (request.method == "POST" && request.url.path == "/computer/ticket" &&
                request.transfer.totalMs == 10_000) {
                answer(200, """{"ticket":"legacy-use"}""")
            } else if (request.method == "GET" && request.url.path == "/computer" &&
                request.transfer.totalMs == 10_000) {
                legacyIdentified = true
                said()
            } else answer(404)
        }
        val slow = legacy.ticket(paired) {}
        assertTrue(legacyIdentified)
        assertEquals("legacy-use", slow.getString("ticket"))

        val changed = ComputerProtocol { request ->
            if (request.method == "POST" && request.url.path == "/computer/ticket") {
                answer(200, """{"ticket":"bad","computer":{"id":"$OTHER","name":"Other","build":"build-a"}}""")
            } else answer(404)
        }
        val failure = code(FailureCode.COMPUTER_NOT_THE_SAME) { changed.ticket(paired) {} }
        assertEquals("Desktop", failure.json().getString("computer"))
    }

    @Test fun ticketReportsAnUnpairedComputerOnTheTicketRequest() {
        val protocol = ComputerProtocol { request ->
            if (request.method != "POST" || request.url.path != "/computer/ticket") {
                throw AssertionError("Unexpected request: ${request.method} ${request.url.path}")
            }
            unpaired()
        }
        val failure = code(FailureCode.COMPUTER_UNPAIRED) { protocol.ticket(paired) {} }
        assertEquals("Desktop", failure.json().getString("computer"))
    }

    @Test fun ticketSeparatesAnEndedPairingFromABadAnswer() {
        code(FailureCode.COMPUTER_UNPAIRED) {
            ComputerProtocol { unpaired() }.ticket(paired) {}
        }
        code(FailureCode.COMPUTER_ANSWERED_WRONG) {
            ComputerProtocol { answer(200, """{"ticket":1}""") }.ticket(paired) {}
        }
    }

    @Test fun anUnavailableControlRouteKeepsTheSession() {
        val routes = mapOf<String, (ComputerProtocol) -> Unit>(
            "/computer" to { it.identify(paired) },
            "/computer/ticket" to { it.ticket(paired) {} },
            "/computer/page" to { it.pageList(paired) },
        )
        for ((route, ask) in routes) {
            for ((status, headers) in listOf(404 to emptyMap(), 404 to mapOf("matter-not-paired" to listOf("0")),
                503 to emptyMap())) {
                val protocol = ComputerProtocol(onRefused = { _, _ -> throw AssertionError("Revoked a session on $status") }) {
                    if (it.url.path == route) answer(status, headers = headers) else said()
                }
                assertEquals("Desktop", code(FailureCode.COMPUTER_UNREACHABLE) { ask(protocol) }.computer)
            }
        }
    }

    @Test fun aForwardedFileKeepsItsStatusUnlessMatterRefusesTheSession() {
        val path = ComputerPath(ID, "/asset")
        for (status in listOf(404, 503)) {
            val protocol = ComputerProtocol(onRefused = { _, _ -> throw AssertionError("Revoked a session on $status") }) {
                answer(status)
            }
            protocol.forward(paired, path, "GET", null, emptyMap()).use { assertEquals(status, it.status) }
        }
        val protocol = ComputerProtocol { unpaired() }
        code(FailureCode.COMPUTER_UNPAIRED) {
            protocol.forward(paired, path, "GET", null, emptyMap()).close()
        }
    }

    @Test fun forwardingPassesTheSpanAndDropsTheBrowserConditionals() {
        val protocol = ComputerProtocol { request ->
            val keys = request.headers.keys.map { it.lowercase() }.toSet()
            if (request.url.rawPath == "//elsewhere.test/a" && request.url.host == "100.64.2.3" &&
                request.method == "GET" && request.headers["Cookie"] == "__Host-matter-8443=$token" &&
                request.headers["Range"] == "bytes=1-3" && request.headers["If-Range"] == "tag" &&
                keys == setOf("range", "if-range", "cookie", "origin", "host")) {
                answer(206, "bcd", mapOf("Content-Range" to listOf("bytes 1-3/6")))
            } else answer(400)
        }
        protocol.forward(paired, ComputerPath(ID, "//elsewhere.test/a"), "GET", null,
            mapOf("Range" to "bytes=1-3", "If-Range" to "tag", "If-None-Match" to "tag",
                "If-Match" to "tag", "If-Modified-Since" to "date", "If-Unmodified-Since" to "date")).use {
            assertEquals(206, it.status)
            val ranged = webViewContent(asThisPage(it.headers, origin, ID), it.body, partial = true).body
            assertEquals(1L, ranged.skip(1))
            assertEquals("bcd", ranged.readBytes().decodeToString())
        }
    }

    @Test fun forwardsAndPageFilesHaveOnlyConnectAndIdleLimits() {
        val protocol = ComputerProtocol { request ->
            if (request.transfer.totalMs == null && request.transfer.connectMs == 10_000 &&
                request.transfer.idleMs == 30_000) answer(200, "finished") else answer(408)
        }
        protocol.forward(paired, ComputerPath(ID, "/video"), "GET", null, emptyMap()).use {
            assertEquals("finished", it.body.readBytes().decodeToString())
        }
        protocol.pageFile(paired, "/page.js").use {
            assertEquals("finished", it.body.readBytes().decodeToString())
        }
    }

    @Test fun rememberingAPageDoesNotReplaceTheSessionOrExposeItsFingerprint() {
        val store = MemorySessions()
        val protocol = ComputerProtocol {
            when {
                it.method == "HEAD" -> answer(200)
                it.url.path == "/pair" -> approved()
                else -> said()
            }
        }
        val computers = Computers(store, protocol)
        val record = computers.add(pairLink("$ADDRESS/pair#link"), "0421", "Pixel")
        computers.remember(record, "page-a")
        val reopened = Computers(store, protocol)
        assertEquals("page-a", reopened.all().single().page)
        assertEquals(record.session, reopened.all().single().session)
        assertTrue(computers.isCurrent(record))
        assertFalse(reopened.snapshot().getJSONArray("computers").getJSONObject(0).has("page"))
    }

    @Test fun unpairingAsksWithTheRemovedSessionAndReadsTheAnswerAsAComputerDoes() {
        val asked = mutableListOf<Asked>()
        fun answered(reply: () -> Answer, session: String? = token) =
            ComputerProtocol { asked.add(it); reply() }.unpair(paired.computer, session)
        assertEquals(UnpairedThere.UNPAIRED, answered({ answer(204) }))
        val request = asked.single()
        assertEquals("POST", request.method)
        assertEquals(URI("$ADDRESS/computer/unpair"), request.url)
        assertEquals("__Host-matter-8443=$token", request.headers["Cookie"])
        assertEquals(UnpairedThere.ALREADY, answered(::unpaired))
        // Matter's own word comes first, as a computer reads it.
        assertEquals(UnpairedThere.ALREADY,
            answered({ answer(204, headers = mapOf("matter-not-paired" to listOf("1"))) }))
        for (other in listOf(404, 200, 500, 503)) {
            assertEquals(UnpairedThere.UNCONFIRMED, answered({ answer(other) }))
        }
        // Only Matter's own word says it had ended this phone's pairing.
        assertEquals(UnpairedThere.UNCONFIRMED,
            answered({ answer(404, headers = mapOf("matter-not-paired" to listOf("0"))) }))
        assertEquals(UnpairedThere.UNCONFIRMED, answered({ throw IOException() }))
        asked.clear()
        // A record that holds no session can't say its pairing there ended: nothing is asked.
        assertEquals(UnpairedThere.UNCONFIRMED, answered({ answer(204) }, session = null))
        assertTrue(asked.isEmpty())
    }

    @Test fun aComputerThatNeverAnswersAnUnpairIsUnconfirmedAtTheLimitAndItsRequestEnds() {
        val ended = java.util.concurrent.CountDownLatch(1)
        val protocol = ComputerProtocol { request ->
            request.cancellation!!.attach { ended.countDown() }
            ended.await()
            throw IOException()
        }
        val started = System.nanoTime()
        assertEquals(UnpairedThere.UNCONFIRMED, protocol.unpair(paired.computer, token, withinMs = 50))
        assertTrue(System.nanoTime() - started < java.util.concurrent.TimeUnit.SECONDS.toNanos(2))
        assertTrue(ended.await(2, java.util.concurrent.TimeUnit.SECONDS))
    }

    @Test fun cancellationDisconnectsTheAskAndPreventsALateApprovalFromSaving() {
        val store = MemorySessions()
        val attempt = RequestCancellation()
        var disconnected = false
        val protocol = ComputerProtocol { request ->
            if (request.method == "HEAD") answer(200)
            else if (request.url.path == "/pair") {
                val detach = request.cancellation!!.attach { disconnected = true }
                assertTrue(attempt.cancel { it() })
                detach()
                approved()
            } else said()
        }
        val computers = Computers(store, protocol)
        assertThrows(java.util.concurrent.CancellationException::class.java) {
            computers.add(pairLink("$ADDRESS/pair#link"), "0421", "Pixel", attempt)
        }
        assertTrue(disconnected)
        assertTrue(store.read().isEmpty())
    }

    @Test fun anotherOriginWithTheSameIDCannotReplaceTheSession() {
        val protocol = ComputerProtocol { request ->
            when {
                request.method == "HEAD" -> answer(200)
                request.url.path == "/pair" -> approved()
                else -> said()
            }
        }
        val store = MemorySessions()
        val computers = Computers(store, protocol)
        computers.add(pairLink("$ADDRESS/pair#link"), "0421", "Pixel")
        code(FailureCode.COMPUTER_ALREADY_ADDED) {
            computers.add(pairLink("https://100.64.2.4:8443/pair#link"), "0421", "Pixel")
        }
        val view = computers.snapshot().getJSONArray("computers").getJSONObject(0)
        assertEquals("$ADDRESS", view.getString("origin"))
        assertEquals(setOf("id", "name", "origin"), view.keys().asSequence().toSet())
        assertEquals(ADDRESS, store.read().single().computer.origin.address)
        computers.remove(ID)
        assertTrue(store.read().isEmpty())
        code(FailureCode.COMPUTER_NOT_ADDED) { computers.remove(ID) }
    }

    @Test fun aFreshLinkReplacesTheRefusedSessionAtTheSameAddress() {
        val store = MemorySessions().apply { write(listOf(paired)) }
        val replacement = "y".repeat(43)
        lateinit var computers: Computers
        val protocol = ComputerProtocol(onRefused = { record, code -> computers.sessionRefused(record, code) }) { request ->
            when {
                request.method == "HEAD" -> answer(200)
                request.url.path == "/pair" -> answer(204, headers = mapOf("Set-Cookie" to
                    listOf("${origin.cookieName}=$replacement; Path=/; Secure; HttpOnly")))
                request.headers["Cookie"] == "${origin.cookieName}=$replacement" -> said()
                else -> unpaired()
            }
        }
        computers = Computers(store, protocol)
        code(FailureCode.COMPUTER_UNPAIRED) { protocol.identify(paired) }

        computers.add(pairLink("$ADDRESS/pair#fresh"), "0421", "Pixel")

        val saved = store.read().single()
        assertEquals(ID, saved.computer.id)
        assertEquals(replacement, saved.session)
    }

    @Test fun removingAComputerBeforeItsQueuedRequestStartsSendsNothing() {
        val store = MemorySessions().apply { write(listOf(paired)) }
        val sent = mutableListOf<URI>()
        val protocol = ComputerProtocol { request ->
            sent += request.url
            answer(200)
        }
        val computers = Computers(store, protocol)
        val request = computers.request(computers.requests.document, ID)
        computers.remove(ID)

        runCatching {
            request.ask { cancellation ->
                protocol.forward(checkNotNull(request.paired), ComputerPath(ID, "/files/report"), "GET", null,
                    emptyMap(), cancellation).close()
            }
        }

        assertTrue(sent.isEmpty())
    }

    @Test fun removingAComputerStopsAnOpenBody() {
        val store = MemorySessions().apply { write(listOf(paired)) }
        val protocol = ComputerProtocol { answer(200, "abc") }
        val computers = Computers(store, protocol)
        val request = computers.request(computers.requests.document, ID)
        val remote = request.ask { cancellation ->
            protocol.forward(checkNotNull(request.paired), ComputerPath(ID, "/files/report"), "GET", null,
                emptyMap(), cancellation)
        }
        request.body(remote.body, finishOnClose = true).use { body ->
            assertEquals('a'.code, body.read())
            computers.remove(ID)
            assertThrows(IOException::class.java) { body.read() }
        }
    }

    @Test fun reloadingSettlesTheOldDocumentsPendingTicket() {
        val computers = Computers(MemorySessions().apply { write(listOf(paired)) },
            ComputerProtocol { throw AssertionError("The ticket has yet to start") })
        val failures = mutableListOf<FailureCode>()
        computers.request(computers.requests.document, ID) { failures += it.code }

        computers.requests.replaceDocument()

        assertEquals(listOf(FailureCode.PHONE_REQUEST_CANCELLED), failures)
    }

    @Test fun removingTheLastOfflineComputerPersistsAnEmptyRoster() {
        val store = MemorySessions().apply { write(listOf(paired)) }
        val protocol = ComputerProtocol { throw AssertionError("Removal needs no network") }
        Computers(store, protocol).remove(ID)
        val reopened = Computers(store, protocol).snapshot()
        assertTrue(reopened.getBoolean("ok"))
        assertEquals(0, reopened.getJSONArray("computers").length())
    }

    @Test fun anUnreadableStoreRefusesChangesAndIsLeftAlone() {
        val store = object : Sessions {
            override fun read(): List<Paired> = throw IOException()
            override fun write(computers: List<Paired>) = throw AssertionError("Overwrote unreadable data")
        }
        val computers = Computers(store, ComputerProtocol { throw AssertionError("Paired without a readable store") })
        assertFalse(computers.snapshot().getBoolean("ok"))
        code(FailureCode.COMPUTERS_UNREADABLE) { computers.add(pairLink("$ADDRESS/pair#link"), "0421", "Pixel") }
    }

    @Test fun resetClearsAnUnreadableStoreOnlyAfterThePagesAreRemoved() {
        var stored = true
        val store = object : Sessions {
            override fun read(): List<Paired> = if (stored) throw IOException() else emptyList()
            override fun write(computers: List<Paired>) { stored = false }
        }
        val protocol = ComputerProtocol { throw AssertionError("Reset must stay local") }
        val computers = Computers(store, protocol)
        code(FailureCode.HOME_FILE_WRITE_FAILED) { computers.reset { throw IOException() } }
        assertTrue(stored)
        assertFalse(computers.snapshot().getBoolean("ok"))
        computers.reset {}
        assertFalse(stored)
        assertTrue(computers.all().isEmpty())
        assertTrue(Computers(store, protocol).snapshot().getBoolean("ok"))
    }

    @Test fun aFailedWriteNeverPublishesTheChange() {
        val store = object : Sessions {
            override fun read() = listOf(paired)
            override fun write(computers: List<Paired>) = throw IOException()
        }
        val computers = Computers(store, ComputerProtocol { throw AssertionError("Remove must stay local") })
        code(FailureCode.HOME_FILE_WRITE_FAILED) { computers.remove(ID) }
        assertEquals(ID, computers.snapshot().getJSONArray("computers").getJSONObject(0).getString("id"))
    }

    private class MemorySessions : Sessions {
        private var records = emptyList<Paired>()
        override fun read() = records
        override fun write(computers: List<Paired>) { records = computers }
    }
}
