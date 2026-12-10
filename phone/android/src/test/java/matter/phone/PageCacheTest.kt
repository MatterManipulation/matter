package matter.phone

import org.json.JSONArray
import org.json.JSONException
import org.json.JSONObject
import org.junit.Assert.*
import org.junit.Rule
import org.junit.Test
import org.junit.rules.TemporaryFolder
import java.io.ByteArrayInputStream
import java.io.ByteArrayOutputStream
import java.io.IOException
import java.nio.ByteBuffer
import java.nio.file.Files
import java.util.concurrent.Executor

class PageCacheTest {
    @get:Rule val files = TemporaryFolder()
    private val inline = Executor(Runnable::run)
    private val origin = pairLink("https://100.64.2.3/pair#link").origin
    private val paired = Paired(Computer("3beaf358-9860-45aa-a5c1-31dee998eaa1", "Desktop", origin), "x".repeat(43))
    private val first = "DwWkq4iNdp3BiDBFxI7bED4uhtOK8kTxXMy-JBJ-rQA"
    private val second = "YSVnVhJarhZ4DSNjEuuvgD_ULHj1lvuBdp9xab3Gxi8"
    private val inventoryPage = "0ilgVuS-TUwl16bvYFrCA1lAQvn4EO4kHcWcOkpQ35s"
    private val inventory = """{"build":"compatible","page":"$inventoryPage","files":["/","/assets/page.js","/vendor/effect/Hash"]}"""

    @Test fun theInventoryAndTheKeptPageUseExactPathsAndServerTypes() {
        val protocol = ComputerProtocol { request ->
            if (request.headers["Cookie"] == null) answer(404)
            else when (request.url.path) {
                "/computer/page" -> answer(200, inventory)
                "/" -> document()
                "/assets/page.js" -> answer(200, "chunk", mapOf("Content-Type" to listOf("text/javascript")))
                "/vendor/effect/Hash" -> answer(200, "hash", mapOf("Content-Type" to listOf("application/javascript")))
                else -> answer(404)
            }
        }
        val cache = PageCache(files.root, inline)
        cache.keep(protocol.pageList(paired), origin, { path, method -> protocol.pageFile(paired, path, method) }) { true }
        val reopened = PageCache(files.root, inline).newest()!!
        assertEquals("compatible", reopened.build)
        assertEquals(inventoryPage, reopened.page)
        assertEquals("document", reopened.file("/")!!.file.readText())
        assertEquals("hash", reopened.file("/vendor/effect/Hash")!!.file.readText())
        assertEquals("application/javascript", reopened.file("/vendor/effect/Hash")!!.headers["content-type"])
        assertNull(reopened.file("/vendor/effect/Hash.js"))
        assertEquals("frame-src https://files.localhost/ https://mcp-apps.localhost/",
            reopened.file("/")!!.headers["content-security-policy"])
    }

    @Test fun offlineStartupRetryCanReopenTheFailedDocument() {
        val cache = PageCache(files.root, inline)
        val list = PageList.parse(JSONObject("""{"build":"compatible","page":"$first","files":["/"]}"""))
        val kept = cache.keep(list, origin, { _, _ -> document() }) { true }
        val failed = PageDocument.Shown(kept).failed()
        assertNull(failed.page)
        val retried = failed.retryPage
        assertEquals("document", retried?.file("/")?.file?.readText())
    }

    @Test fun anIncompleteBuildIsNeverOfferedForOfflineOpen() {
        val cache = PageCache(files.root, inline)
        val ready = PageList.parse(JSONObject("""{"build":"compatible","page":"$first","files":["/"]}"""))
        cache.keep(ready, origin, { _, _ -> document() }) { true }
        val next = PageList.parse(JSONObject("""{"build":"compatible","page":"$second","files":["/","/assets/page.js"]}"""))
        assertThrows(IOException::class.java) {
            cache.keep(next, origin, { path, _ -> if (path == "/") document() else answer(404) }) { true }
        }
        assertNull(cache.held(second))
        assertEquals(first, cache.newest()!!.page)
    }

    @Test fun aKeptFingerprintDoesNotDownloadAgain() {
        val cache = PageCache(files.root, inline)
        val list = PageList.parse(JSONObject(inventory))
        cache.keep(list, origin, { path, _ ->
            when (path) {
                "/" -> document()
                "/assets/page.js" -> answer(200, "chunk")
                else -> answer(200, "hash")
            }
        }) { true }
        val same = cache.keep(list, origin, { _, _ -> throw AssertionError("Re-fetched an already kept page") }) { false }
        assertEquals(inventoryPage, same.page)
    }

