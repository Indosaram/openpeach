package openpeach.androidhost.webview;

import android.util.Log;
import java.io.BufferedReader;
import java.io.ByteArrayOutputStream;
import java.io.File;
import java.io.FileInputStream;
import java.io.IOException;
import java.io.InputStream;
import java.io.InputStreamReader;
import java.io.OutputStream;
import java.net.ConnectException;
import java.net.InetAddress;
import java.net.InetSocketAddress;
import java.net.NetworkInterface;
import java.net.ServerSocket;
import java.net.Socket;
import java.net.URI;
import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.util.ArrayList;
import java.util.List;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;

/**
 * The only way out for WebView content. A phone's pages can't see this computer, so an address of this computer is
 * answered only when the app itself listens there, which is what localhost means on a phone; OpenPeach's own server
 * and everything else that runs here stays out of reach. It also applies androidx.webkit's proxy override.
 */
final class NetworkGate {
    private static final int CONNECT_MS = 30_000;
    private static final int MAX_HEAD = 1 << 18;
    private static NetworkGate only;

    private final ServerSocket door;
    private final ExecutorService threads = Executors.newCachedThreadPool(task -> {
        Thread thread = new Thread(task, "openpeach-gate");
        thread.setDaemon(true);
        return thread;
    });
    private volatile Rules rules;

    /** What ProxyController.setProxyOverride asked for. */
    static final class Rules {
        final String[][] proxies;
        final String[] bypass;
        final boolean reversed;

        Rules(String[][] proxies, String[] bypass, boolean reversed) {
            this.proxies = proxies;
            this.bypass = bypass;
            this.reversed = reversed;
        }
    }

    static synchronized NetworkGate get() {
        if (only == null) only = new NetworkGate();
        return only;
    }

    private NetworkGate() {
        try {
            door = new ServerSocket(0, 0, InetAddress.getByName("127.0.0.1"));
        } catch (IOException failed) {
            throw new IllegalStateException(failed);
        }
        threads.execute(() -> {
            while (true) {
                try {
                    Socket client = door.accept();
                    threads.execute(() -> serve(client));
                } catch (IOException closed) {
                    Log.e(StandIn.LOG, "The network gate closed", closed);
                    return;
                }
            }
        });
    }

    int port() {
        return door.getLocalPort();
    }

    void use(Rules wanted) {
        rules = wanted;
    }

    private void serve(Socket client) {
        try (Socket in = client) {
            byte[] head = head(in.getInputStream());
            String[] first = new String(head, StandardCharsets.ISO_8859_1).split("\r\n", 2)[0].split(" ");
            if (first.length != 3) return;
            boolean tunnel = first[0].equals("CONNECT");
            URI target = URI.create(tunnel ? "https://" + first[1] : first[1]);
            int port = target.getPort() > 0 ? target.getPort() : 80;
            String host = target.getHost().replaceAll("^\\[|\\]$", "");
            Socket out;
            byte[] opening;
            try {
                String proxy = proxyFor(tunnel ? "https" : "http", host);
                if (proxy == null) {
                    out = dial(host, port);
                    opening = tunnel ? new byte[0] : direct(head, target);
                } else {
                    URI via = URI.create(proxy.contains("://") ? proxy : "http://" + proxy);
                    if (!"http".equals(via.getScheme())) throw new ConnectException("no " + via.getScheme() + " proxies here");
                    out = dial(via.getHost(), via.getPort() > 0 ? via.getPort() : 80);
                    opening = head;
                    tunnel = false;
                }
            } catch (IOException refused) {
                in.getOutputStream().write("HTTP/1.1 502 Bad Gateway\r\nContent-Length: 0\r\nConnection: close\r\n\r\n".getBytes(StandardCharsets.US_ASCII));
                return;
            }
            try (Socket there = out) {
                if (tunnel) in.getOutputStream().write("HTTP/1.1 200 Connection established\r\n\r\n".getBytes(StandardCharsets.US_ASCII));
                there.getOutputStream().write(opening);
                threads.execute(() -> copy(in, there));
                copy(there, in);
            }
        } catch (IOException | RuntimeException failed) {
            Log.d(StandIn.LOG, "A page's connection ended: " + failed);
        }
    }

    private static byte[] head(InputStream from) throws IOException {
        ByteArrayOutputStream head = new ByteArrayOutputStream();
        int last = 0;
        for (int letter; last != 0x0d0a0d0a && (letter = from.read()) >= 0; ) {
            head.write(letter);
            last = last << 8 | letter;
            if (head.size() > MAX_HEAD) throw new IOException("a request's head is too long");
        }
        return head.toByteArray();
    }

