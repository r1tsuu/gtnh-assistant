package dev.gtnhassistant.server;

import com.google.gson.Gson;
import com.google.gson.JsonObject;
import dev.gtnhassistant.Api;
import dev.gtnhassistant.GtnhAssistant;
import java.io.IOException;
import java.io.OutputStream;
import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.nio.file.Path;
import org.apache.logging.log4j.Level;

/**
 * Answers the questions from the chat in the player's client. Each one starts {@code mcp/src/chat.ts}, which runs
 * Claude Code, and what it writes goes straight to the client. The server does this because launchers often keep the
 * client in a sandbox, without Bun or Claude Code.
 */
final class Chat {
    private static final Gson GSON = new Gson();

    private Chat() {}

    /** @param project this project's folder, empty when it isn't set */
    static Api.Stream answer(String project, JsonObject question) throws Api.Refused {
        Path script = Path.of(project, "mcp", "src", "chat.ts");
        if (project.isBlank() || !Files.isRegularFile(script)) {
            throw new Api.Refused(
                    503,
                    "Set folder in the server's config/gtnhassistant.cfg to the gtnh-assistant folder, then restart the server."
                            + (project.isBlank() ? "" : " There's no " + script + "."));
        }
        return out -> {
            Process process;
            try {
                process = new ProcessBuilder(bun(), script.toString())
                        .directory(Path.of(project).toFile())
                        .redirectErrorStream(true)
                        .start();
            } catch (IOException broken) {
                GtnhAssistant.log(Level.ERROR, "The chat's program didn't start", broken);
                var failed = new JsonObject();
                failed.addProperty("error", "The assistant didn't start. Is Bun installed? " + broken.getMessage());
                failed.addProperty("end", true);
                line(out, GSON.toJson(failed));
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

    private static void line(OutputStream out, String text) throws IOException {
        out.write((text + "\n").getBytes(StandardCharsets.UTF_8));
        out.flush();
    }

    /** The server may have been started without the shell's PATH, so this looks in Bun's own folder too. */
    private static String bun() {
        Path own = Path.of(System.getProperty("user.home"), ".bun", "bin", "bun");
        return Files.isExecutable(own) ? own.toString() : "bun";
    }
}
