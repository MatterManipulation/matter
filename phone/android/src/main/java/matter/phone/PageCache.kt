package matter.phone

import org.json.JSONArray
import org.json.JSONException
import org.json.JSONObject
import java.io.BufferedInputStream
import java.io.EOFException
import java.io.File
import java.io.IOException
import java.io.InputStream
import java.net.URI
import java.net.URISyntaxException
import java.nio.file.Files
import java.nio.file.StandardCopyOption.ATOMIC_MOVE
import java.security.DigestInputStream
import java.security.MessageDigest
import java.util.Base64
import java.util.concurrent.CompletableFuture
import java.util.concurrent.CompletionException
import java.util.concurrent.Executor

internal const val PAGE_DOWNLOADS = 8
private const val BUNDLE_HEADER_MAX = 64 * 1024

private const val INDEX = "page.json"
private val SHA256 = Regex("[A-Za-z0-9_-]{43}")

internal data class PageFileKey(val length: Long, val hash: String)

private fun checkPagePath(raw: String) {
    val path = try {
        URI(raw)
    } catch (_: URISyntaxException) {
        throw JSONException("Invalid page path")
    }
    val decoded = path.path ?: throw JSONException("Missing page path")
    if (!decoded.startsWith('/') || raw.startsWith("//") || path.isAbsolute ||
        path.rawQuery != null || path.rawFragment != null ||
        decoded.any { it == '\\' || it.isISOControl() } ||
        decoded.split('/').any { it == "." || it == ".." } ||
        decoded.substringAfter('/').substringBefore('/') in
        setOf("attachments", "quarks", "computers", "files", "mcp-apps")) {
        throw JSONException("Invalid page path")
    }
}

internal class PageList private constructor(
    val build: String,
    val page: String,
    val paths: List<String>,
    val keys: List<PageFileKey>?,
) {
    companion object {
        fun parse(json: JSONObject): PageList {
            val build = json.string("build")
            val page = json.string("page")
            if (build.isBlank() || page.isBlank()) throw JSONException("Missing page identity")
            val files = json.getJSONArray("files")
            val paths = List(files.length()) { i ->
                val raw = files.get(i) as? String ?: throw JSONException("Invalid page entry")
                checkPagePath(raw)
                raw
            }
            if ("/" !in paths || paths.toSet().size != paths.size) {
                throw JSONException("Missing document or duplicate page path")
            }
            if (!json.has("hashes")) return PageList(build, page, paths, null)
            val hashes = json.getJSONArray("hashes")
            val sizes = json.getJSONArray("sizes")
            if (hashes.length() != paths.size || sizes.length() != paths.size) {
                throw JSONException("Incomplete page file hashes or sizes")
            }
            var total = 0L
            val keys = List(paths.size) { i ->
                val hash = hashes.get(i) as? String ?: throw JSONException("Invalid page file hash")
                val length = when (val size = sizes.get(i)) {
                    is Int -> size.toLong()
                    is Long -> size
                    else -> throw JSONException("Invalid page file size")
                }
                if (!SHA256.matches(hash) || length < 0 || length > Long.MAX_VALUE - total) {
                    throw JSONException("Invalid page file hash or size")
                }
                total += length
                PageFileKey(length, hash)
            }
            return PageList(build, page, paths, keys)
        }
    }
}

internal data class KeptFile(val file: File, val headers: Map<String, String>)

internal class KeptPage(val build: String, val page: String, private val files: Map<String, KeptFile>) {
    fun file(path: String): KeptFile? = files[path]
}

internal class PageCache(private val root: File, private val downloads: Executor) {
    fun held(page: String): KeptPage? {
        val folder = destination(page)
        if (!folder.exists()) return null
        return try {
            open(folder)
        } catch (_: IOException) {
            folder.deleteRecursively()
            null
        } catch (_: JSONException) {
            folder.deleteRecursively()
            null
        }
    }

    fun newest(): KeptPage? {
        if (!root.exists()) return null
        val entries = root.listFiles() ?: throw IOException("Can't read page cache")
        for (folder in entries.filter { it.name.startsWith("page-") }.sortedByDescending(File::lastModified)) {
            try {
                return open(folder)
            } catch (_: IOException) {
                folder.deleteRecursively()
            } catch (_: JSONException) {
                folder.deleteRecursively()
            }
        }
        return null
    }

    fun markShown(page: KeptPage) {
        val folder = destination(page.page)
        val newest = directories().maxOfOrNull(File::lastModified) ?: 0L
        if (!folder.setLastModified(maxOf(System.currentTimeMillis(), newest + 1))) {
            throw IOException("Couldn't date the shown page")
        }
    }

