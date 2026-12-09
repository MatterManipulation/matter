package matter.phone

import android.security.keystore.KeyGenParameterSpec
import android.security.keystore.KeyProperties
import org.json.JSONArray
import org.json.JSONObject
import java.io.File
import java.net.URI
import java.nio.file.Files
import java.nio.file.NoSuchFileException
import java.nio.file.StandardCopyOption.ATOMIC_MOVE
import java.nio.file.StandardCopyOption.REPLACE_EXISTING
import java.security.KeyStore
import javax.crypto.Cipher
import javax.crypto.KeyGenerator
import javax.crypto.SecretKey
import javax.crypto.spec.GCMParameterSpec

private const val KEY = "matter-computers-v1"
private const val NONCE_BYTES = 12
private const val FORMAT: Byte = 1

internal interface Sessions {
    fun read(): List<Paired>
    fun write(computers: List<Paired>)
    fun clear() = write(emptyList())
}

internal class SessionStore(private val file: File) : Sessions {
    override fun read(): List<Paired> {
        val bytes = try {
            Files.readAllBytes(file.toPath())
        } catch (_: NoSuchFileException) {
            return emptyList()
        }
        require(bytes.size > 1 + NONCE_BYTES && bytes[0] == FORMAT)
        val cipher = Cipher.getInstance("AES/GCM/NoPadding")
        val iv = GCMParameterSpec(128, bytes, 1, NONCE_BYTES)
        cipher.init(Cipher.DECRYPT_MODE, key(create = false), iv)
        return decodeRoster(cipher.doFinal(bytes, 1 + NONCE_BYTES, bytes.size - 1 - NONCE_BYTES)
            .toString(Charsets.UTF_8))
    }

    override fun write(computers: List<Paired>) {
        val records = encodeRoster(computers)
        val cipher = Cipher.getInstance("AES/GCM/NoPadding")
        cipher.init(Cipher.ENCRYPT_MODE, key(create = true))
        check(cipher.iv.size == NONCE_BYTES)
        val encrypted = cipher.doFinal(records.toByteArray(Charsets.UTF_8))
        val stage = Files.createTempFile(file.parentFile!!.toPath(), "computers-", ".new").toFile()
        try {
            stage.outputStream().use { output ->
                output.write(byteArrayOf(FORMAT))
                output.write(cipher.iv)
                output.write(encrypted)
                output.fd.sync()
            }
            Files.move(stage.toPath(), file.toPath(), ATOMIC_MOVE, REPLACE_EXISTING)
        } finally {
            stage.delete()
        }
    }

    override fun clear() {
        Files.deleteIfExists(file.toPath())
        keyStore().deleteEntry(KEY)
    }

    private fun keyStore() = KeyStore.getInstance("AndroidKeyStore").apply { load(null) }

    private fun key(create: Boolean): SecretKey {
        val store = keyStore()
        val existing = store.getKey(KEY, null)
        if (existing is SecretKey) return existing
        check(create && existing == null)
        return KeyGenerator.getInstance(KeyProperties.KEY_ALGORITHM_AES, "AndroidKeyStore").run {
            val use = KeyProperties.PURPOSE_ENCRYPT or KeyProperties.PURPOSE_DECRYPT
            init(KeyGenParameterSpec.Builder(KEY, use)
                .setBlockModes(KeyProperties.BLOCK_MODE_GCM)
                .setEncryptionPaddings(KeyProperties.ENCRYPTION_PADDING_NONE)
                .build())
            generateKey()
        }
    }
}

internal fun decodeRoster(json: String): List<Paired> {
    val records = JSONArray(json)
    return List(records.length()) { i ->
        val entry = records.getJSONObject(i)
        val address = entry.string("origin")
        val origin = Origin.of(URI(address))
        require(origin != null && origin.address == address)
        Paired(Computer(entry.string("id"), entry.string("name"), origin),
            if (entry.has("session")) entry.string("session") else null,
            if (entry.has("page")) entry.string("page").also { require(it.isNotBlank()) } else null)
    }
}

internal fun encodeRoster(computers: List<Paired>): String = JSONArray(computers.map {
    it.computer.json().put("session", it.session).put("page", it.page)
}).toString()

