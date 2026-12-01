package matter.phone

import org.json.JSONException
import org.json.JSONObject
import java.io.ByteArrayInputStream
import java.io.Closeable
import java.io.DataInputStream
import java.io.DataOutputStream
import java.io.File
import java.io.FileOutputStream
import java.io.IOException
import java.io.InputStream
import java.nio.channels.Channels
import java.nio.channels.FileChannel
import java.nio.file.Files
import java.nio.file.LinkOption.NOFOLLOW_LINKS
import java.nio.file.NoSuchFileException
import java.nio.file.StandardCopyOption.ATOMIC_MOVE
import java.nio.file.StandardCopyOption.REPLACE_EXISTING
import java.security.MessageDigest
import java.util.Base64

private const val FORMAT = "forwarded-answers-1"
private const val ENTRY = ".answer"
private const val INCOMING = "incoming-"
private const val MIB = 1024L * 1024

internal class ForwardedAnswer(
    val status: Int, val headers: Map<String, String>, val body: InputStream, val length: Long? = null,
) : Closeable {
    override fun close() = body.close()
}

internal class KeptResponseFailure(cause: IOException) : IOException(cause)

internal class KeptResponses(
    private val cacheDir: File,
    private val capacity: Long = 64 * MIB,
    private val answerLimit: Long = 16 * MIB,
    private val logFailure: (Failure) -> Unit = {},
    private val openCopy: (File) -> FileOutputStream = { it.outputStream() },
    private val erase: (File) -> Unit = ::erase,
) {
    internal class Access(val computer: String)
    internal enum class Failure { READ, WRITE, LIST, EVICT, DROP }

    private val root = File(cacheDir, FORMAT)
    private val access = mutableMapOf<String, Access>()
    private val failedDrops = mutableSetOf<String>()
    private val logged = mutableSetOf<Failure>()
    private var opened = false
    private var lastUse = 0L

    @Synchronized fun access(computer: String): Access {
        if (computer in failedDrops) return Access(computer)
        return access.getOrPut(computer) { Access(computer) }
    }

    @Synchronized fun drop(computer: String) {
        access.remove(computer)
        failedDrops.add(computer)
        dropFiles(File(root, computer))
        failedDrops.remove(computer)
    }

    @Synchronized fun clear() {
        access.clear()
        dropFiles(root)
        failedDrops.clear()
    }

    private fun dropFiles(file: File) {
        try {
            cacheIo(Failure.DROP) { erase(file) }
        } catch (failure: IOException) {
            throw KeptResponseFailure(failure)
        }
    }

    fun ask(
        access: Access, address: ServedAddress, method: String, request: Map<String, String>,
        fetch: () -> ForwardedAnswer,
    ): ForwardedAnswer {
        if (method != "GET" && method != "HEAD") return fetch()
        val file = destination(access, address)
        try {
            read(access, file, method, request)?.let { return it }
        } catch (_: IOException) {
            return fetch()
        }
        val answer = fetch()
        try {
            val keep = keepResponse(method, request, answer.status, answer.headers) ?: return answer
            if (keep.length != null && keep.length > answerLimit) return answer
            val copy = bestEffort(Failure.WRITE) { stage(access, file, answer.headers) } ?: return answer
            return ForwardedAnswer(answer.status, answer.headers, Copying(answer.body, copy, keep.length), answer.length)
        } catch (failure: Exception) {
            closeAfterFailure(answer, failure)
            throw failure
        }
    }

    @Synchronized private fun read(
        owner: Access, file: File, method: String, request: Map<String, String>,
    ): ForwardedAnswer? {
        if (access[owner.computer] !== owner) return null
        open()
        return try {
            cacheIo(Failure.READ) { readEntry(file, method, request) }
        } catch (_: IOException) {
            cacheIo(Failure.EVICT) { Files.deleteIfExists(file.toPath()) }
            null
        }
    }

    private fun readEntry(file: File, method: String, request: Map<String, String>): ForwardedAnswer? {
        val channel = try {
            FileChannel.open(file.toPath())
        } catch (_: NoSuchFileException) {
            return null
        }
        return DataInputStream(Channels.newInputStream(channel)).use { entry ->
            val size = entry.readInt()
            val remaining = channel.size() - channel.position()
            if (size < 2 || size > remaining || size > capacity) throw IOException("Invalid kept headers")
            val encoded = ByteArray(size).also(entry::readFully)
            val headers = decodeHeaders(encoded)
            val length = remaining - size
            val stated = keepResponse("GET", emptyMap(), 200, headers)
            if (length > answerLimit || length > Int.MAX_VALUE ||
                stated == null || (stated.length != null && stated.length != length)
            ) throw IOException("Invalid kept answer")
            val reply = keptReply(request, headers, length) ?: return null
            used(file)
            // Read the bounded span before handing it to WebView so a disk error can still go to the computer.
            val bytes = if (method == "HEAD") byteArrayOf() else {
                channel.position(channel.position() + reply.span.start)
                ByteArray(reply.span.length.toInt()).also(entry::readFully)
            }
            ForwardedAnswer(reply.status, reply.headers, ByteArrayInputStream(bytes), length)
        }
    }

    private fun decodeHeaders(encoded: ByteArray): Map<String, String> = try {
        val json = JSONObject(encoded.toString(Charsets.UTF_8))
        json.keys().asSequence().associateWith { json.string(it) }
    } catch (failure: JSONException) {
        throw IOException("Invalid kept headers", failure)
    }

    @Synchronized private fun stage(owner: Access, file: File, headers: Map<String, String>): Copy? {
        if (access[owner.computer] !== owner) return null
        val encoded = JSONObject(headers).toString().toByteArray(Charsets.UTF_8)
        if (encoded.size.toLong() + Int.SIZE_BYTES > capacity) return null
        val folder = file.parentFile!!.toPath()
        Files.createDirectories(folder)
        val temp = Files.createTempFile(folder, INCOMING, null).toFile()
        val output = try {
            openCopy(temp)
        } catch (failure: IOException) {
            closeAfterFailure({ Files.deleteIfExists(temp.toPath()) }, failure)
            throw failure
        }
        val copy = Copy(owner, file, temp, output)
        return try {
            DataOutputStream(output).apply {
                writeInt(encoded.size)
                write(encoded)
            }
            copy
        } catch (failure: IOException) {
            closeAfterFailure(copy, failure)
            throw failure
        }
    }

    @Synchronized private fun publish(copy: Copy) {
        if (access[copy.owner.computer] !== copy.owner) return
        val size = cacheIo(Failure.WRITE) { Files.size(copy.temp.toPath()) }
        if (size > capacity) return
        val entries = cacheIo(Failure.LIST) {
            storedFiles().filter { it.name.endsWith(ENTRY) && it != copy.file }
                .associateWith { Files.size(it.toPath()) }
        }
        cacheIo(Failure.EVICT) {
            var total = size + entries.values.sum()
            for ((older, length) in entries.entries.sortedBy { it.key.lastModified() }) {
                if (total <= capacity) break
                Files.deleteIfExists(older.toPath())
                total -= length
            }
        }
        cacheIo(Failure.WRITE) {
            used(copy.temp)
            // Only a complete file has the name a reader opens.
            Files.move(copy.temp.toPath(), copy.file.toPath(), ATOMIC_MOVE, REPLACE_EXISTING)
        }
    }

    private fun finish(copy: Copy) {
        try {
            cacheIo(Failure.WRITE) { copy.output.use { it.fd.sync() } }
            publish(copy)
        } catch (_: IOException) {
            // The cache operation logged the failure.
        } finally {
            bestEffort(Failure.WRITE) { Files.deleteIfExists(copy.temp.toPath()) }
        }
    }

    private inner class Copying(
        private val upstream: InputStream, copy: Copy, private val length: Long?,
    ) : InputStream() {
        private var pending: Copy? = copy
        private var count = 0L
        private var closed = false

        override fun read(): Int = received({ upstream.read() }, { 1 }) { output, byte -> output.write(byte) }

        override fun read(bytes: ByteArray, offset: Int, size: Int): Int =
            received({ upstream.read(bytes, offset, size) }, { it }) { output, n -> output.write(bytes, offset, n) }

        private inline fun received(
            read: () -> Int, size: (Int) -> Int, write: (FileOutputStream, Int) -> Unit,
        ): Int {
            val result = try {
                read()
            } catch (failure: Exception) {
                discard()
                throw failure
            }
            val copy = pending ?: return result
            if (result < 0) {
                if (length != null && count != length) {
                    discard()
                    throw IOException("Incomplete forwarded answer")
                }
                pending = null
                finish(copy)
            } else {
                count += size(result)
                if (count > answerLimit || (length != null && count > length) ||
                    bestEffort(Failure.WRITE) { write(copy.output, result) } == null
                ) discard()
            }
            return result
        }

        private fun discard() {
            val copy = pending ?: return
            pending = null
            bestEffort(Failure.WRITE) { copy.close() }
        }

        override fun close() {
            if (closed) return
            closed = true
            upstream.use {
                try {
                    // WebView can stop at Content-Length without asking for EOF.
                    if (pending != null && count == length) read()
                } finally {
                    discard()
                }
            }
        }
    }

    private fun destination(owner: Access, address: ServedAddress): File {
        val digest = MessageDigest.getInstance("SHA-256").digest(keptAddress(address).toByteArray(Charsets.UTF_8))
        val key = Base64.getUrlEncoder().withoutPadding().encodeToString(digest)
        return File(File(root, owner.computer), key + ENTRY)
    }

    private fun open() {
        if (opened) return
        val previous = cacheIo(Failure.LIST) {
            children(cacheDir).filter { it.name.startsWith("forwarded-answers-") && it != root }
        }
        val stored = cacheIo(Failure.LIST) { storedFiles() }
        cacheIo(Failure.EVICT) {
            previous.forEach(erase)
            stored.filter { it.name.startsWith(INCOMING) }.forEach(erase)
        }
        lastUse = stored.filter { it.name.endsWith(ENTRY) }.maxOfOrNull(File::lastModified) ?: 0L
        opened = true
    }

    private fun storedFiles() = children(root).flatMap(::children)

    private fun used(file: File) {
        lastUse = maxOf(System.currentTimeMillis(), lastUse + 1)
        if (!file.setLastModified(lastUse)) throw IOException("Couldn't date a kept answer")
    }

    private class Copy(val owner: Access, val file: File, val temp: File, val output: FileOutputStream) : Closeable {
        override fun close() {
            try {
                output.close()
            } finally {
                Files.deleteIfExists(temp.toPath())
            }
        }
    }

    @Synchronized private fun report(failure: Failure) {
        if (logged.add(failure)) logFailure(failure)
    }

    private inline fun <T> cacheIo(kind: Failure, work: () -> T): T = try {
        work()
    } catch (failure: IOException) {
        report(kind)
        throw failure
    }

    private inline fun <T> bestEffort(kind: Failure, work: () -> T): T? = try {
        cacheIo(kind, work)
    } catch (_: IOException) {
        null
    }
}

private fun children(folder: File): List<File> =
    if (Files.notExists(folder.toPath())) emptyList()
    else folder.listFiles()?.toList() ?: throw IOException("Can't read kept answers")

private fun erase(file: File) {
    if (!file.deleteRecursively() || !Files.notExists(file.toPath(), NOFOLLOW_LINKS)) {
        throw IOException("Couldn't drop kept answers")
    }
}

internal fun closeAfterFailure(resource: Closeable, failure: Exception) {
    try {
        resource.close()
    } catch (close: IOException) {
        failure.addSuppressed(close)
    }
}
