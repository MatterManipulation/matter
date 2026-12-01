package matter.phone

import android.net.NetworkCapabilities.TRANSPORT_CELLULAR
import android.net.NetworkCapabilities.TRANSPORT_WIFI
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

class PhoneNetworkTest {
    private val wifi = setOf(TRANSPORT_WIFI)
    private val mobile = setOf(TRANSPORT_CELLULAR)
    private val validatedWifi = NetworkPath(internet = true, validated = true, transports = wifi)
    private val vpnOverWifi = NetworkPath(internet = false, validated = false, vpn = true, transports = wifi)

    @Test fun noDefaultNetworkIsOffline() {
        assertFalse(phoneIsOnline(null, listOf(wifi)))
    }

    @Test fun validatedWifiIsOnline() {
        assertTrue(phoneIsOnline(validatedWifi, emptyList()))
    }

    @Test fun wifiLosingValidationIsOffline() {
        assertFalse(phoneIsOnline(validatedWifi.copy(validated = false), emptyList()))
    }

    @Test fun validationWithoutInternetIsOffline() {
        assertFalse(phoneIsOnline(validatedWifi.copy(internet = false), emptyList()))
    }

    @Test fun splitTunnelVpnOverValidatedWifiIsOnline() {
        assertTrue(phoneIsOnline(vpnOverWifi, listOf(wifi)))
    }

    @Test fun vpnWithoutAnUnderlyingTransportIsOfflineEvenIfMarkedValidated() {
        val vpn = NetworkPath(internet = true, validated = true, vpn = true)
        assertFalse(phoneIsOnline(vpn, listOf(wifi)))
    }

    @Test fun vpnWithNoValidatedBackingNetworkIsOffline() {
        val vpn = vpnOverWifi.copy(internet = true, validated = true)
        assertFalse(phoneIsOnline(vpn, emptyList()))
    }

    @Test fun vpnCannotUseValidationFromAnUnrelatedTransport() {
        assertFalse(phoneIsOnline(vpnOverWifi, listOf(mobile)))
    }

    @Test fun validatedMobileDataIsOnline() {
        assertTrue(phoneIsOnline(NetworkPath(internet = true, validated = true, transports = mobile), emptyList()))
    }
}