    @Test fun aChangedBuildOrTruncatedTransferCannotPublish() {
        val cache = PageCache(files.root, inline)
        val list = PageList.parse(JSONObject("""{"build":"compatible","page":"$first","files":["/"]}"""))
        assertThrows(IOException::class.java) { cache.keep(list, origin, { _, _ -> document() }) { false } }
        assertThrows(IOException::class.java) { cache.keep(list, origin, { _, _ -> document(length = 100) }) { true } }
        assertNull(cache.newest())
    }

    @Test fun differentPagesWithTheSameWireBuildAreKeptSeparately() {
        val cache = PageCache(files.root, inline)
        val older = PageList.parse(JSONObject("""{"build":"compatible","page":"$first","files":["/"]}"""))
        val newer = PageList.parse(JSONObject("""{"build":"compatible","page":"$second","files":["/"]}"""))
        val firstShown = cache.keep(older, origin, { _, _ -> document() }) { true }
        val secondShown = cache.keep(newer, origin, { _, _ -> document(body = "update!") }) { true }
        cache.markShown(secondShown)
        cache.markShown(firstShown)
        assertEquals(second, cache.held(second)!!.page)
        assertEquals(first, cache.newest()!!.page)
        assertEquals("compatible", cache.newest()!!.build)
        assertNull(cache.held("compatible"))
    }

    @Test fun anInventoryCannotFetchOutsideThePageOrOmitItsDocument() {
        for (path in listOf("//elsewhere.test/a", "/../files/a", "/%2E%2E/files/a", "/files/a",
            "/quarks/a", "/attachments/a", "/assets/x?other=1", "/assets/x#anchor", "/")) {
            assertThrows(JSONException::class.java) {
                PageList.parse(JSONObject("""{"build":"compatible","page":"first","files":["/","$path"]}"""))
            }
        }
        assertThrows(JSONException::class.java) {
            PageList.parse(JSONObject("""{"build":"compatible","page":"first","files":["/index.html"]}"""))
        }
    }

    @Test fun anInventoryRejectsAListOfSizesThatDoesNotMatchTheFiles() =
        assertInvalidFileMetadata(sizes = listOf(102, 5))

    @Test fun anInventoryRejectsAListOfHashesThatDoesNotMatchTheFiles() =
        assertInvalidFileMetadata(hashes = List(2) { nextHashes[0] })

    @Test fun anInventoryRejectsAMalformedHash() =
        assertInvalidFileMetadata(hashes = listOf("!" + nextHashes[0].drop(1)))

    @Test fun anInventoryRejectsANegativeSize() =
        assertInvalidFileMetadata(sizes = listOf(-1))

    private fun assertInvalidFileMetadata(sizes: List<Int> = listOf(102), hashes: List<String> = listOf(nextHashes[0])) {
        val json = JSONObject().put("build", "compatible").put("page", first)
            .put("files", JSONArray(listOf("/")))
            .put("sizes", JSONArray(sizes)).put("hashes", JSONArray(hashes))
        assertThrows(JSONException::class.java) { PageList.parse(json) }
    }

    private val serverFingerprint = "bCePP3z8fadUojoZtadc_B8yUsFEYFYP8chxBNg_nnE"

    private val serverListing by lazy {
        PageList.parse(JSONObject("""
            {"build":"compatible","page":"$serverFingerprint",
             "files":["/","/assets/Studio%20sample.bin","/vendor/effect/Hash"]}
        """.trimIndent()))
    }

    @Test fun theThreeFilesPublishWithTheFingerprintFromTheServerListing() {
        val cache = PageCache(files.root, inline)
        val kept = cache.keep(serverListing, origin, { path, _ -> fixture(path) }) { true }
        assertEquals(serverListing.page, kept.page)
        assertArrayEquals(byteArrayOf(0, 127, -128, -1, 10),
            kept.file("/assets/Studio%20sample.bin")!!.file.readBytes())
    }

    @Test fun aSingleChangedByteWithTheSameLengthDiscardsTheFetch() {
        val cache = PageCache(files.root, inline)
        assertThrows(IOException::class.java) {
            cache.keep(serverListing, origin, { path, _ -> fixture(path, changed = true) }) { true }
        }
        assertNull(cache.held(serverListing.page))
        assertTrue(files.root.listFiles()!!.isEmpty())
    }