internal class Computers(
    private val store: Sessions,
    private val protocol: ComputerProtocol,
    private val dropKept: (String) -> Unit = {},
    closeLater: (() -> Unit) -> Unit = { it() },
) {
    private var held: List<Paired>? = readStore()
    val requests = PageRequests(closeLater)

    private fun readStore(): List<Paired>? = try {
        store.read().also { all ->
            check(all.map { it.computer.id }.distinct().size == all.size)
            check(all.map { it.computer.origin.address }.distinct().size == all.size)
        }
    } catch (_: Exception) {
        null
    }

    /** Retries reading Keystore on demand if an earlier read failed transiently
     * (e.g. while the device was still unlocking). */
    private fun load(): List<Paired>? {
        if (held == null && !closed) held = readStore()
        return held
    }

    @Synchronized fun request(document: Int, id: String?, onCancelled: (PhoneFailure) -> Unit = {}): PageRequest {
        val paired = id?.let { find(it) ?: throw PhoneFailure(FailureCode.COMPUTER_NOT_ADDED) }
        if (closed) throw PhoneFailure(FailureCode.PHONE_REQUEST_CANCELLED)
        paired?.pairing?.ended?.let { throw PhoneFailure(it, paired.computer.name) }
        return requests.start(document, paired, onCancelled)
    }

    private val adding = mutableSetOf<String>()
    private var closed = false

    @Synchronized fun close() {
        closed = true
        requests.replaceDocument()
    }

    @Synchronized fun all(): List<Paired> =
        load() ?: throw PhoneFailure(FailureCode.COMPUTERS_UNREADABLE)

    @Synchronized fun snapshot(): JSONObject {
        val all = load()
        val view = JSONObject().put("ok", all != null)
        return if (all == null) view.put("problem", JSONObject()
            .put("code", FailureCode.COMPUTERS_UNREADABLE.name)
            .put("message", "This phone can't read the computers it reaches.")
            .put("guidance", "Close Matter and open it again. If it still can't, pair your computers again."))
        else view.put("computers", JSONArray(all.map { it.computer.json() }))
    }

    @Synchronized fun find(id: String): Paired? = load()?.firstOrNull { it.computer.id == id }

    @Synchronized fun isCurrent(record: Paired): Boolean =
        find(record.computer.id)?.pairing === record.pairing

    @Synchronized fun <T> whileCurrent(record: Paired, use: () -> T): T? =
        if (!closed && isCurrent(record)) use() else null

    fun sessionRefused(record: Paired, code: FailureCode = FailureCode.COMPUTER_UNPAIRED) {
        whileCurrent(record) {
            if (record.session == null) return@whileCurrent
            val records = all()
            endPairing(record, code)
            try {
                write(records)
            } finally {
                dropAnswers(record.computer.id)
            }
        }
    }

    @Synchronized fun requireCurrent(record: Paired) {
        if (!isCurrent(record)) throw PhoneFailure(FailureCode.COMPUTER_NOT_ADDED)
    }

    @Synchronized fun remember(record: Paired, page: String) {
        requireCurrent(record)
        val all = all()
        if (find(record.computer.id)?.page != page) {
            write(all.map { if (it.computer.id == record.computer.id) it.withPage(page) else it })
        }
    }

    @Synchronized fun renamed(record: Paired, name: String): Boolean {
        if (closed || !isCurrent(record)) return false
        val all = load() ?: return false
        val current = all.firstOrNull { it.computer.id == record.computer.id } ?: return false
        if (current.computer.name == name) return false
        return try {
            write(all.map { if (it.computer.id == record.computer.id) it.withName(name) else it })
            true
        } catch (_: PhoneFailure) {
            false
        }
    }

    @Synchronized fun reset(clearPages: () -> Unit) {
        if (load() != null) return
        try {
            check(!closed)
            clearPages()
            store.clear()
            held = emptyList()
        } catch (_: Exception) {
            throw PhoneFailure(FailureCode.HOME_FILE_WRITE_FAILED)
        }
    }

    fun add(link: PairLink, code: String, deviceName: String, cancellation: RequestCancellation = RequestCancellation(),
        reached: () -> Unit = {},
    ): Paired {
        if (!code.matches(Regex("[0-9]{4}"))) throw PhoneFailure(FailureCode.COMPUTER_LINK_UNREADABLE)
        val address = link.origin.address
        val before = synchronized(this) {
            val same = all().firstOrNull { it.computer.origin.address == address }
            if (!adding.add(address)) throw PhoneFailure(FailureCode.COMPUTER_ALREADY_ADDED, same?.computer?.name)
            same
        }
        try {
            if (before?.session != null) {
                try {
                    protocol.identify(before, cancellation)
                    throw PhoneFailure(FailureCode.COMPUTER_ALREADY_ADDED, before.computer.name)
                } catch (failure: PhoneFailure) {
                    if (!failure.code.sessionRefused) throw failure
                }
            }
            val record = protocol.pair(link, code, deviceName, cancellation, reached)
            synchronized(this) {
                val all = all()
                val ended = all.firstOrNull { it.pairing === before?.pairing }
                val same = all.firstOrNull { it !== ended && it.computer.id == record.computer.id }
                if (same != null && same.session != null) {
                    throw PhoneFailure(FailureCode.COMPUTER_ALREADY_ADDED, same.computer.name)
                }
                cancellation.commit {
                    if (ended != null) dropAnswers(ended.computer.id)
                    if (same != null) dropAnswers(same.computer.id)
                    val next = when {
                        ended != null && same != null -> all.flatMap {
                            when {
                                it === ended -> listOf(record)
                                it === same -> emptyList()
                                else -> listOf(it)
                            }
                        }
                        ended != null -> all.map { if (it === ended) record else it }
                        same != null -> all.map { if (it === same) record else it }
                        else -> all + record
                    }
                    write(next)
                    if (ended != null) endPairing(ended, FailureCode.COMPUTER_UNPAIRED)
                    if (same != null) endPairing(same, FailureCode.COMPUTER_UNPAIRED)
                }
            }
            return record
        } finally {
            synchronized(this) { adding.remove(address) }
        }
    }

    @Synchronized fun remove(id: String) {
        if (closed) throw PhoneFailure(FailureCode.HOME_FILE_WRITE_FAILED)
        val all = all()
        val removed = all.firstOrNull { it.computer.id == id } ?: throw PhoneFailure(FailureCode.COMPUTER_NOT_ADDED)
        dropAnswers(id)
        write(all.filterNot { it === removed })
        endPairing(removed, FailureCode.COMPUTER_NOT_ADDED)
    }

    private fun endPairing(record: Paired, code: FailureCode) {
        record.pairing.ended = code
        requests.endPairing(record, code)
    }

    private fun dropAnswers(id: String) {
        try {
            dropKept(id)
        } catch (_: KeptResponseFailure) {
            throw PhoneFailure(FailureCode.HOME_FILE_WRITE_FAILED)
        }
    }

    private fun write(records: List<Paired>) {
        try {
            check(!closed)
            store.write(records)
            held = records
        } catch (_: Exception) {
            throw PhoneFailure(FailureCode.HOME_FILE_WRITE_FAILED)
        }
    }
}
