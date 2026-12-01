package matter.phone

import android.net.NetworkCapabilities
import android.net.NetworkCapabilities.NET_CAPABILITY_INTERNET
import android.net.NetworkCapabilities.NET_CAPABILITY_VALIDATED
import android.net.NetworkCapabilities.TRANSPORT_BLUETOOTH
import android.net.NetworkCapabilities.TRANSPORT_CELLULAR
import android.net.NetworkCapabilities.TRANSPORT_ETHERNET
import android.net.NetworkCapabilities.TRANSPORT_SATELLITE
import android.net.NetworkCapabilities.TRANSPORT_USB
import android.net.NetworkCapabilities.TRANSPORT_VPN
import android.net.NetworkCapabilities.TRANSPORT_WIFI

private val physicalTransports = listOf(
    TRANSPORT_CELLULAR, TRANSPORT_WIFI, TRANSPORT_ETHERNET, TRANSPORT_BLUETOOTH,
    TRANSPORT_USB, TRANSPORT_SATELLITE,
)

internal fun NetworkCapabilities.backingTransports(): Set<Int> =
    physicalTransports.filterTo(mutableSetOf(), ::hasTransport)

internal fun NetworkCapabilities.phonePath(): NetworkPath = NetworkPath(
    internet = hasCapability(NET_CAPABILITY_INTERNET),
    validated = hasCapability(NET_CAPABILITY_VALIDATED),
    vpn = hasTransport(TRANSPORT_VPN),
    transports = backingTransports(),
)

internal data class NetworkPath(
    val internet: Boolean,
    val validated: Boolean,
    val vpn: Boolean = false,
    val transports: Set<Int> = emptySet(),
)

internal fun phoneIsOnline(default: NetworkPath?, validatedTransports: Collection<Set<Int>>): Boolean {
    if (default == null) return false
    if (!default.vpn) return default.internet && default.validated
    // Android exposes a VPN's underlying transports. Validate those rather than the tunnel.
    return validatedTransports.any { transports -> transports.any(default.transports::contains) }
}
