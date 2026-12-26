package dev.gtnhassistant;

import com.google.gson.Gson;
import com.google.gson.GsonBuilder;
import com.google.gson.JsonObject;
import com.google.gson.JsonParser;
import com.sun.net.httpserver.HttpExchange;
import com.sun.net.httpserver.HttpServer;
import java.io.IOException;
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

/**
 * JSON over HTTP on 127.0.0.1, for callers with the token. A route runs on an HTTP thread, and hands anything that
 * touches live game state to the game's own thread with {@link #onGameThread}.
 */
public final class Api {
    private static final int MAX_BODY = 4 << 20;
    /** {@code disableHtmlEscaping} keeps quest text and item names readable. */
    private static final Gson GSON = new GsonBuilder().disableHtmlEscaping().create();

    public interface Route {
        /** What to answer, as anything Gson can write. */
        Object answer(JsonObject request) throws Exception;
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
                Files.createFile(file, PosixFilePermissions.asFileAttribute(PosixFilePermissions.fromString("rw-------")));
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
        http.createContext(path, exchange -> handle(path, route, exchange));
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

    public <T> T onGameThread(Work<T> work) throws Exception {
        var result = new CompletableFuture<T>();
        waiting.add(() -> {
            if (result.isDone()) return;
            try {
                result.complete(work.run());
            } catch (Throwable error) {
                result.completeExceptionally(error);
            }
        });
        try {
            return result.get(30, TimeUnit.SECONDS);
        } catch (TimeoutException late) {
            result.cancel(false);
            throw new Refused(504, "The game didn't answer in 30 seconds. It may be paused or loading.");
        } catch (ExecutionException failure) {
            if (failure.getCause() instanceof Exception cause) throw cause;
            throw failure;
        }
    }

    private void handle(String path, Route route, HttpExchange exchange) throws IOException {
        try (exchange) {
            String bearer = exchange.getRequestHeaders().getFirst("Authorization");
            if (bearer == null || !MessageDigest.isEqual(authorization, bearer.getBytes(StandardCharsets.UTF_8))) {
                send(exchange, 401, error("Missing or wrong token"));
                return;
            }
            if (!exchange.getRequestURI().getPath().equals(path)) {
                send(exchange, 404, error("Unknown path"));
                return;
            }
            byte[] body = exchange.getRequestBody().readNBytes(MAX_BODY + 1);
            if (body.length > MAX_BODY) {
                send(exchange, 413, error("Request too large"));
                return;
            }
            Object answer;
            try {
                String text = new String(body, StandardCharsets.UTF_8);
                answer = route.answer(text.isBlank() ? new JsonObject() : new JsonParser().parse(text).getAsJsonObject());
            } catch (Refused refused) {
                send(exchange, refused.status, error(refused.getMessage()));
                return;
            } catch (Throwable failure) {
                GtnhAssistant.LOG.error("A request failed on " + path, failure);
                send(exchange, 500, error(failure.toString()));
                return;
            }
            send(exchange, 200, answer);
        }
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