    fun prune(remembered: Collection<String>, shown: String?) {
        val kept = (remembered + listOfNotNull(shown)).mapTo(HashSet(), ::destination)
        for (entry in directories()) {
            if (entry !in kept && (entry.name.startsWith("page-") || entry.name.startsWith("incoming-"))) {
                if (!entry.deleteRecursively()) throw IOException("Couldn't remove a kept page")
            }
        }
    }

    private fun directories(): List<File> =
        if (!root.exists()) emptyList() else root.listFiles()?.toList() ?: throw IOException("Can't read page cache")

    private data class Entry(val path: String, val length: Long, val headers: Map<String, String>, val hash: String?) {
        fun json(): JSONObject = JSONObject()
            .put("path", path).put("length", length).put("headers", JSONObject(headers)).put("hash", hash)

        companion object {
            fun read(entry: JSONObject): Entry {
                val headers = entry.getJSONObject("headers")
                return Entry(entry.string("path"), entry.getLong("length"),
                    headers.keys().asSequence().associateWith { headers.string(it) }, entry.opt("hash") as? String)
            }
        }
    }

    private data class Candidate(val file: File, val entry: Entry)

    fun keep(
        list: PageList,
        origin: Origin,
        fetch: (String, String) -> Answer,
        progress: (Int?) -> Unit = {},
        bundle: ((String, List<String>) -> Answer?)? = null,
        stillCurrent: () -> Boolean,
    ): KeptPage {
        held(list.page)?.let { return it }
        // Show the transfer before finding and verifying reusable files.
        progress(null)
        Files.createDirectories(root.toPath())
        val stage = Files.createTempDirectory(root.toPath(), "incoming-").toFile()
        val complete = destination(list.page)
        try {
            val keys = list.keys
            val candidates = keys?.let { reuseCandidates(it.toSet()) }.orEmpty()
            val reused = list.paths.mapIndexed { number, path ->
                if (path == "/") return@mapIndexed null
                keys?.get(number)?.let { key ->
                    reuse(candidates[key].orEmpty(), File(stage, number.toString()), path, key)
                }
            }
            val total = keys?.sumOf { it.length } ?: list.paths.size.toLong()
            var done = reused.filterNotNull().sumOf { it.length }
            var lastPercent = -1
            fun reportProgress() {
                val percent = if (total == 0L) 100 else (100.0 * done / total).toInt()
                if (percent != lastPercent) {
                    lastPercent = percent
                    progress(percent)
                }
            }
            reportProgress()

            val resolved = arrayOfNulls<Entry>(list.paths.size)
            for (i in list.paths.indices) {
                val entry = reused[i]
                if (entry != null && entry.path == list.paths[i]) resolved[i] = entry
            }
            val missing = list.paths.indices.filter { reused[it] == null }
            var inlineFingerprint: String? = null
            if (bundle != null && missing.isNotEmpty()) {
                val answer = bundle(list.page, missing.map { list.paths[it] })
                if (answer != null) {
                    inlineFingerprint = unpackBundle(
                        answer, stage, list, missing, origin, keys, resolved,
                    ) { added ->
                        done += added
                        reportProgress()
                    }
                }
            }

            val remaining = list.paths.indices.filter { resolved[it] == null }
            for (batch in remaining.chunked(PAGE_DOWNLOADS)) {
                val writing = batch.map { number ->
                    val path = list.paths[number]
                    val entry = reused[number]
                    try {
                        CompletableFuture.supplyAsync({
                            fetchEntry(File(stage, number.toString()), path, origin, fetch, keys?.get(number), entry)
                        }, downloads)
                    } catch (failure: java.util.concurrent.RejectedExecutionException) {
                        CompletableFuture<Entry>().apply { completeExceptionally(failure) }
                    }
                }
                // Wait for all writers before deleting a failed stage.
                try {
                    CompletableFuture.allOf(*writing.toTypedArray()).join()
                } catch (failure: CompletionException) {
                    val cause = failure.cause
                    if (cause is PhoneFailure) throw cause
                    throw IOException("Couldn't keep the page", cause)
                }
                val before = done
                writing.forEachIndexed { offset, future ->
                    val number = batch[offset]
                    val entry = future.join()
                    resolved[number] = entry
                    if (reused[number] == null) done += if (keys == null) 1 else entry.length
                }
                if (done != before) reportProgress()
            }

            val entries = JSONArray()
            for (i in list.paths.indices) {
                val entry = resolved[i] ?: throw IOException("Incomplete page transfer")
                entries.put(entry.json())
            }
            val fingerprint = inlineFingerprint ?: stagedFingerprint(stage, list.paths)
            if (fingerprint != list.page) {
                throw IOException("Page transfer did not match the inventory")
            }
            if (!stillCurrent()) throw IOException("Page changed during download")
            File(stage, INDEX).writeText(JSONObject().put("build", list.build)
                .put("page", list.page).put("files", entries).toString())
            synchronized(this) {
                held(list.page)?.let { return it }
                if (complete.exists()) complete.deleteRecursively()
                // Only published directories can be opened, even after the process dies mid-fetch.
                Files.move(stage.toPath(), complete.toPath(), ATOMIC_MOVE)
                return open(complete)
            }
        } finally {
            stage.deleteRecursively()
        }
    }

