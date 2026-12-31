import XCTest
import ActivityKit
import AVFoundation
import CoreMedia
import CryptoKit

private struct DeliveryAttributes: ActivityAttributes {
    public struct ContentState: Codable, Hashable, Sendable {
        public var title: String
        public var subtitle: String
        public var eta: String
        public var progress: Double
    }
    public var orderName: String
}

private final class CaptureVideoCollector: AVCaptureVideoDataOutputSampleBufferDelegate, @unchecked Sendable {
    var receivedCount = 0
    var lastBytesCount = 0

    func captureOutput(
        _ output: AVCaptureOutput,
        didOutput sampleBuffer: CMSampleBuffer,
        from connection: AVCaptureConnection
    ) {
        _ = output
        _ = connection
        receivedCount += 1
        lastBytesCount = (try? sampleBuffer.dataBuffer?.dataBytes().count) ?? 0
    }
}

private final class CapturePhotoCollector: AVCapturePhotoCaptureDelegate, @unchecked Sendable {
    var capturedBytesCount = 0
    func photoOutput(_ output: AVCapturePhotoOutput, didFinishProcessingPhoto photo: AVCapturePhoto, error: Error?) {
        _ = output
        _ = error
        capturedBytesCount = photo.fileDataRepresentation()?.count ?? 0
    }
}

private final class CountBox: @unchecked Sendable {
    let lock = NSLock()
    var counts: [Int] = []
    func append(_ n: Int) {
        lock.lock()
        counts.append(n)
        lock.unlock()
    }
    var isEmpty: Bool {
        lock.lock()
        defer { lock.unlock() }
        return counts.isEmpty
    }
}

final class IosSurfacesParityTests: XCTestCase {
    override func tearDown() {
        OpenPeachLiveActivityRegistry.reset()
        OpenPeachCameraFeedBus.reset()
        OpenPeachSecureEnclaveRuntime.reset()
        super.tearDown()
    }

    func testActivityKitPublishesMinimalCompactExpandedSnapshots() async throws {
        let observed = CountBox()
        let token = OpenPeachLiveActivityRegistry.observe { snapshots in
            observed.append(snapshots.count)
        }
        defer { OpenPeachLiveActivityRegistry.removeObserver(token) }

        let activity = try Activity<DeliveryAttributes>.request(
            attributes: DeliveryAttributes(orderName: "Order #42"),
            contentState: .init(title: "Out for delivery", subtitle: "2 stops away", eta: "4m", progress: 0.65)
        )
        XCTAssertEqual(OpenPeachLiveActivityRegistry.activeSnapshots().count, 1)
        XCTAssertEqual(OpenPeachLiveActivityRegistry.activeSnapshots().first?.presentation, .compact)
        XCTAssertEqual(OpenPeachLiveActivityRegistry.activeSnapshots().first?.title, "Out for delivery")

        activity.setIslandPresentation(.expanded)
        XCTAssertEqual(OpenPeachLiveActivityRegistry.activeSnapshots().first?.presentation, .expanded)

        OpenPeachLiveActivityRegistry.setPresentation(.minimal, for: activity.id)
        XCTAssertEqual(OpenPeachLiveActivityRegistry.activeSnapshots().first?.presentation, .minimal)

        await activity.end(nil, dismissalPolicy: .immediate)
        XCTAssertEqual(OpenPeachLiveActivityRegistry.activeSnapshots().count, 0)
        XCTAssertFalse(observed.isEmpty)
    }

    func testAVCaptureSessionDeliversLiveCameraFramesToVideoOutputPreviewAndPhoto() throws {
        guard let camera = AVCaptureDevice.default(.builtInWideAngleCamera, for: .video, position: .back) else {
            XCTFail("Expected simulated back camera")
            return
        }
        let session = AVCaptureSession()
        session.beginConfiguration()
        let input = try AVCaptureDeviceInput(device: camera)
        XCTAssertTrue(session.canAddInput(input))
        session.addInput(input)

        let videoOut = AVCaptureVideoDataOutput()
        let collector = CaptureVideoCollector()
        videoOut.setSampleBufferDelegate(collector, queue: nil)
        session.addOutput(videoOut)

        let photoOut = AVCapturePhotoOutput()
        session.addOutput(photoOut)
        session.commitConfiguration()

        let previewLayer = AVCaptureVideoPreviewLayer(session: session)
        session.startRunning()
        XCTAssertTrue(previewLayer.isPreviewing)

        let frame = OpenPeachCameraFrame(
            width: 8,
            height: 8,
            timestampSeconds: 1.5,
            sourceLabel: "webcam-live",
            rgbaBytes: Data(repeating: 0xAB, count: 8 * 8 * 4)
        )
        OpenPeachCameraFeedBus.publishFrame(frame)

        XCTAssertEqual(collector.receivedCount, 1)
        XCTAssertEqual(collector.lastBytesCount, 256)
        XCTAssertEqual(previewLayer.latestFrame, frame)

        let photoCollector = CapturePhotoCollector()
        photoOut.capturePhoto(with: AVCapturePhotoSettings(), delegate: photoCollector)
        XCTAssertEqual(photoCollector.capturedBytesCount, 256)

        session.stopRunning()
        XCTAssertFalse(previewLayer.isPreviewing)
    }

    func testSecureEnclaveHostBridgeTogglesAvailability() {
        openpeach_set_secure_enclave(0)
        XCTAssertFalse(SecureEnclave.isAvailable)
        openpeach_set_secure_enclave(1)
        XCTAssertTrue(SecureEnclave.isAvailable)
        openpeach_set_secure_enclave(0)
        XCTAssertFalse(SecureEnclave.isAvailable)
    }
}
