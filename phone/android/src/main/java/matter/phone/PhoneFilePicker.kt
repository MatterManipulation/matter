package matter.phone

import android.Manifest
import android.app.Activity
import android.app.AlertDialog
import android.content.ClipData
import android.content.Intent
import android.content.pm.PackageManager
import android.net.Uri
import android.os.Build
import android.os.ext.SdkExtensions
import android.provider.MediaStore
import android.provider.OpenableColumns
import android.webkit.MimeTypeMap
import android.webkit.ValueCallback
import android.webkit.WebChromeClient.FileChooserParams
import android.widget.Toast
import androidx.core.content.FileProvider
import java.io.File
import java.io.IOException
import java.io.InputStream
import java.nio.file.Files
import java.util.Locale
import java.util.concurrent.Executor

private const val PICK_FILE = 2
private const val CAPTURE_PHOTO = 3
internal const val ASK_CAPTURE_CAMERA = 4
private const val PICK_PHOTO = 5
private const val CAMERA_GRANT = Intent.FLAG_GRANT_READ_URI_PERMISSION or Intent.FLAG_GRANT_WRITE_URI_PERMISSION

internal class PhoneFilePicker(
    private val activity: Activity,
    private val work: Executor,
    private val document: () -> Int,
) {
    private val root = File(activity.cacheDir, "captures").apply { deleteRecursively() }
    private val attachments = mutableListOf<File>()
    private var pending: Pick? = null
    private var dialog: AlertDialog? = null

    private class Pick(
        var reply: ValueCallback<Array<Uri>>?,
        val accept: FileAccept,
        val multiple: Boolean,
        val document: Int,
    ) {
        var photo: File? = null
    }

    fun choose(reply: ValueCallback<Array<Uri>>, params: FileChooserParams) {
        if (pending != null || params.mode !in setOf(FileChooserParams.MODE_OPEN, FileChooserParams.MODE_OPEN_MULTIPLE)) {
            reply.onReceiveValue(null)
            return
        }
        val pick = Pick(reply, FileAccept(params.acceptTypes), params.mode == FileChooserParams.MODE_OPEN_MULTIPLE, document())
        pending = pick
        val choices = buildList<Pair<String, () -> Unit>> {
            val imageType = pick.accept.photoType()
            if (imageType != null && hasPhotoPicker()) add("Photos" to { photos(pick, imageType) })
            add("Files" to { files(pick) })
            if (pick.accept.allows("Photo.jpg", "image/jpeg") && captureIntent().resolveActivity(activity.packageManager) != null) {
                add("Take a photo" to { requestCamera(pick) })
            }
        }
        if (choices.size == 1) {
            choices.single().second()
            return
        }
        val menu = AlertDialog.Builder(activity)
            .setItems(choices.map { it.first }.toTypedArray()) { _, selected -> choices[selected].second() }
            .setOnCancelListener { finish(pick, null) }
            .create()
        dialog = menu
        menu.setOnDismissListener { if (dialog === menu) dialog = null }
        menu.show()
    }

    private fun files(pick: Pick) {
        val types = pick.accept.pickerTypes()
        val intent = Intent(Intent.ACTION_OPEN_DOCUMENT).addCategory(Intent.CATEGORY_OPENABLE)
            .setType(types.singleOrNull() ?: "*/*")
            .putExtra(Intent.EXTRA_ALLOW_MULTIPLE, pick.multiple)
        if (types.size > 1) intent.putExtra(Intent.EXTRA_MIME_TYPES, types.toTypedArray())
        if (!launchActivity { activity.startActivityForResult(intent, PICK_FILE) }) {
            fail(pick, "Open a file picker to attach files.")
        }
    }

    private fun photos(pick: Pick, type: String) {
        val intent = Intent(MediaStore.ACTION_PICK_IMAGES).setType(type)
        if (pick.multiple) intent.putExtra(MediaStore.EXTRA_PICK_IMAGES_MAX, MediaStore.getPickImagesMaxLimit())
        if (!launchActivity { activity.startActivityForResult(intent, PICK_PHOTO) }) {
            fail(pick, "Choose Files to attach photos.")
        }
    }

    private fun requestCamera(pick: Pick) {
        if (activity.checkSelfPermission(Manifest.permission.CAMERA) == PackageManager.PERMISSION_GRANTED) {
            camera(pick)
        } else activity.requestPermissions(arrayOf(Manifest.permission.CAMERA), ASK_CAPTURE_CAMERA)
    }

    fun cameraPermission(granted: Boolean) {
        val pick = pending ?: return
        if (pick.document != document()) finish(pick, null)
        else if (granted) camera(pick)
        else fail(pick, "Allow camera access in Settings to take a photo.")
    }

    private fun captureIntent() = Intent(MediaStore.ACTION_IMAGE_CAPTURE)

    private fun camera(pick: Pick) {
        val file = try {
            root.mkdirs()
            File.createTempFile("Photo-", ".jpg", root)
        } catch (_: IOException) {
            fail(pick, "Free up space to take a photo.")
            return
        }
        pick.photo = file
        val uri = uri(file)
        val intent = captureIntent().putExtra(MediaStore.EXTRA_OUTPUT, uri)
            .apply { clipData = ClipData.newRawUri("Photo", uri) }.addFlags(CAMERA_GRANT)
        if (!launchActivity { activity.startActivityForResult(intent, CAPTURE_PHOTO) }) {
            fail(pick, "Open a camera app to take a photo.")
        }
    }

    fun result(request: Int, code: Int, data: Intent?) {
        if (request != CAPTURE_PHOTO && request != PICK_FILE && request != PICK_PHOTO) return
        val pick = pending ?: return
        if (request == CAPTURE_PHOTO) {
            val file = pick.photo ?: return
            val uri = uri(file)
            activity.revokeUriPermission(uri, CAMERA_GRANT)
            if (code != Activity.RESULT_OK || pick.document != document()) finish(pick, null)
            else if (file.length() == 0L) fail(pick, "Take another photo to attach it.")
            else {
                pick.photo = null
                attachments.add(file)
                finish(pick, arrayOf(uri))
            }
            return
        }
        val clips = data?.clipData
        val uris = if (clips != null) (0 until clips.itemCount).mapNotNull { clips.getItemAt(it).uri }
            else listOfNotNull(data?.data)
        if (code != Activity.RESULT_OK || uris.isEmpty() || pick.document != document()) {
            finish(pick, null)
            return
        }
        work.execute {
            val selected = uris.distinct().let { if (pick.multiple) it else it.take(1) }
            val staged = mutableListOf<File>()
            val allowed = selected.all { accepts(pick, it) }
            val answer = if (!allowed) null else if (request == PICK_PHOTO) {
                try {
                    selected.map { source ->
                        val resolver = activity.contentResolver
                        val type = resolver.getType(source)
                        val extension = type?.let { MimeTypeMap.getSingleton().getExtensionFromMimeType(it) }
                        val local = stagePickedPhoto(root, displayName(source), extension) {
                            resolver.openInputStream(source) ?: throw IOException("Photo stream unavailable")
                        }
                        staged.add(checkNotNull(local.parentFile))
                        uri(local)
                    }
                } catch (_: IOException) {
                    null
                } catch (_: RuntimeException) {
                    null
                }
            } else selected
            activity.runOnUiThread {
                val current = pending === pick && pick.document == document()
                if (!current || answer == null) staged.forEach { it.deleteRecursively() }
                if (pending !== pick) return@runOnUiThread
                when {
                    !current -> finish(pick, null)
                    !allowed -> fail(pick, "Choose a file of an accepted type.")
                    answer == null -> fail(pick, "Couldn't read the selected photo. Choose it again.")
                    else -> {
                        attachments.addAll(staged)
                        finish(pick, answer.toTypedArray())
                    }
                }
            }
        }
    }

    private fun accepts(pick: Pick, uri: Uri): Boolean {
        val authority = uri.authority?.substringAfterLast('@') ?: return false
        if (uri.scheme != "content" || authority == "${activity.packageName}.files") return false
        if (pick.accept.unrestricted) return true
        return try {
            pick.accept.allows(displayName(uri).orEmpty(), activity.contentResolver.getType(uri))
        } catch (_: RuntimeException) {
            false
        }
    }

    private fun displayName(uri: Uri): String? =
        activity.contentResolver.query(uri, arrayOf(OpenableColumns.DISPLAY_NAME), null, null, null)?.use {
            val name = it.getColumnIndex(OpenableColumns.DISPLAY_NAME)
            if (name >= 0 && it.moveToFirst()) it.getString(name) else null
        }

    private fun uri(file: File) = FileProvider.getUriForFile(activity, "${activity.packageName}.files", file)

    private fun fail(pick: Pick, message: String) {
        Toast.makeText(activity, message, Toast.LENGTH_SHORT).show()
        finish(pick, null)
    }

    private fun finish(pick: Pick, uris: Array<Uri>?) {
        if (pending !== pick) return
        pending = null
        pick.photo?.delete()
        pick.reply?.onReceiveValue(uris)
    }

    fun pageChanged() {
        dialog?.cancel()
        // A file input can reopen its selection until the document goes away.
        attachments.forEach { it.deleteRecursively() }
        attachments.clear()
    }

    fun rendererGone() {
        // Keep an in-flight picker reserved until its result arrives, with no reply into the dead view.
        pending?.reply = null
    }

    fun close() {
        pageChanged()
        pending?.let { finish(it, null) }
    }
}