    @Test fun aSecondPageFetchesOnlyTheNewBytes() {
        val cache = PageCache(files.root, inline)
        val older = cache.keep(serverListing, origin, { path, _ -> fixture(path) }) { true }
        val requested = mutableListOf<Pair<String, String>>()
        val kept = cache.keep(nextListing(), origin, { path, method ->
            requested += method to path
            newerFile(path, method)
        }) { true }
        assertEquals(listOf("GET" to "/", "HEAD" to renamed), requested)
        assertEquals("text/javascript", kept.file(renamed)!!.headers["content-type"])
        cache.prune(emptyList(), kept.page)
        assertFalse(older.file(sample)!!.file.exists())
        assertArrayEquals(fixture(sample).body.readBytes(), kept.file(sample)!!.file.readBytes())
        assertArrayEquals(fixture(vendor).body.readBytes(), kept.file(renamed)!!.file.readBytes())
    }

    @Test fun aSecondPageGetsNewPolicyForAnUnchangedDocument() {
        val cache = PageCache(files.root, inline)
        cache.keep(hashedServerListing(), origin, { path, _ -> fixture(path) }) { true }
        val next = renamedListing("UQqeTmoVoVpvBoezYFlvKknMGyfRObVMEIv-kEFRbaY", 91, serverHashes)
        val policy = "default-src 'self'"
        val documentRequests = mutableListOf<String>()
        cache.keep(next, origin, { path, method ->
            if (path == "/") {
                documentRequests += method
                fixture(path, policy = policy)
            } else newerFile(path, method)
        }) { true }
        assertEquals(listOf("GET"), documentRequests)
        assertEquals(policy, PageCache(files.root, inline).held(next.page)!!.file("/")!!.headers["content-security-policy"])
    }

    @Test fun insetsHeaderPersistsOnItsDocumentAndDoesNotSurviveIntoAPageWithoutIt() {
        val cache = PageCache(files.root, inline)
        val optedIn = hashedServerListing()
        val insets = mapOf("Matter-Insets" to listOf("css"))
        cache.keep(optedIn, origin, { path, _ ->
            fixture(path, extraHeaders = if (path == "/" || path == sample) insets else emptyMap())
        }) { true }
        val reopenedOptedIn = PageCache(files.root, inline).held(optedIn.page)!!
        assertTrue(pageAcceptsCssInsets(reopenedOptedIn))

        val withoutHeader = renamedListing("UQqeTmoVoVpvBoezYFlvKknMGyfRObVMEIv-kEFRbaY", 91, serverHashes)
        cache.keep(withoutHeader, origin, { path, method ->
            if (path == "/") fixture(path) else newerFile(path, method)
        }) { true }
        val reopenedWithout = PageCache(files.root, inline).held(withoutHeader.page)!!
        assertEquals("css", reopenedWithout.file(sample)!!.headers["matter-insets"])
        assertNull(reopenedWithout.file("/")!!.headers["matter-insets"])
        assertFalse(pageAcceptsCssInsets(reopenedWithout))
    }

    @Test fun anInterruptedStageCannotSupplyKeptFiles() {
        val cache = PageCache(files.root, inline)
        val older = cache.keep(hashedServerListing(), origin, { path, _ -> fixture(path) }) { true }
        val folder = older.file(sample)!!.file.parentFile!!
        Files.move(folder.toPath(), files.root.resolve("incoming-interrupted").toPath())
        val requested = mutableListOf<Pair<String, String>>()
        cache.keep(nextListing(), origin, { path, method ->
            requested += method to path
            newerFile(path, method)
        }) { true }
        assertEquals(listOf("GET" to "/", "GET" to sample, "GET" to renamed), requested)
    }

    @Test fun aDamagedCandidateIsFetchedAgain() {
        val cache = PageCache(files.root, inline)
        val older = cache.keep(hashedServerListing(), origin, { path, _ -> fixture(path) }) { true }
        older.file(sample)!!.file.writeBytes(byteArrayOf(0, 127, -127, -1, 10))
        val fetched = mutableListOf<String>()
        val kept = cache.keep(nextListing(), origin, { path, method ->
            if (method == "GET") fetched += path
            newerFile(path, method)
        }) { true }
        assertEquals(listOf("/", sample), fetched)
        assertArrayEquals(fixture(sample).body.readBytes(), kept.file(sample)!!.file.readBytes())
    }

    @Test fun aFileWithTheWrongHashRefusesTheWholePageEvenWhenItsFingerprintMatches() {
        val cache = PageCache(files.root, inline)
        val older = cache.keep(serverListing, origin, { path, _ -> fixture(path) }) { true }
        cache.markShown(older)
        val bad = nextListing(hashes = listOf(nextHashes[1], nextHashes[1], nextHashes[2]))
        assertThrows(IOException::class.java) {
            cache.keep(bad, origin, ::newerFile) { true }
        }
        assertNull(cache.held(bad.page))
        assertEquals(older.page, cache.newest()!!.page)
    }

