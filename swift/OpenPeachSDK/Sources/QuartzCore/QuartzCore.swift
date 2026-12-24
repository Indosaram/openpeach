// OpenPeach clean-room QuartzCore (plan: .omo/plans/architecture-switch.md, track T2).
@_exported import CoreGraphics
internal import OpenPeachCommit

public typealias CFTimeInterval = Double

/// Monotonic host clock in seconds (backed by `op_clock_now` host import).
public func CACurrentMediaTime() -> CFTimeInterval {
    op_clock_now()
}

public enum _OpenPeachQuartzCore {
    public static let commitFormatVersion = (UInt16(OP_COMMIT_VERSION_MAJOR), UInt16(OP_COMMIT_VERSION_MINOR))
}
