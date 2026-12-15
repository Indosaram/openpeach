import Foundation

/// Clean-room Swift compiler macro plugin executable for OpenPeach.
/// Implements Swift's length-prefixed JSON macro plugin protocol so unmodified
/// SwiftUI `#Preview { ... }` declarations compile cleanly against OpenPeachSwiftUI.

private func readExact(_ count: Int) -> Data? {
    var buffer = Data()
    buffer.reserveCapacity(count)
    while buffer.count < count {
        let chunk = FileHandle.standardInput.readData(ofLength: count - buffer.count)
        if chunk.isEmpty {
            return nil
        }
        buffer.append(chunk)
    }
    return buffer
}

private func writeMessage(_ obj: [String: Any]) {
    guard let data = try? JSONSerialization.data(withJSONObject: obj, options: []) else {
        return
    }
    var length = UInt64(data.count).littleEndian
    let header = Data(bytes: &length, count: MemoryLayout<UInt64>.size)
    FileHandle.standardOutput.write(header)
    FileHandle.standardOutput.write(data)
}

while let header = readExact(8) {
    let length = header.withUnsafeBytes { ptr -> UInt64 in
        UInt64(littleEndian: ptr.load(as: UInt64.self))
    }
    guard let payload = readExact(Int(length)) else {
        break
    }
    guard let json = (try? JSONSerialization.jsonObject(with: payload)) as? [String: Any] else {
        continue
    }

    if json["getCapability"] != nil {
        writeMessage([
            "getCapabilityResult": [
                "capability": [
                    "protocolVersion": 1
                ]
            ]
        ])
    } else if json["expandFreestandingMacro"] != nil {
        writeMessage([
            "expandMacroResult": [
                "expandedSource": "",
                "diagnostics": []
            ]
        ])
    } else if json["expandAttachedMacro"] != nil {
        writeMessage([
            "expandMacroResult": [
                "expandedSource": "",
                "diagnostics": []
            ]
        ])
    } else {
        writeMessage([
            "expandMacroResult": [
                "expandedSource": "",
                "diagnostics": []
            ]
        ])
    }
}
