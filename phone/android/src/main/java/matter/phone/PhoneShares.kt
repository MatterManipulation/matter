package matter.phone

import android.app.Activity
import android.content.ClipData
import android.content.Intent
import android.os.Handler
import android.os.Looper
import android.webkit.MimeTypeMap
import android.webkit.WebResourceResponse
import androidx.core.content.FileProvider
import java.io.File
import java.nio.file.Files
import java.util.Locale

// The Sharesheet grants the recipient access, but has no callback for when it finishes reading.
private const val SHARE_LIFETIME_MS = 10 * 60 * 1000L

internal class PhoneFileProvider : FileProvider()

internal class PhoneShares(private val activity: Activity) {
    private val root = File(activity.cacheDir, "outgoing")
    private val handler = Handler(Looper.getMainLooper())

    init {
        val now = System.currentTimeMillis()
        root.listFiles()?.forEach { dir ->
            val remaining = SHARE_LIFETIME_MS - (now - dir.lastModified())
            if (remaining <= 0) dir.deleteRecursively()
            else handler.postDelayed({ dir.deleteRecursively() }, remaining)
        }
    }

    fun text(text: String): Boolean = show(Intent(Intent.ACTION_SEND)
        .setType("text/plain").putExtra(Intent.EXTRA_TEXT, text))

    fun cache(name: String, read: () -> WebResourceResponse): CachedShare? {
        if (name.isBlank() || name in setOf(".", "..") || name.any { it == '/' || it == '\\' || it.isISOControl() }) {
            return null
        }
        var folder: File? = null
        try {
            val answer = read()
            return answer.data.use { body ->
                if (answer.statusCode != 200) return null
                root.mkdirs()
                val dir = Files.createTempDirectory(root.toPath(), "share-").toFile()
                folder = dir
                val file = File(dir, name)
                file.outputStream().use { body.copyTo(it) }
                val mime = answer.mimeType ?: mimeForExtension(name.substringAfterLast('.', ""))
                    ?: "application/octet-stream"
                CachedShare(file, mime)
            }
        } catch (failure: Exception) {
            folder?.deleteRecursively()
            throw failure
        }
    }

    fun file(share: CachedShare): Boolean {
        val opened = try {
            val uri = FileProvider.getUriForFile(activity, "${activity.packageName}.files", share.file)
            show(Intent(Intent.ACTION_SEND).setType(share.mime)
                .putExtra(Intent.EXTRA_STREAM, uri).putExtra(Intent.EXTRA_TITLE, share.file.name)
                .apply { clipData = ClipData.newRawUri(share.file.name, uri) }
                .addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION))
        } catch (_: IllegalArgumentException) {
            false
        }
        if (opened) {
            share.file.parentFile?.setLastModified(System.currentTimeMillis())
            handler.postDelayed(share::discard, SHARE_LIFETIME_MS)
        } else share.discard()
        return opened
    }

    private fun show(target: Intent): Boolean = launchActivity {
        activity.startActivity(Intent.createChooser(target, null))
    }
}

internal class CachedShare(val file: File, val mime: String) {
    fun discard() {
        file.delete()
        file.parentFile?.delete()
    }
}

internal fun mimeForExtension(extension: String): String? =
    MimeTypeMap.getSingleton().getMimeTypeFromExtension(extension.lowercase(Locale.ROOT))

internal inline fun launchActivity(launch: () -> Unit): Boolean = try {
    launch()
    true
} catch (_: RuntimeException) {
    false
}
