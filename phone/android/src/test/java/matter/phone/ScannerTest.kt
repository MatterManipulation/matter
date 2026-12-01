package matter.phone

import com.google.zxing.BarcodeFormat
import com.google.zxing.qrcode.QRCodeReader
import com.google.zxing.qrcode.QRCodeWriter
import org.junit.Assert.*
import org.junit.Test

class ScannerTest {
    @Test fun scansThePairingLinkFromACameraPlaneWithPaddedRows() {
        val link = scan("https://studio.example/pair#example")
        assertEquals("https://studio.example", link?.link?.origin?.address)
        assertEquals("example", link?.link?.token)
    }

    @Test fun aReadableCodeForAnotherPageIsIgnored() {
        assertNull(scan("https://studio.example/settings"))
    }

    private fun scan(text: String): ScannedPairCode? {
        val qr = QRCodeWriter().encode(text, BarcodeFormat.QR_CODE, 128, 128)
        val stride = qr.width + 16
        val plane = ByteArray(stride * qr.height) { -1 }
        for (y in 0 until qr.height) {
            for (x in 0 until qr.width) {
                if (qr[x, y]) plane[y * stride + x] = 0
            }
        }
        return readPairCode(plane, stride, qr.width, qr.height, QRCodeReader())
    }
}
