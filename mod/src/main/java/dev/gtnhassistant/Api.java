package dev.gtnhassistant;

import com.google.gson.Gson;
import com.google.gson.GsonBuilder;
import com.google.gson.JsonObject;
import com.google.gson.JsonParser;
import com.sun.net.httpserver.HttpExchange;
import com.sun.net.httpserver.HttpServer;
import java.io.IOException;
import java.io.OutputStream;
import java.io.OutputStreamWriter;
import java.net.InetAddress;
import java.net.InetSocketAddress;
import java.nio.charset.StandardCharsets;
import java.nio.file.FileAlreadyExistsException;
import java.nio.file.Files;
import java.nio.file.Path;
import java.nio.file.StandardOpenOption;
import java.nio.file.attribute.PosixFilePermissions;
import java.security.MessageDigest;
import java.security.SecureRandom;
import java.util.HexFormat;
import java.util.concurrent.CompletableFuture;
import java.util.concurrent.ConcurrentLinkedQueue;
import java.util.concurrent.ExecutionException;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import java.util.concurrent.TimeUnit;
import java.util.concurrent.TimeoutException;
import java.util.concurrent.atomic.AtomicBoolean;
import org.apache.logging.log4j.Level;

/**
 * JSON over HTTP on 127.0.0.1, for callers with the token. A route runs on an HTTP thread, and hands anything that
 * touches live game state to the game's own thread with {@link #onGameThread}.
 */
public final class Api {
    private static final int MAX_BODY = 4 << 20;
    /** {@code disableHtmlEscaping} keeps quest text and item names readable. */
    private static final Gson GSON = new GsonBuilder().disableHtmlEscaping().create();

    public interface Route {
        /** What to answer, as anything Gson can write, or a {@link Stream}. */
        Object answer(JsonObject request) throws Exception;
    }

    /** An answer that's written while it's being made, on a thread of its own. */
    public interface Stream {
        void to(OutputStream out) throws IOException;
    }

    public interface Work<T> {
        T run() throws Exception;
    }

    /** A request that can't be answered, and why. */
    public static final class Refused extends Exception {
        final int status;

        public Refused(int status, String message) {
            super(message);
            this.status = status;
        }
    }

    private final HttpServer http;
    private final ExecutorService workers = Executors.newFixedThreadPool(4, task -> {
        var thread = new Thread(task, "GTNH Assistant API");
        thread.setDaemon(true);
        return thread;
    });
    private final ConcurrentLinkedQueue<Runnable> waiting = new ConcurrentLinkedQueue<>();
    private final byte[] authorization;

    public Api(int port, Path tokenFile) throws IOException {
        authorization = ("Bearer " + token(tokenFile)).getBytes(StandardCharsets.UTF_8);
        http = HttpServer.create(new InetSocketAddress(InetAddress.getByAddress(new byte[] {127, 0, 0, 1}), port), 16);
        http.setExecutor(workers);
    }

    /** Reads the token, making one only its owner can read when there is none. */
    private static String token(Path file) throws IOException {
        var bytes = new byte[32];
        new SecureRandom().nextBytes(bytes);
        try {
            if (Files.getFileStore(file.toAbsolutePath().getParent()).supportsFileAttributeView("posix")) {
                Files.createFile(
                        file, PosixFilePermissions.asFileAttribute(PosixFilePermissions.fromString("rw-------")));
            } else {
                Files.createFile(file);
            }
            Files.writeString(file, HexFormat.of().formatHex(bytes) + "\n", StandardOpenOption.TRUNCATE_EXISTING);
        } catch (FileAlreadyExistsException kept) {
            // Made on an earlier start.
        }
        String token = Files.readString(file).strip();
        if (token.length() < 32) throw new IOException("The token in " + file + " is too short");
        return token;
    }

    public void route(String path, Route route) {
        http.createContext(path, exchange -> {
            Stream stream = null;
            try {
                stream = handle(path, route, exchange);
            } finally {
                if (stream == null) exchange.close();
            }
            if (stream != null) start(stream, exchange);
        });
    }

    public void start() {
        http.start();
    }

    public void stop() {
        http.stop(0);
        workers.shutdownNow();
    }

