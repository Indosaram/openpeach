package openpeach.androidhost;

import java.io.PrintStream;
import org.junit.runner.JUnitCore;
import org.junit.runner.Result;
import org.junit.runner.notification.Failure;

/** The process entry: keeps stdout for the protocol, sends everything else to stderr and enters the sandbox. */
public final class HostMain {
    private static final String PROTOCOL = "openpeach.protocol";

    private HostMain() {}

    static PrintStream protocol() {
        return (PrintStream) System.getProperties().get(PROTOCOL);
    }

    public static void main(String[] args) {
        // The sandbox loads its own copy of this class, so the stream is handed over in the shared system properties.
        System.getProperties().put(PROTOCOL, System.out);
        System.setOut(System.err);
        Result result = JUnitCore.runClasses(OpenPeachAndroidHost.class);
        for (Failure failure : result.getFailures()) System.err.println(failure.getTrace());
        // An app's own threads (its native library's too) must not keep the process alive.
        Runtime.getRuntime().halt(result.wasSuccessful() ? 0 : 1);
    }
}