    /** Unpacks a framed page-bundle response into `stage`, hashing each file in one pass.
     * When every file in `list.paths` arrived in order (cold cache), returns the verified
     * whole-page fingerprint computed inline so no second disk read is needed. */
    private fun unpackBundle(
        answer: Answer,
        stage: File,
        list: PageList,
        missing: List<Int>,
        origin: Origin,
        keys: List<PageFileKey>?,
        resolved: Array<Entry?>,
        onEntry: (Long) -> Unit,
    ): String? = answer.use {
        val input = BufferedInputStream(it.body, 64 * 1024)
        val buffer = ByteArray(16 * 1024)
        val fullOrder = missing.size == list.paths.size
        val pageDigest = if (fullOrder) MessageDigest.getInstance("SHA-256") else null
        for (number in missing) {
            val expectedPath = list.paths[number]
            val headerLen = readUInt32BE(input)
            if (headerLen <= 0 || headerLen > BUNDLE_HEADER_MAX) {
                throw IOException("Invalid page bundle header length")
            }
            val meta = JSONObject(String(readExact(input, headerLen), Charsets.UTF_8))
            val path = meta.string("path")
            if (path != expectedPath) throw IOException("Unexpected page bundle entry")
            val length = meta.getLong("length")
            if (length < 0) throw IOException("Invalid page bundle entry length")
            val key = keys?.get(number)
            if (key != null && length != key.length) {
                throw IOException("Page file did not match the inventory")
            }
            val rawHeaders = meta.getJSONObject("headers")
            val headerMap = buildMap<String, List<String>> {
                val names = rawHeaders.keys()
                while (names.hasNext()) {
                    val name = names.next()
                    put(name, listOf(rawHeaders.string(name)))
                }
            }
            val headers = asThisPage(headerMap, origin)
            if (path == "/" && headers["content-security-policy"].isNullOrBlank()) {
                throw IOException("Missing document policy")
            }
            pageDigest?.update("$path\u0000$length\u0000".toByteArray(Charsets.UTF_8))
            val fileDigest = if (key != null) MessageDigest.getInstance("SHA-256") else null
            val target = File(stage, number.toString())
            target.outputStream().use { out ->
                var left = length
                while (left > 0) {
                    val want = minOf(left, buffer.size.toLong()).toInt()
                    val n = input.read(buffer, 0, want)
                    if (n == -1) throw EOFException("Truncated page bundle entry")
                    out.write(buffer, 0, n)
                    fileDigest?.update(buffer, 0, n)
                    pageDigest?.update(buffer, 0, n)
                    left -= n
                }
            }
            if (key != null && fileDigest!!.base64url() != key.hash) {
                throw IOException("Page file did not match the inventory")
            }
            resolved[number] = Entry(path, length, headers, key?.hash)
            onEntry(if (keys == null) 1 else length)
        }
        if (input.read() != -1) throw IOException("Unexpected trailing bytes in page bundle")
        pageDigest?.base64url()
    }

    private fun reuseCandidates(wanted: Set<PageFileKey>): Map<PageFileKey, List<Candidate>> {
        val lengths = wanted.mapTo(HashSet()) { it.length }
        val candidates = mutableMapOf<PageFileKey, MutableList<Candidate>>()
        for (folder in directories().filter { it.name.startsWith("page-") }) {
            val index = try {
                JSONObject(File(folder, INDEX).readText())
            } catch (_: IOException) {
                continue
            } catch (_: JSONException) {
                continue
            }
            val entries = index.optJSONArray("files") ?: continue
            for (number in 0 until entries.length()) {
                val entry = try {
                    Entry.read(entries.getJSONObject(number))
                } catch (_: JSONException) {
                    continue
                }
                if (entry.length !in lengths) continue
                val file = File(folder, number.toString())
                val hash = entry.hash ?: try {
                    if (!file.isFile || file.length() != entry.length) continue
                    fileHash(file)
                } catch (_: IOException) {
                    continue
                }
                val key = PageFileKey(entry.length, hash)
                if (key in wanted) candidates.getOrPut(key, ::mutableListOf).add(Candidate(file, entry))
            }
        }
        return candidates
    }