    @Test fun anInventoryWithoutHashesFetchesEveryFile() {
        val cache = PageCache(files.root, inline)
        cache.keep(hashedServerListing(), origin, { path, _ -> fixture(path) }) { true }
        val fetched = mutableListOf<String>()
        cache.keep(nextListing(hashes = null), origin, { path, method ->
            if (method == "GET") fetched += path
            newerFile(path, method)
        }) { true }
        assertEquals(listOf("/", sample, renamed), fetched)
    }

    @Test fun progressStartsWithReusedBytesBeforeFetchingAnything() {
        val cache = PageCache(files.root, inline)
        cache.keep(serverListing, origin, { path, _ -> fixture(path) }) { true }
        val beforeTransfer = files.root.listFiles()!!.toList()
        val progress = mutableListOf<Int?>()
        var first: Int? = null
        cache.keep(nextListing(), origin, { path, method ->
            if (path == "/") first = progress.lastOrNull()
            newerFile(path, method)
        }, {
            if (it == null) assertEquals(beforeTransfer, files.root.listFiles()!!.toList())
            progress += it
        }) { true }
        assertEquals(23, first)
        assertEquals(listOf(null, 23, 100), progress)
    }

    @Test fun bundleDownloadsWholePageInOneRequestAndVerifiesInline() {
        val cache = PageCache(files.root, inline)
        val list = hashedServerListing()
        val bundled = mutableListOf<List<String>>()
        val progress = mutableListOf<Int?>()
        val kept = cache.keep(
            list,
            origin,
            fetch = { _, _ -> throw AssertionError("Should not fall back to per-file fetch") },
            progress = { progress += it },
            bundle = { page, paths ->
                assertEquals(list.page, page)
                bundled += paths
                framedBundle(paths) { fixture(it) }
            },
        ) { true }
        assertEquals(listOf(list.paths), bundled)
        assertEquals(list.page, kept.page)
        assertArrayEquals(byteArrayOf(0, 127, -128, -1, 10), kept.file(sample)!!.file.readBytes())
        assertEquals(null, progress.first())
        assertEquals(100, progress.last())
    }

    @Test fun bundleRequestsOnlyMissingFilesOnAnUpdate() {
        val cache = PageCache(files.root, inline)
        cache.keep(hashedServerListing(), origin, { path, _ -> fixture(path) }) { true }
        val bundled = mutableListOf<List<String>>()
        val fetched = mutableListOf<String>()
        val kept = cache.keep(
            nextListing(),
            origin,
            fetch = { path, method ->
                fetched += "$method $path"
                newerFile(path, method)
            },
            bundle = { _, paths ->
                bundled += paths
                framedBundle(paths) { newerFile(it, "GET") }
            },
        ) { true }
        assertEquals(listOf(listOf("/")), bundled)
        assertEquals(listOf("HEAD $renamed"), fetched)
        assertEquals("text/javascript", kept.file(renamed)!!.headers["content-type"])
        assertArrayEquals(byteArrayOf(0, 127, -128, -1, 10), kept.file(sample)!!.file.readBytes())
    }

    @Test fun bundleFallsBackToPerFileFetchWhenOlderDesktopReturns404() {
        val protocol = ComputerProtocol { request ->
            if (request.headers["Cookie"] == null) answer(404)
            else when (request.url.rawPath) {
                "/computer/page/bundle" -> answer(404)
                else -> fixture(request.url.rawPath)
            }
        }
        val cache = PageCache(files.root, inline)
        val kept = cache.keep(
            hashedServerListing(),
            origin,
            fetch = { path, method -> protocol.pageFile(paired, path, method) },
            bundle = { page, paths -> protocol.pageBundle(paired, page, paths) },
        ) { true }
        assertEquals(serverFingerprint, kept.page)
    }

    @Test fun bundleRejectsCorruptOrTruncatedStreamsWithoutPublishing() {
        val cache = PageCache(files.root, inline)
        val list = hashedServerListing()
        assertThrows(IOException::class.java) {
            cache.keep(list, origin, { _, _ -> throw AssertionError() },
                bundle = { _, paths -> framedBundle(paths) { fixture(it, changed = true) } }) { true }
        }
        assertThrows(IOException::class.java) {
            cache.keep(list, origin, { _, _ -> throw AssertionError() },
                bundle = { _, paths ->
                    val full = framedBundle(paths) { fixture(it) }.use { it.body.readBytes() }
                    Answer(200, emptyMap(), ByteArrayInputStream(full.copyOf(full.size - 2)))
                }) { true }
        }
        assertThrows(IOException::class.java) {
            cache.keep(list, origin, { _, _ -> throw AssertionError() },
                bundle = { _, paths ->
                    val full = framedBundle(paths) { fixture(it) }.use { it.body.readBytes() }
                    Answer(200, emptyMap(), ByteArrayInputStream(full + byteArrayOf(0)))
                }) { true }
        }
        assertNull(cache.newest())
    }

