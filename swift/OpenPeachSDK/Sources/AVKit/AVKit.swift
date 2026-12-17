import Foundation
import SwiftUI
import UIKit
#if os(WASI)
import WASILibc
#endif

// MARK: - CMTime

public struct CMTime: Equatable, Hashable, Comparable, Sendable {
    public let value: Int64
    public let timescale: Int32

    public static let zero = CMTime(value: 0, timescale: 600)

    public init(value: Int64, timescale: Int32) {
        self.value = value
        self.timescale = timescale > 0 ? timescale : 600
    }

    public init(seconds: Double, preferredTimescale: Int32 = 600) {
        let scale = preferredTimescale > 0 ? preferredTimescale : 600
        let safeSeconds = seconds.isFinite ? max(0.0, seconds) : 0.0
        self.timescale = scale
        self.value = Int64((safeSeconds * Double(scale)).rounded())
    }

    public var seconds: Double {
        guard timescale > 0 else { return 0.0 }
        return Double(value) / Double(timescale)
    }

    public static func < (lhs: CMTime, rhs: CMTime) -> Bool {
        lhs.seconds < rhs.seconds
    }
}

// MARK: - AVPlayer Status & Host Bridge

public enum AVPlayerStatus: Int, Equatable, Sendable {
    case unknown = 0
    case readyToPlay = 1
    case failed = 2

    public var wireName: String {
        switch self {
        case .unknown: return "unknown"
        case .readyToPlay: return "ready"
        case .failed: return "failed"
        }
    }
}

public enum AVPlayerTimeControlStatus: Int, Equatable, Sendable {
    case paused = 0
    case waitingToPlayAtSpecifiedRate = 1
    case playing = 2
}

private enum AVKitHostBridge {
    static func sendVideoCommand(_ payload: [String: Any]) {
        #if os(WASI)
        guard let reqData = try? JSONSerialization.data(withJSONObject: payload, options: []) else {
            return
        }
        let hostPath = "/.openpeach_host/video_cmd"
        let fd = hostPath.withCString { cPath in
            WASILibc.open(cPath, WASILibc.O_RDWR)
        }
        guard fd >= 0 else { return }
        defer { _ = WASILibc.close(fd) }

        _ = reqData.withUnsafeBytes { rawBuf in
            guard let base = rawBuf.baseAddress else { return }
            var total = 0
            while total < reqData.count {
                let n = WASILibc.write(fd, base.advanced(by: total), reqData.count - total)
                if n <= 0 { break }
                total += n
            }
        }
        #else
        _ = payload
        #endif
    }
}

// MARK: - AVPlayer

public final class AVPlayer: @unchecked Sendable {
    public let url: URL?
    public let urlString: String
    public private(set) var status: AVPlayerStatus
    public private(set) var errorMessage: String?
    public private(set) var isPlaying: Bool = false
    public private(set) var rate: Float = 0.0
    public private(set) var timeControlStatus: AVPlayerTimeControlStatus = .paused
    public private(set) var currentTimeSeconds: Double = 0.0
    public var durationSeconds: Double
    public var isMuted: Bool = false
    public var volume: Float = 1.0

    public init(url: URL, durationSeconds: Double = 120.0) {
        self.urlString = url.absoluteString
        if AVPlayer.isValidMediaURL(url) {
            self.url = url
            self.status = .readyToPlay
            self.errorMessage = nil
            self.durationSeconds = durationSeconds.isFinite && durationSeconds > 0 ? durationSeconds : 120.0
        } else {
            self.url = nil
            self.status = .failed
            self.errorMessage = "Invalid media URL: \(url.absoluteString)"
            self.durationSeconds = 0.0
        }
    }

    public convenience init(urlString: String, durationSeconds: Double = 120.0) {
        let trimmed = urlString.trimmingCharacters(in: .whitespacesAndNewlines)
        if let parsed = URL(string: trimmed), AVPlayer.isValidMediaURL(parsed) {
            self.init(url: parsed, durationSeconds: durationSeconds)
        } else {
            self.init(invalidURLString: trimmed)
        }
    }

    private init(invalidURLString: String) {
        self.url = nil
        self.urlString = invalidURLString
        self.status = .failed
        self.errorMessage = invalidURLString.isEmpty
            ? "Empty media URL"
            : "Invalid media URL: \(invalidURLString)"
        self.durationSeconds = 0.0
    }

    public static func isValidMediaURL(_ url: URL) -> Bool {
        guard let scheme = url.scheme?.lowercased() else { return false }
        switch scheme {
        case "http", "https":
            guard let host = url.host, !host.isEmpty else { return false }
            return !url.absoluteString.contains(" ")
        case "file", "data", "blob", "asset":
            return !url.absoluteString.isEmpty
        default:
            return false
        }
    }

    public func play() {
        guard status == .readyToPlay else {
            isPlaying = false
            rate = 0.0
            timeControlStatus = .paused
            emitHostState(op: "error")
            return
        }
        isPlaying = true
        rate = 1.0
        timeControlStatus = .playing
        emitHostState(op: "play")
    }

    public func pause() {
        isPlaying = false
        rate = 0.0
        timeControlStatus = .paused
        emitHostState(op: "pause")
    }

    public func seek(to time: CMTime) {
        seek(to: time.seconds)
    }

    public func seek(to seconds: Double) {
        guard status == .readyToPlay else { return }
        guard seconds.isFinite else { return }
        let clamped = min(max(0.0, seconds), max(0.0, durationSeconds))
        currentTimeSeconds = clamped
        emitHostState(op: "seek")
    }

    public func currentTime() -> CMTime {
        CMTime(seconds: currentTimeSeconds, preferredTimescale: 600)
    }

    private func emitHostState(op: String) {
        AVKitHostBridge.sendVideoCommand([
            "op": op,
            "url": urlString,
            "status": status.wireName,
            "error": errorMessage ?? "",
            "isLoaded": status == .readyToPlay,
            "isPlaying": isPlaying,
            "rate": Double(rate),
            "positionMs": Int((currentTimeSeconds * 1000.0).rounded()),
            "durationMs": Int((durationSeconds * 1000.0).rounded()),
            "isMuted": isMuted,
            "volume": Double(volume),
        ])
    }
}

// MARK: - VideoPlayer View (SwiftUI hosted on UIKit)

public struct VideoPlayer<VideoOverlay: View>: View {
    public let player: AVPlayer?
    private let videoOverlay: VideoOverlay?

    public init(player: AVPlayer?, @ViewBuilder videoOverlay: () -> VideoOverlay) {
        self.player = player
        self.videoOverlay = videoOverlay()
    }

    public init(player: AVPlayer?) where VideoOverlay == EmptyView {
        self.player = player
        self.videoOverlay = nil
    }

    public var body: some View {
        ZStack(alignment: .center) {
            Color.black
            VStack(spacing: 8) {
                Text(player?.urlString ?? "Video")
                    .font(.caption)
                    .foregroundColor(.white)
                if let player {
                    Button(player.isPlaying ? "Pause" : "Play") {
                        if player.isPlaying {
                            player.pause()
                        } else {
                            player.play()
                        }
                    }
                    .foregroundColor(.white)
                }
            }
            if let videoOverlay {
                videoOverlay
            }
        }
    }
}
