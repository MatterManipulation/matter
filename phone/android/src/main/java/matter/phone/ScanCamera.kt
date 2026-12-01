package matter.phone

import android.content.Context
import androidx.camera.core.Camera
import androidx.camera.core.CameraSelector
import androidx.camera.core.ImageAnalysis
import androidx.camera.core.ImageProxy
import androidx.camera.core.Preview
import androidx.camera.core.TorchState
import androidx.camera.lifecycle.ProcessCameraProvider
import androidx.camera.view.PreviewView
import androidx.lifecycle.Lifecycle
import androidx.lifecycle.LifecycleOwner
import androidx.lifecycle.LifecycleRegistry
import androidx.core.content.ContextCompat
import com.google.zxing.BinaryBitmap
import com.google.zxing.PlanarYUVLuminanceSource
import com.google.zxing.ReaderException
import com.google.zxing.common.HybridBinarizer
import com.google.zxing.qrcode.QRCodeReader
import java.util.concurrent.Executor

internal class ScanCamera(
    context: Context,
    val view: PreviewView,
    analysis: Executor,
    found: (String, PairLink) -> Unit,
    ready: (Boolean, Boolean) -> Unit,
    failed: () -> Unit,
) : LifecycleOwner {
    private val registry = LifecycleRegistry(this)
    override fun getLifecycle(): Lifecycle = registry
    private val main = ContextCompat.getMainExecutor(context)
    private val preview = Preview.Builder().build().also { it.setSurfaceProvider(view.surfaceProvider) }
    private val frames = ImageAnalysis.Builder()
        .setBackpressureStrategy(ImageAnalysis.STRATEGY_KEEP_ONLY_LATEST)
        .build()
    private var provider: ProcessCameraProvider? = null
    private var camera: Camera? = null
    private var closed = false

    init {
        registry.currentState = Lifecycle.State.STARTED
        val reader = QRCodeReader()
        frames.setAnalyzer(analysis) { frame ->
            try {
                decode(frame, reader)?.let { code ->
                    main.execute { if (!closed) found(code.raw, code.link) }
                }
            } finally {
                frame.close()
            }
        }
        val pending = ProcessCameraProvider.getInstance(context)
        pending.addListener({
            if (!closed) {
                try {
                    val owner = pending.get()
                    provider = owner
                    val bound = owner.bindToLifecycle(this, CameraSelector.DEFAULT_BACK_CAMERA, preview, frames)
                    camera = bound
                    val hasTorch = bound.cameraInfo.hasFlashUnit()
                    bound.cameraInfo.torchState.observe(this) { state -> ready(hasTorch, state == TorchState.ON) }
                } catch (_: Exception) {
                    failed()
                }
            }
        }, main)
    }

    fun visible(visible: Boolean) {
        registry.currentState = if (visible) Lifecycle.State.STARTED else Lifecycle.State.CREATED
    }

    fun toggleTorch() {
        val bound = camera?.takeIf { it.cameraInfo.hasFlashUnit() } ?: return
        bound.cameraControl.enableTorch(bound.cameraInfo.torchState.value != TorchState.ON)
    }

    fun close() {
        closed = true
        frames.clearAnalyzer()
        provider?.unbind(preview, frames)
        registry.currentState = Lifecycle.State.DESTROYED
    }
}

internal data class ScannedPairCode(val raw: String, val link: PairLink)

private fun decode(frame: ImageProxy, reader: QRCodeReader): ScannedPairCode? {
    val plane = frame.planes.firstOrNull() ?: return null
    if (plane.pixelStride != 1) return null
    val width = frame.width
    val height = frame.height
    val row = plane.rowStride
    val buffer = plane.buffer
    val bytes = ByteArray(row * height)
    buffer.get(bytes, 0, minOf(bytes.size, buffer.remaining()))
    return readPairCode(bytes, row, width, height, reader)
}

internal fun readPairCode(
    bytes: ByteArray, stride: Int, width: Int, height: Int, reader: QRCodeReader,
): ScannedPairCode? {
    val source = PlanarYUVLuminanceSource(bytes, stride, height, 0, 0, width, height, false)
    return try {
        val raw = reader.decode(BinaryBitmap(HybridBinarizer(source))).text
        ScannedPairCode(raw, pairLink(raw))
    } catch (_: ReaderException) {
        null
    } catch (_: PhoneFailure) {
        null
    }
}