    /** Runs work queued for the game's thread. The game calls this every tick. */
    public void tick() {
        // One slow read a tick keeps the game smooth.
        Runnable next = waiting.poll();
        if (next != null) next.run();
    }

    /** Either the work runs and this gives its answer, or this says it didn't run. */
    public <T> T onGameThread(Work<T> work) throws Exception {
        var result = new CompletableFuture<T>();
        var taken = new AtomicBoolean();
        waiting.add(() -> {
            if (!taken.compareAndSet(false, true)) return;
            try {
                result.complete(work.run());
            } catch (Throwable error) {
                result.completeExceptionally(error);
            }
        });
        try {
            try {
                return result.get(30, TimeUnit.SECONDS);
            } catch (TimeoutException late) {
                if (taken.compareAndSet(false, true))
                    throw new Refused(
                            504,
                            "The game didn't answer in 30 seconds, so nothing was done. It may be paused or loading.");
                return result.get();
            }
        } catch (ExecutionException failure) {
            if (failure.getCause() instanceof Exception cause) throw cause;
            throw failure;
        }
    }

    /** A long answer mustn't take a worker: what's writing it may need them to ask the game something. */
    private static void start(Stream stream, HttpExchange exchange) {
        var thread = new Thread(
                () -> {
                    try (exchange) {
                        exchange.getResponseHeaders().set("Content-Type", "application/x-ndjson; charset=utf-8");
                        exchange.sendResponseHeaders(200, 0);
                        try (var out = exchange.getResponseBody()) {
                            stream.to(out);
                        }
                    } catch (IOException gone) {
                        GtnhAssistant.log(Level.DEBUG, "The caller left before the answer was done", gone);
                    }
                },
                "GTNH Assistant stream");
        thread.setDaemon(true);
        thread.start();
    }

    /** @return what's still to be written, or null when it has been answered */
    private Stream handle(String path, Route route, HttpExchange exchange) throws IOException {
        String bearer = exchange.getRequestHeaders().getFirst("Authorization");
        if (bearer == null || !MessageDigest.isEqual(authorization, bearer.getBytes(StandardCharsets.UTF_8))) {
            send(exchange, 401, error("Missing or wrong token"));
            return null;
        }
        if (!exchange.getRequestURI().getPath().equals(path)) {
            send(exchange, 404, error("Unknown path"));
            return null;
        }
        byte[] body = exchange.getRequestBody().readNBytes(MAX_BODY + 1);
        if (body.length > MAX_BODY) {
            send(exchange, 413, error("Request too large"));
            return null;
        }
        Object answer;
        try {
            String text = new String(body, StandardCharsets.UTF_8);
            answer = route.answer(
                    text.isBlank()
                            ? new JsonObject()
                            : new JsonParser().parse(text).getAsJsonObject());
        } catch (Refused refused) {
            send(exchange, refused.status, error(refused.getMessage()));
            return null;
        } catch (Throwable failure) {
            GtnhAssistant.log(Level.ERROR, "A request failed on " + path, failure);
            send(exchange, 500, error(failure.toString()));
            return null;
        }
        if (answer instanceof Stream stream) return stream;
        send(exchange, 200, answer);
        return null;
    }

    /** An answer that takes a while. It gets a thread of its own, and says what went wrong as {@code error}. */
    public static Stream later(Work<Object> work) {
        return out -> {
            Object answer;
            try {
                answer = work.run();
            } catch (Exception failure) {
                answer = error(failure instanceof Refused ? failure.getMessage() : failure.toString());
            }
            out.write(GSON.toJson(answer).getBytes(StandardCharsets.UTF_8));
        };
    }

    private static JsonObject error(String message) {
        var out = new JsonObject();
        out.addProperty("error", message);
        return out;
    }

    private static void send(HttpExchange exchange, int status, Object answer) throws IOException {
        exchange.getResponseHeaders().set("Content-Type", "application/json; charset=utf-8");
        exchange.sendResponseHeaders(status, 0);
        try (var out = new OutputStreamWriter(exchange.getResponseBody(), StandardCharsets.UTF_8)) {
            GSON.toJson(answer, out);
        }
    }
}