    /** The request as its own server expects it, closing after the answer so that the next one is judged again. */
    private static byte[] direct(byte[] head, URI target) {
        String path = (target.getRawPath().isEmpty() ? "/" : target.getRawPath()) + (target.getRawQuery() == null ? "" : "?" + target.getRawQuery());
        StringBuilder rewritten = new StringBuilder();
        for (String line : new String(head, StandardCharsets.ISO_8859_1).split("\r\n")) {
            if (rewritten.length() == 0) {
                String[] words = line.split(" ");
                rewritten.append(words[0]).append(' ').append(path).append(' ').append(words[2]).append("\r\nConnection: close\r\n");
            } else if (!line.toLowerCase().startsWith("proxy-") && !line.toLowerCase().startsWith("connection:")) {
                rewritten.append(line).append("\r\n");
            }
        }
        return rewritten.append("\r\n").toString().getBytes(StandardCharsets.ISO_8859_1);
    }

    private static void copy(Socket from, Socket to) {
        try {
            InputStream in = from.getInputStream();
            OutputStream out = to.getOutputStream();
            byte[] chunk = new byte[1 << 16];
            for (int count; (count = in.read(chunk)) >= 0; ) out.write(chunk, 0, count);
            to.shutdownOutput();
        } catch (IOException ended) {
            // Either side may hang up first; closing both is all that's left to do.
            try {
                to.close();
            } catch (IOException closed) {
                Log.d(StandIn.LOG, "A page's connection was already closed: " + closed);
            }
        }
    }

    /** The proxy a request goes through, or null to go straight there. ProxyConfig describes both rule lists. */
    private String proxyFor(String scheme, String host) {
        Rules wanted = rules;
        if (wanted == null) return null;
        boolean implicit = host.equals("localhost") || host.endsWith(".localhost") || host.startsWith("127.") || host.equals("::1")
            || host.startsWith("169.254.");
        boolean listed = false;
        for (String rule : wanted.bypass) {
            if (rule.equals("<-loopback>")) implicit = false;
            else if (rule.equals("<local>")) listed |= !host.contains(".");
            else listed |= host.matches(rule.replaceFirst("^[a-z]+://", "").replace(".", "\\.").replace("*", ".*"));
        }
        if (implicit || listed != wanted.reversed) return null;
        for (String[] rule : wanted.proxies) {
            if (rule[0].equals("*") || rule[0].equals(scheme)) return rule[1].startsWith("direct:") ? null : rule[1];
        }
        return null;
    }

    private static Socket dial(String host, int port) throws IOException {
        IOException refused = new ConnectException("no address for " + host);
        for (InetAddress address : InetAddress.getAllByName(host)) {
            boolean here = address.isLoopbackAddress() || address.isAnyLocalAddress() || NetworkInterface.getByInetAddress(address) != null;
            if (here && !appListensOn(port)) {
                throw new ConnectException("the app doesn't listen on " + port);
            }
            Socket socket = new Socket();
            try {
                socket.connect(new InetSocketAddress(address, port), CONNECT_MS);
                return socket;
            } catch (IOException failed) {
                socket.close();
                refused = failed;
            }
        }
        throw refused;
    }

    /** True when this process, the app, holds a listening socket on the port. */
    private static boolean appListensOn(int port) throws IOException {
        File ownFiles = new File("/proc/self/fd");
        if (ownFiles.isDirectory()) {
            List<String> sockets = new ArrayList<>();
            for (String table : new String[] {"/proc/net/tcp", "/proc/net/tcp6"}) {
                if (!new File(table).exists()) continue;
                for (String line : lines(new FileInputStream(table))) {
                    String[] columns = line.trim().split("\\s+");
                    // proc(5): local_address is hex address:port, state 0A is TCP_LISTEN and the tenth column is the inode.
                    if (columns.length > 9 && columns[3].equals("0A") && columns[1].endsWith(String.format(":%04X", port))) {
                        sockets.add("socket:[" + columns[9] + "]");
                    }
                }
            }
            for (File file : ownFiles.listFiles()) {
                if (Files.isSymbolicLink(file.toPath()) && sockets.contains(Files.readSymbolicLink(file.toPath()).toString())) return true;
            }
            return false;
        }
        Process lsof = new ProcessBuilder("lsof", "-nP", "-a", "-p", pid(), "-iTCP:" + port, "-sTCP:LISTEN", "-t").start();
        return !lines(lsof.getInputStream()).isEmpty();
    }

    private static List<String> lines(InputStream from) throws IOException {
        List<String> all = new ArrayList<>();
        try (BufferedReader in = new BufferedReader(new InputStreamReader(from, StandardCharsets.UTF_8))) {
            for (String line; (line = in.readLine()) != null; ) all.add(line);
        }
        return all;
    }

    /** ProcessHandle isn't in the Android SDK this is compiled against, and android.os.Process has Robolectric's number. */
    private static String pid() {
        try {
            Class<?> handle = Class.forName("java.lang.ProcessHandle");
            return String.valueOf(handle.getMethod("pid").invoke(handle.getMethod("current").invoke(null)));
        } catch (ReflectiveOperationException impossible) {
            throw new IllegalStateException(impossible);
        }
    }
}