    private fun reuse(candidates: List<Candidate>, file: File, path: String, key: PageFileKey): Entry? {
        for ((source, entry) in candidates.sortedBy { it.entry.path != path }) {
            val copied = try {
                if (!source.isFile || source.length() != key.length) continue
                try {
                    Files.createLink(file.toPath(), source.toPath())
                } catch (_: UnsupportedOperationException) {
                    Files.copy(source.toPath(), file.toPath())
                } catch (_: IOException) {
                    Files.copy(source.toPath(), file.toPath())
                }
                file.length() == key.length && fileHash(file) == key.hash
            } catch (_: IOException) {
                false
            }
            if (copied) return entry.copy(hash = key.hash)
            Files.deleteIfExists(file.toPath())
        }
        return null
    }

    private fun fetchEntry(
        file: File, path: String, origin: Origin, fetch: (String, String) -> Answer,
        key: PageFileKey?, reused: Entry?,
    ): Entry = fetch(path, if (reused == null) "GET" else "HEAD").use { answer ->
        if (answer.status != 200) throw IOException("Page file returned ${answer.status}")
        val headers = asThisPage(answer.headers, origin)
        if (path == "/" && headers["content-security-policy"].isNullOrBlank()) {
            throw IOException("Missing document policy")
        }
        // A renamed file keeps its bytes. Its new path gives it its own response headers.
        val digest = if (reused == null && key != null) MessageDigest.getInstance("SHA-256") else null
        val length = reused?.length ?: file.outputStream().use { out ->
            val stream = if (digest != null) DigestInputStream(answer.body, digest) else answer.body
            stream.copyTo(out)
        }
        val stated = headers["content-length"]
        if (stated != null && stated.toLongOrNull() != length) {
            throw IOException("Incomplete page file")
        }
        if (key != null && (length != key.length || (digest != null && digest.base64url() != key.hash))) {
            throw IOException("Page file did not match the inventory")
        }
        Entry(path, length, headers, key?.hash)
    }

    private fun destination(page: String): File {
        val hash = MessageDigest.getInstance("SHA-256").digest(page.toByteArray())
            .joinToString("") { "%02x".format(it) }
        return File(root, "page-$hash")
    }

    private fun open(folder: File): KeptPage {
        val index = JSONObject(File(folder, INDEX).readText())
        val build = index.string("build")
        val page = index.string("page")
        if (folder != destination(page)) throw IOException("Wrong page fingerprint")
        val entries = index.getJSONArray("files")
        val files = buildMap {
            for (i in 0 until entries.length()) {
                val entry = Entry.read(entries.getJSONObject(i))
                val file = File(folder, i.toString())
                if (!file.isFile || file.length() != entry.length) {
                    throw IOException("Incomplete kept page")
                }
                put(entry.path, KeptFile(file, entry.headers))
            }
        }
        if (files["/"]?.headers?.get("content-security-policy").isNullOrBlank()) {
            throw IOException("Missing kept document policy")
        }
        return KeptPage(build, page, files)
    }
}

private fun MessageDigest.base64url(): String = Base64.getUrlEncoder().withoutPadding().encodeToString(digest())

private fun MessageDigest.addFile(file: File, buffer: ByteArray) {
    DigestInputStream(file.inputStream(), this).use { input ->
        while (input.read(buffer) != -1) { /* Digest the file's bytes. */ }
    }
}

private fun fileHash(file: File): String = MessageDigest.getInstance("SHA-256").apply {
    addFile(file, ByteArray(8 * 1024))
}.base64url()

private fun readExact(input: InputStream, count: Int): ByteArray {
    val bytes = ByteArray(count)
    var offset = 0
    while (offset < count) {
        val n = input.read(bytes, offset, count - offset)
        if (n == -1) throw EOFException("Truncated page bundle")
        offset += n
    }
    return bytes
}

private fun readUInt32BE(input: InputStream): Int {
    val b = readExact(input, 4)
    val value = ((b[0].toInt() and 0xff) shl 24) or
        ((b[1].toInt() and 0xff) shl 16) or
        ((b[2].toInt() and 0xff) shl 8) or
        (b[3].toInt() and 0xff)
    return value
}

/** The same byte sequence as the server's page listing, in the listed order. */
private fun stagedFingerprint(stage: File, paths: List<String>): String {
    val digest = MessageDigest.getInstance("SHA-256")
    val buffer = ByteArray(8 * 1024)
    paths.forEachIndexed { number, path ->
        val file = File(stage, number.toString())
        val length = Files.size(file.toPath())
        digest.update("$path\u0000$length\u0000".toByteArray(Charsets.UTF_8))
        digest.addFile(file, buffer)
    }
    return digest.base64url()
}
