/**
 * Runs an app's Swift tasks. The executor that Swift has for WASI runs them only while something
 * drains it, and waits for a `Task.sleep` by blocking the thread, which is the page's only one. So
 * the app brings its own, which hands both to OpenPeachSDK's run loop.
 */

/**
 * Puts the function below in the place of Swift's own, which makes the executors when an app first
 * needs one (`swift_createDefaultExecutorsOnce` in stdlib/public/Concurrency/ExecutorBridge.cpp).
 * Swift has no other way in for a `main` that isn't async, as SwiftUI's isn't.
 *
 * `--wrap` doesn't compare the two functions. Swift's has Swift's calling convention, which has two
 * more parameters in wasm, so ours must be declared by `@_silgen_name`: with `@_cdecl`, the caller
 * leaves both on the stack and the module is invalid.
 */
export const SWIFT_TASK_EXECUTOR_LINKER_ARGUMENT = '--wrap=swift_createDefaultExecutors';

/** Goes into a source file of the app's module. */
export const SWIFT_TASK_EXECUTOR = `@_spi(ExperimentalCustomExecutors) @_spi(ExperimentalScheduling) import _Concurrency
import OpenPeachCommit
import OpenPeachFoundation

/// Runs jobs in a block of the main run loop, as Dispatch does on iOS. The run loop asks for a frame
/// while it has a block or a timer, so a waiting task keeps the page's frames coming.
private final class OpenPeachTaskExecutor: MainExecutor, TaskExecutor, SchedulingExecutor, @unchecked Sendable {
    static let shared = OpenPeachTaskExecutor()

    private var jobs: [UnownedJob] = []
    private var isScheduled = false

    var isMainExecutor: Bool { true }

    /// There is one thread, so whoever asks is on it.
    func checkIsolated() {}

    func enqueue(_ job: consuming ExecutorJob) {
        jobs.append(UnownedJob(job))
        guard !isScheduled else { return }
        isScheduled = true
        OpenPeachRunLoop.main.perform { self.runJobs() }
    }

    func enqueue<C: Clock>(
        _ job: consuming ExecutorJob, after delay: C.Duration, tolerance: C.Duration?, clock: C
    ) {
        // Swift sleeps by its own two clocks. Any other clock is built on them.
        guard let delay = delay as? Duration else { fatalError("\\(C.self) can't wake a task") }
        let (seconds, attoseconds) = delay.components
        let job = UnownedJob(job)
        OpenPeachRunLoop.main.perform(at: OpenPeachRunLoop.main.currentTime + Double(seconds) + Double(attoseconds) * 1e-18) {
            self.enqueue(ExecutorJob(job))
        }
    }

    func enqueue<C: Clock>(
        _ job: consuming ExecutorJob, at instant: C.Instant, tolerance: C.Duration?, clock: C
    ) {
        enqueue(job, after: clock.now.duration(to: instant), tolerance: tolerance, clock: clock)
    }

    /// Runs what is ready, and what that makes ready, until a frame's time is over.
    private func runJobs() {
        var frame = op_frame_clock_t()
        _ = op_frame_clock(&frame)
        let end = ContinuousClock.now + .seconds(frame.duration)
        repeat {
            let ready = jobs
            jobs = []
            for job in ready { job.runSynchronously(on: asUnownedSerialExecutor()) }
        } while !jobs.isEmpty && ContinuousClock.now < end
        isScheduled = !jobs.isEmpty
        if isScheduled { OpenPeachRunLoop.main.perform { self.runJobs() } }
    }

    func run() throws { fatalError("The page runs the loop") }
    func stop() {}
}

private enum OpenPeachTaskExecutors: ExecutorFactory {
    static var mainExecutor: any MainExecutor { OpenPeachTaskExecutor.shared }
    static var defaultExecutor: any TaskExecutor { OpenPeachTaskExecutor.shared }
}

@_silgen_name("__wrap_swift_createDefaultExecutors")
public func openPeachCreateExecutors() {
    _createExecutors(factory: OpenPeachTaskExecutors.self)
}
`;
