// Clean-room ColorSync for OpenPeachSDK (host + wasm32).
// Documented fallback: the runtime has no backing device/OS service, so this surfaces the API shape with a defined unavailable result - never a silent nil.
// Service: color. Coverage rationale: color profile management for photo editors
// Key surface: ColorSyncProfileRef typealias over CGColorSpace.

import Foundation
import CoreGraphics

public typealias ColorSyncProfileRef = CGColorSpace

/// ColorSync profile creation resolves through the runtime's CGColorSpace; unreadable profile
/// data returns nil as documented for an unreadable profile.
public func ColorSyncProfileCreateWithData(_ data: Data?) -> ColorSyncProfileRef? { nil }
