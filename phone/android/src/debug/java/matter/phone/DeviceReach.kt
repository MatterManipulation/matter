package matter.phone

import android.util.Log
import java.io.File
import java.net.URI
import java.nio.file.Files
import java.nio.file.NoSuchFileException

internal fun deviceReach(files: File): (Origin) -> URI {
    val lines = try {
        Files.newBufferedReader(File(files, "debug-reach").toPath()).use { it.readLines() }
    } catch (_: NoSuchFileException) {
        return { it.uri }
    } catch (error: Exception) {
        Log.e("MatterPhone", "Unreadable debug-reach file", error)
        throw IllegalStateException("Unreadable debug-reach file", error)
    }
    try {
        require(lines.size == 2)
        val address = Origin.of(URI(lines[0]))
        val port = lines[1].toInt()
        require(address?.address == lines[0] && port in 1..65535)
        val loopback = URI("http://127.0.0.1:$port")
        return { if (it.address == address.address) loopback else it.uri }
    } catch (error: Exception) {
        Log.e("MatterPhone", "Invalid debug-reach file; expected origin and port on two lines", error)
        throw IllegalArgumentException("Invalid debug-reach file", error)
    }
}
