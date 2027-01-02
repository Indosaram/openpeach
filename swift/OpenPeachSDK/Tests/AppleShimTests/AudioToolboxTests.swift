import Foundation
import Testing
@testable import AudioToolbox

@Suite("AudioToolbox system sound ID validation")
struct AudioToolboxTests {
    @Test("AudioServicesCreateSystemSoundID rejects a nil URL with paramErr")
    func nilURLRejected() {
        var id: SystemSoundID = 999
        #expect(AudioServicesCreateSystemSoundID(nil, &id) == paramErr)
    }

    @Test("AudioServicesCreateSystemSoundID rejects a remote URL with paramErr")
    func remoteURLRejected() throws {
        var id: SystemSoundID = 999
        #expect(AudioServicesCreateSystemSoundID(URL(string: "https://example.com/ping.wav"), &id) == paramErr)
    }

    @Test("AudioServicesCreateSystemSoundID allocates a nonzero ID for a local file URL")
    func localFileURLAccepted() throws {
        var id: SystemSoundID = 0
        #expect(AudioServicesCreateSystemSoundID(URL(fileURLWithPath: "/tmp/ping.wav"), &id) == AudioToolbox.noErr)
        #expect(id != 0)
    }
}
