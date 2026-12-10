package matter.phone

import java.net.InetAddress
import java.net.UnknownHostException
import java.util.concurrent.Callable
import java.util.concurrent.ConcurrentHashMap
import java.util.concurrent.ExecutionException
import java.util.concurrent.Executors
import java.util.concurrent.TimeUnit
import java.util.concurrent.TimeoutException
import java.util.concurrent.atomic.AtomicLong

private const val DNS_TIMEOUT_SECONDS = 5L
private val dnsPool = Executors.newCachedThreadPool { task ->
    Thread(task, "matter-dns").apply { isDaemon = true }
}

private fun resolveBounded(host: String): List<ByteArray> {
    val lookup = dnsPool.submit(Callable { InetAddress.getAllByName("$host.").map { it.address } })
    return try {
        lookup.get(DNS_TIMEOUT_SECONDS, TimeUnit.SECONDS)
    } catch (_: TimeoutException) {
        lookup.cancel(true)
        throw UnknownHostException("DNS lookup timed out")
    } catch (_: InterruptedException) {
        lookup.cancel(true)
        Thread.currentThread().interrupt()
        throw UnknownHostException("DNS lookup interrupted")
    } catch (failure: ExecutionException) {
        val cause = failure.cause
        if (cause is UnknownHostException) throw cause
        throw UnknownHostException(cause?.message ?: "DNS lookup failed")
    }
}

internal fun literalAddress(host: String): ByteArray? {
    val value = host.removeSurrounding("[", "]")
    if (':' in value) {
        if (!value.all { it in "0123456789abcdefABCDEF:." }) return null
        return try { InetAddress.getByName(value).address } catch (_: UnknownHostException) { null }
    }
    val parts = value.split('.')
    if (parts.size != 4) return null
    return ByteArray(4) { index ->
        val part = parts[index]
        if (part.isEmpty() || part.length > 3 || (part.length > 1 && part[0] == '0') ||
            !part.all { it in '0'..'9' }) return null
        val byte = part.toInt()
        if (byte > 255) return null
        byte.toByte()
    }
}

private fun ByteArray.inside(allowLoopback: Boolean): Boolean {
    fun byte(index: Int) = this[index].toInt() and 255
    if (size == 4) return (byte(0) == 100 && byte(1) in 64..127) || (allowLoopback && byte(0) == 127)
    if (size != 16) return false
    if (take(10).all { it == 0.toByte() } && byte(10) == 255 && byte(11) == 255) {
        return copyOfRange(12, 16).inside(allowLoopback)
    }
    return (byte(0) == 0xfd && byte(1) == 0x7a && byte(2) == 0x11 &&
        byte(3) == 0x5c && byte(4) == 0xa1 && byte(5) == 0xe0) ||
        (allowLoopback && dropLast(1).all { it == 0.toByte() } && byte(15) == 1)
}

internal class ComputerNetwork private constructor(
    private val refused: (String) -> Unit,
    private val resolve: (String) -> List<ByteArray>,
    private val generation: AtomicLong,
    private val checked: CheckedHosts?,
) {
    constructor(
        refused: (String) -> Unit = {},
        resolve: (String) -> List<ByteArray> = ::resolveBounded,
    ) : this(refused, resolve, AtomicLong(), null)

    fun connectionAttempt() = ComputerNetwork(refused, resolve, generation, CheckedHosts())

    fun networkChanged() { generation.incrementAndGet() }

    fun check(host: String?, computer: String? = null, pairing: Boolean = false) {
        if (checked == null || host == null) {
            inspect(host, computer, pairing)
            return
        }
        while (true) {
            val epoch = generation.get()
            val hosts = checked.at(epoch) ?: continue
            if (hosts.containsKey(host)) {
                if (generation.get() == epoch) return
                continue
            }
            // Resolve outside the ConcurrentHashMap bin lock so a slow lookup
            // never blocks unrelated host checks on the same map bucket.
            inspect(host, computer, pairing)
            hosts[host] = Unit
            if (generation.get() == epoch) return
        }
    }

    private fun inspect(host: String?, computer: String?, pairing: Boolean) {
        var code = if (pairing) FailureCode.COMPUTER_LINK_OUTSIDE_NETWORK else FailureCode.COMPUTER_UNREACHABLE
        val failure = when {
            host == "localhost" -> return
            host == null -> "invalid host"
            else -> {
                val literal = literalAddress(host)
                when {
                    literal != null -> if (literal.inside(allowLoopback = true)) return else "address outside the network"
                    !host.endsWith(".ts.net") || host.length <= ".ts.net".length -> "host outside ts.net"
                    else -> try {
                        val addresses = resolve(host)
                        if (addresses.isEmpty()) {
                            code = FailureCode.COMPUTER_UNREACHABLE
                            "no resolved addresses"
                        } else {
                            if (addresses.all { it.inside(allowLoopback = false) }) return
                            "resolved address outside Tailscale"
                        }
                    } catch (_: UnknownHostException) {
                        code = FailureCode.COMPUTER_UNREACHABLE
                        "name did not resolve"
                    }
                }
            }
        }
        refused(failure)
        throw PhoneFailure(code, computer)
    }

    private class CheckedHosts {
        private var epoch = -1L
        private var hosts = ConcurrentHashMap<String, Unit>()

        @Synchronized fun at(generation: Long): ConcurrentHashMap<String, Unit>? {
            if (generation < epoch) return null
            if (generation > epoch) {
                epoch = generation
                hosts = ConcurrentHashMap()
            }
            return hosts
        }
    }
}