private fun hasPhotoPicker() = Build.VERSION.SDK_INT >= 33 ||
    (Build.VERSION.SDK_INT >= 30 && SdkExtensions.getExtensionVersion(30) >= 2)

private class FileAccept(accept: Array<String>) {
    private val types = accept.flatMap { it.split(',') }.map { it.trim().lowercase(Locale.ROOT) }.filter { it.isNotEmpty() }
    val unrestricted = types.isEmpty() || "*/*" in types

    private fun mime(spec: String): String? =
        if (spec.startsWith('.')) mimeForExtension(spec.drop(1)) else spec

    fun pickerTypes(): List<String> {
        val mapped = types.map(::mime)
        return if (unrestricted || null in mapped) listOf("*/*") else mapped.filterNotNull().distinct()
    }

    fun photoType(): String? {
        if (unrestricted) return "image/*"
        val images = types.mapNotNull(::mime).filter { it.startsWith("image/") }.distinct()
        return if ("image/*" in images) "image/*" else images.singleOrNull()
    }

    fun allows(name: String, mime: String?): Boolean {
        val lower = name.lowercase(Locale.ROOT)
        val extension = lower.substringAfterLast('.', "")
        val type = mime?.lowercase(Locale.ROOT)?.takeUnless { it == "application/octet-stream" }
            ?: mimeForExtension(extension)
        return unrestricted || types.any { spec ->
            when {
                spec.startsWith('.') -> lower.endsWith(spec)
                spec.endsWith("/*") -> type?.startsWith(spec.dropLast(1)) == true
                else -> type == spec
            }
        }
    }
}

internal fun stagePickedPhoto(
    root: File, displayName: String?, extension: String?, open: () -> InputStream,
): File {
    val name = displayName?.takeIf {
        it.isNotBlank() && it !in setOf(".", "..") && it.none { part -> part == '/' || part == '\\' || part.isISOControl() }
    } ?: (extension?.let { "Photo.$it" } ?: "Photo")
    Files.createDirectories(root.toPath())
    val directory = Files.createTempDirectory(root.toPath(), "picked-").toFile()
    val local = File(directory, name)
    var complete = false
    try {
        open().use { input -> local.outputStream().use { input.copyTo(it) } }
        complete = true
        return local
    } finally {
        if (!complete) directory.deleteRecursively()
    }
}
