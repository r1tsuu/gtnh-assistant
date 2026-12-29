package dev.gtnhassistant.server;

import com.google.gson.Gson;
import com.google.gson.JsonArray;
import com.google.gson.JsonObject;
import dev.gtnhassistant.Api;
import dev.gtnhassistant.GtnhAssistant;
import java.io.IOException;
import java.io.OutputStream;
import java.nio.charset.StandardCharsets;
import java.nio.file.Path;
import org.apache.logging.log4j.Level;

/**
 * Answers the questions from the chat in the player's client. Each one starts {@code mcp/src/chat.ts}, which runs
 * Claude Code, and what it writes goes straight to the client. The server does this because launchers often keep the
 * client in a sandbox, without Bun or Claude Code.
 */
final class Chat {
    private static final Gson GSON = new Gson();

    private final Api api;
    private final String checkout;
    private final Path server;
    private final int port;

    /**
     * @param checkout this project's folder, empty to use the program in the jar
     * @param server the server's folder
     */
    Chat(Api api, String checkout, Path server, int port) {
        this.api = api;
        this.checkout = checkout;
        this.server = server;
        this.port = port;
    }

    /** @param question what the client sends, along with its own {@code player}, {@code port} and {@code folder} */
    Api.Stream answer(JsonObject question) {
        question.add("game", game(question));
        return out -> {
            Process process;
            try {
                if (!isSetup(question) && Program.isMissing(checkout, server)) {
                    line(out, "{\"account\":{\"installed\":false,\"signedIn\":false}}");
                    failed(out, "The assistant isn't set up yet. You can do that in the settings.");
                    return;
                }
                var program = Program.ready(checkout, server, new Program.Progress() {
                    @Override
                    public void doing(String what) throws IOException {
                        line(out, GSON.toJson(Chat.doing(what)));
                    }

                    @Override
                    public void downloaded(long done, long total) throws IOException {
                        line(out, "{\"progress\":{\"done\":" + done + ",\"total\":" + total + "}}");
                    }
                });
                process = new ProcessBuilder(
                                program.bun(),
                                program.folder().resolve("mcp/src/chat.ts").toString())
                        .directory(program.folder().toFile())
                        .redirectErrorStream(true)
                        .start();
            } catch (Api.Refused refused) {
                failed(out, refused.getMessage());
                return;
            } catch (IOException broken) {
                GtnhAssistant.log(Level.ERROR, "The chat's program didn't start", broken);
                failed(out, "The assistant didn't start. The server's log has more. " + broken.getMessage());
                return;
            }
            // Its stdin stays open: the program stops when that closes, so it never outlives the server.
            try (var in = process.getOutputStream();
                    var lines = process.inputReader(StandardCharsets.UTF_8)) {
                line(in, GSON.toJson(question));
                // It writes an empty line every second, so this soon fails when the client is gone.
                for (String line = lines.readLine(); line != null; line = lines.readLine()) line(out, line);
            } finally {
                process.destroy();
            }
        };
    }

    /** Whether it's the button in the settings. Nothing else is worth a download. */
    private static boolean isSetup(JsonObject question) {
        return question.has("account")
                && "sign in".equals(question.get("account").getAsString());
    }

    /** Where both halves are and who asks, so that nobody has to write it in a config. */
    private JsonObject game(JsonObject question) {
        var out = new JsonObject();
        out.add("server", half(server.toString(), port));
        if (question.has("folder") && question.has("port"))
            out.add(
                    "client",
                    half(
                            question.get("folder").getAsString(),
                            question.get("port").getAsInt()));
        if (question.has("player")) {
            var named = new JsonObject();
            named.add("name", question.get("player"));
            try {
                out.add("player", api.onGameThread(() -> World.identity(named)));
            } catch (Exception elsewhere) {
                // They ask from the menu, or from another server.
                GtnhAssistant.LOG.debug("Whoever asks isn't on this server");
            }
        }
        return out;
    }

    private static JsonObject half(String dir, int port) {
        var out = new JsonObject();
        out.addProperty("dir", dir);
        out.addProperty("port", port);
        return out;
    }

    /** What the client shows until the program has something to say. */
    private static JsonObject doing(String what) {
        var step = new JsonObject();
        step.addProperty("text", what);
        step.addProperty("since", System.currentTimeMillis());
        var steps = new JsonArray();
        steps.add(step);
        var part = new JsonObject();
        part.addProperty("at", 0);
        part.addProperty("kind", "tool");
        part.addProperty("text", what);
        part.add("steps", steps);
        var parts = new JsonArray();
        parts.add(part);
        var out = new JsonObject();
        out.addProperty("size", 1);
        out.add("parts", parts);
        return out;
    }

    private static void failed(OutputStream out, String why) throws IOException {
        var end = new JsonObject();
        end.addProperty("error", why);
        end.addProperty("end", true);
        line(out, GSON.toJson(end));
    }

    private static void line(OutputStream out, String text) throws IOException {
        out.write((text + "\n").getBytes(StandardCharsets.UTF_8));
        out.flush();
    }
}