    private fun framedBundle(paths: List<String>, source: (String) -> Answer): Answer {
        val out = ByteArrayOutputStream()
        for (path in paths) {
            source(path).use { answer ->
                val bytes = answer.body.readBytes()
                val headers = JSONObject()
                answer.headers.forEach { (name, values) -> headers.put(name.lowercase(), values.joinToString(", ")) }
                val meta = JSONObject()
                    .put("path", path)
                    .put("length", bytes.size)
                    .put("headers", headers)
                    .toString()
                    .toByteArray(Charsets.UTF_8)
                out.write(ByteBuffer.allocate(4).putInt(meta.size).array())
                out.write(meta)
                out.write(bytes)
            }
        }
        return Answer(200, mapOf("Content-Type" to listOf("application/octet-stream")),
            ByteArrayInputStream(out.toByteArray()))
    }

    private val sample = "/assets/Studio%20sample.bin"
    private val vendor = "/vendor/effect/Hash"
    private val renamed = "/vendor/effect/Renamed"
    private val nextHashes = listOf(
        "q0FOhlBUIDJZFVBDP42Qv-mUTciMP7_sF2Tnq_2iVeU",
        "WKcdyg-e18fIxdpQcG0KiCIkUmRhTmnt-8_c1QAT-B0",
        "lfO0IYmUcRQEJNwmqRoaSQmJNo98cNivI3myr2bEGC0",
    )
    private val serverHashes = listOf("RgdR8BIzM9SQswP7wova61IA22Rn7REGJ1IvhPUJPDU", nextHashes[1], nextHashes[2])

    private fun hashedServerListing() = PageList.parse(JSONObject()
        .put("build", "compatible").put("page", serverFingerprint).put("files", JSONArray(listOf("/", sample, vendor)))
        .put("sizes", JSONArray(listOf(91, 5, 27)))
        .put("hashes", JSONArray(serverHashes)))

    private fun nextListing(hashes: List<String>? = nextHashes): PageList =
        renamedListing("R9lp4rlW2mOV4_dz_wimGDw1i0MRNrOqmLvgxKM3BLc", 102, hashes)

    private fun renamedListing(page: String, documentSize: Int, hashes: List<String>?): PageList = PageList.parse(
        JSONObject().put("build", "next").put("page", page)
            .put("files", JSONArray(listOf("/", sample, renamed)))
            .apply {
                if (hashes != null) {
                    put("sizes", JSONArray(listOf(documentSize, 5, 27)))
                    put("hashes", JSONArray(hashes))
                }
            },
    )

    private fun newerFile(path: String, method: String): Answer = when {
        method == "HEAD" -> {
            assertEquals(renamed, path)
            answer(200, "", mapOf("Content-Type" to listOf("text/javascript"), "Content-Length" to listOf("27")))
        }
        path == "/" -> fixture(path).use { document(it.body.readBytes().decodeToString() + "<!-- v2 -->") }
        path == renamed -> fixture(vendor)
        else -> fixture(path)
    }

    private fun fixture(
        path: String,
        changed: Boolean = false,
        policy: String = "default-src 'none'",
        extraHeaders: Map<String, List<String>> = emptyMap(),
    ): Answer {
        val name = when (path) {
            "/" -> "index.html"
            "/assets/Studio%20sample.bin" -> "assets/Studio sample.bin"
            "/vendor/effect/Hash" -> "vendor/effect/Hash.js"
            else -> error("Unknown fixture path")
        }
        val body = checkNotNull(javaClass.getResourceAsStream("/fingerprinted-page/$name")).use { it.readBytes() }
        if (changed && name == "assets/Studio sample.bin") body[2] = -127
        return Answer(200, mapOf("Content-Length" to listOf(body.size.toString()),
            "Content-Security-Policy" to listOf(policy)) + extraHeaders, ByteArrayInputStream(body))
    }

    private fun document(body: String = "document", length: Int = body.length) = answer(200, body, mapOf(
        "Content-Type" to listOf("text/html; charset=utf-8"),
        "Content-Security-Policy" to listOf("frame-src https://100.64.2.3/files/ https://100.64.2.3/mcp-apps/"),
        "Content-Length" to listOf(length.toString()),
    ))
}
