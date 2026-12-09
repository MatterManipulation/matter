// AVCaptureSession start and stop are serialized on the capture queue.
@preconcurrency import AVFoundation
import UIKit

@MainActor
final class Scanner: NSObject, AVCaptureMetadataOutputObjectsDelegate {
    private let session: AVCaptureSession
    private let device: AVCaptureDevice
    private let queue = DispatchQueue(label: "com.mattermanipulation.phone.camera")
    let preview: AVCaptureVideoPreviewLayer
    var scanned: ((String) -> Void)?
    var failed: (() -> Void)?
    private var runtimeError: NSObjectProtocol?

    init?(camera media: AVMediaType) {
        guard let device = AVCaptureDevice.default(for: media), let input = try? AVCaptureDeviceInput(device: device) else { return nil }
        let camera = AVCaptureSession()
        let output = AVCaptureMetadataOutput()
        guard camera.canAddInput(input), camera.canAddOutput(output) else { return nil }
        camera.addInput(input)
        camera.addOutput(output)
        guard output.availableMetadataObjectTypes.contains(.qr) else { return nil }
        self.session = camera
        self.device = device
        self.preview = AVCaptureVideoPreviewLayer(session: camera)
        super.init()
        preview.videoGravity = .resizeAspectFill
        output.setMetadataObjectsDelegate(self, queue: .main)
        output.metadataObjectTypes = [.qr]
        runtimeError = NotificationCenter.default.addObserver(forName: AVCaptureSession.runtimeErrorNotification,
                                                               object: camera, queue: .main) { [weak self] _ in
            MainActor.assumeIsolated { self?.failed?() }
        }
    }

    var hasTorch: Bool { device.hasTorch && device.isTorchAvailable }

    func toggleTorch() throws -> Bool {
        guard hasTorch else { return false }
        try device.lockForConfiguration()
        defer { device.unlockForConfiguration() }
        device.torchMode = device.torchMode == .on ? .off : .on
        return device.torchMode == .on
    }

    func start() { queue.async { [session] in session.startRunning() } }

    func orient(_ orientation: UIInterfaceOrientation) {
        let angle: CGFloat = switch orientation {
        case .landscapeLeft: 180
        case .landscapeRight: 0
        case .portraitUpsideDown: 270
        default: 90
        }
        if let connection = preview.connection, connection.isVideoRotationAngleSupported(angle) {
            connection.videoRotationAngle = angle
        }
    }

    func stop() {
        scanned = nil
        failed = nil
        if let runtimeError { NotificationCenter.default.removeObserver(runtimeError) }
        runtimeError = nil
        preview.removeFromSuperlayer()
        queue.async { [session] in session.stopRunning() }
    }

    nonisolated func metadataOutput(_ output: AVCaptureMetadataOutput, didOutput objects: [AVMetadataObject],
                                    from connection: AVCaptureConnection) {
        MainActor.assumeIsolated {
            guard let code = objects.compactMap({ ($0 as? AVMetadataMachineReadableCodeObject)?.stringValue }).first else { return }
            scanned?(code)
        }
    }
}
