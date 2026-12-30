package openpeach.androidhost;

import java.io.IOException;
import java.io.RandomAccessFile;

/** The device's clock where it isn't this computer's. native/device_clock.c moves the process's wall clock by this file. */
public final class DeviceClock {
    private static long ahead;

    private DeviceClock() {}

    /** Milliseconds the device's clock is ahead of this computer's. */
    public static long ahead() {
        return ahead;
    }

    static void set(long millis) throws IOException {
        try (RandomAccessFile file = new RandomAccessFile(System.getProperty("openpeach.clock"), "rw")) {
            long moved = Long.reverseBytes(file.readLong()) / 1_000_000 + millis - System.currentTimeMillis();
            file.seek(0);
            file.writeLong(Long.reverseBytes(moved * 1_000_000));
            ahead = moved;
        }
    }
}
