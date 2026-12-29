package dev.gtnhassistant.server;

import dev.gtnhassistant.Api;
import dev.gtnhassistant.GtnhAssistant;
import java.io.ByteArrayInputStream;
import java.io.ByteArrayOutputStream;
import java.io.IOException;
import java.io.InputStream;
import java.net.URI;
import java.net.http.HttpClient;
import java.net.http.HttpRequest;
import java.net.http.HttpResponse;
import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.nio.file.Path;
import java.nio.file.StandardCopyOption;
import java.security.MessageDigest;
import java.security.NoSuchAlgorithmException;
import java.time.Duration;
import java.util.HexFormat;
import java.util.LinkedHashSet;
import java.util.List;
import java.util.Map;
import java.util.concurrent.TimeUnit;
import java.util.regex.Pattern;
import java.util.zip.ZipInputStream;

/**
 * The program that answers the chat, and Bun to run it with. It's in this jar, and gets unpacked into
 * {@code gtnh-assistant} in the server's folder, or in the client's for a singleplayer world. With {@code folder} set in the config, it's a checkout instead.
 */
final class Program {
    private static final String BUN = "1.4.5", FOLDER = "gtnh-assistant", UNFINISHED = "unfinished";
    /** SHA-256 of each system's download, as Bun publishes them. The baseline ones run on any processor. */
    private static final Map<String, String> BUNS = Map.of(
            "linux-x64-baseline", "dcb23a18a1c2fff12d57bcef696dbbb42eb67fde29f43816ecb595459a24c463",
            "linux-aarch64", "18656a3bf0ea5641f5796ae4213b75255579a70a0fded2f337933785568cdf84",
            "darwin-x64-baseline", "fb0121739a7e80e7511b6bfe4d2116422b48ba18a013acadef0c425348e95891",
            "darwin-aarch64", "b5d6bc2e13caf14e57c89661e89efd073ff16165b41bfe43882616410609cd10",
            "windows-x64-baseline", "3c081c73865e7a3453a9d514cc2ba3d699880621bcf67bb17241ff5194cb1d4b",
            "windows-aarch64", "41f57d49c3c6811888d9633c569e40b4eb1f7e92b5e5336e3abd3af03187d77a");

    private static final boolean IS_WINDOWS = System.getProperty("os.name").startsWith("Windows");
    private static final String BUN_FILE = IS_WINDOWS ? "bun.exe" : "bun";

    private static final Pattern NEW_ENOUGH = Pattern.compile("1\\.([4-9]|\\d{2,})\\..*|[2-9]\\..*");

    /** Told what's downloaded or unpacked now. */
    interface Progress {
        void doing(String what) throws IOException;

        /** How far that is, in bytes. */
        void downloaded(long done, long total) throws IOException;
    }

    /** Where {@code mcp/src/chat.ts} is, and the Bun that runs it. */
    record Ready(Path folder, String bun) {}

    private Program() {}

    /** Whether it was never set up here. The player says when that happens, and an update after it goes by itself. */
    static synchronized boolean isMissing(String checkout, Path server) throws IOException {
        if (!checkout.isBlank()) return findBun(Path.of(checkout)) == null;
        Path marker = marker(server.resolve(FOLDER));
        return !Files.isRegularFile(marker) || Files.readString(marker).equals(UNFINISHED);
    }

    /** Says which version is unpacked, once all of it is there. */
    private static Path marker(Path folder) {
        return folder.resolve(".local/program");
    }

    /**
     * Gets everything there, which takes a moment the first time and after an update.
     *
     * @param checkout this project's folder, empty for the program in the jar
     */
    static synchronized Ready ready(String checkout, Path server, Progress progress) throws IOException, Api.Refused {
        if (!checkout.isBlank()) {
            Path folder = Path.of(checkout);
            if (!Files.isRegularFile(folder.resolve("mcp/src/chat.ts")))
                throw new Api.Refused(
                        503,
                        "There's no gtnh-assistant in " + folder
                                + ". Empty folder in config/gtnhassistant.cfg to use the one in the mod, then restart the game.");
            return new Ready(folder, bun(folder, progress));
        }
        Path folder = server.resolve(FOLDER);
        byte[] zip;
        try (InputStream in = Program.class.getResourceAsStream("/assets/gtnhassistant/program.zip")) {
            if (in == null)
                throw new Api.Refused(
                        503,
                        "This build of the mod came without its program. Set folder in config/gtnhassistant.cfg to a gtnh-assistant checkout, then restart the game.");
            zip = in.readAllBytes();
        }
        Path marker = marker(folder);
        String version = sha256(zip);
        boolean isOurs = Files.isRegularFile(marker);
        if (isOurs && Files.readString(marker).equals(version)) return new Ready(folder, bun(folder, progress));
        if (!isOurs && Files.isDirectory(folder)) {
            try (var inside = Files.list(folder)) {
                if (inside.findAny().isPresent())
                    throw new Api.Refused(
                            503,
                            "The assistant goes in " + folder + ", and something else is in there. Move that first.");
            }
        }
        progress.doing("Setting up the assistant");
        Files.createDirectories(marker.getParent());
        Files.writeString(marker, UNFINISHED);
        unpack(zip, folder);
        String bun = bun(folder, progress);
        progress.doing("Getting the libraries it uses");
        run(folder, bun, "install", "--production", "--frozen-lockfile");
        Files.writeString(marker, version);
        GtnhAssistant.LOG.info("The assistant is set up in " + folder);
        return new Ready(folder, bun);
    }

    /** Replaces the folders the zip has. What the assistant keeps, such as config.json, isn't in any of them. */
    private static void unpack(byte[] zip, Path folder) throws IOException {
        var cleared = new LinkedHashSet<Path>();
        try (var in = new ZipInputStream(new ByteArrayInputStream(zip), StandardCharsets.UTF_8)) {
            for (var entry = in.getNextEntry(); entry != null; entry = in.getNextEntry()) {
                if (entry.isDirectory()) continue;
                Path name = Path.of(entry.getName());
                if (cleared.add(name.getName(0))) delete(folder.resolve(name.getName(0)));
                Path file = folder.resolve(name);
                Files.createDirectories(file.getParent());
                Files.copy(in, file);
            }
        }
    }

    private static void delete(Path path) throws IOException {
        // Never through a link.
        if (Files.isDirectory(path, java.nio.file.LinkOption.NOFOLLOW_LINKS)) {
            List<Path> inside;
            try (var list = Files.list(path)) {
                inside = list.toList();
            }
            for (Path each : inside) delete(each);
        }
        Files.deleteIfExists(path);
    }

    private static Path ownBun(Path folder) {
        return folder.resolve(".local/bun-" + BUN).resolve(BUN_FILE).toAbsolutePath();
    }

    /** @return ours, or the player's own when it's new enough, or null */
    private static String findBun(Path folder) {
        Path ours = ownBun(folder);
        if (Files.isExecutable(ours)) return ours.toString();
        // The server may have been started without the shell's PATH, so this looks in Bun's own folder too.
        for (String bun : List.of(
                Path.of(System.getProperty("user.home"), ".bun/bin", BUN_FILE).toString(), "bun")) {
            try {
                if (NEW_ENOUGH.matcher(run(folder, bun, "--version")).matches()) return bun;
            } catch (IOException missing) {
                // Then the next one.
            }
        }
        return null;
    }

    private static String bun(Path folder, Progress progress) throws IOException, Api.Refused {
        String found = findBun(folder);
        if (found != null) return found;
        Path ours = ownBun(folder);
        String system = system();
        String expected = BUNS.get(system);
        if (expected == null)
            throw new Api.Refused(503, "The chat needs Bun on this computer: https://bun.sh. Then try again.");
        progress.doing("Getting Bun, which runs the assistant");
        Files.createDirectories(ours.getParent());
        Path part = ours.resolveSibling("bun.part");
        String url = "https://github.com/oven-sh/bun/releases/download/bun-v" + BUN + "/bun-" + system + ".zip";
        byte[] zip = download(url, progress);
        if (!sha256(zip).equals(expected)) throw new IOException("The download of Bun isn't the file it should be");
        try (var in = new ZipInputStream(new ByteArrayInputStream(zip), StandardCharsets.UTF_8)) {
            var entry = in.getNextEntry();
            while (entry != null && !entry.getName().endsWith("/" + BUN_FILE)) entry = in.getNextEntry();
            if (entry == null) throw new IOException("There's no Bun in " + url);
            Files.copy(in, part, StandardCopyOption.REPLACE_EXISTING);
        }
        if (!part.toFile().setExecutable(true)) throw new IOException("Bun can't be made executable in " + folder);
        Files.move(part, ours, StandardCopyOption.REPLACE_EXISTING);
        return ours.toString();
    }

    private static String system() {
        String name = System.getProperty("os.name");
        String os = IS_WINDOWS ? "windows" : name.startsWith("Mac") ? "darwin" : name.equals("Linux") ? "linux" : name;
        return os + (System.getProperty("os.arch").equals("aarch64") ? "-aarch64" : "-x64-baseline");
    }

    private static byte[] download(String url, Progress progress) throws IOException {
        try (var http = HttpClient.newBuilder()
                .followRedirects(HttpClient.Redirect.NORMAL)
                .connectTimeout(Duration.ofSeconds(20))
                .build()) {
            var answer = http.send(
                    HttpRequest.newBuilder(URI.create(url)).build(), HttpResponse.BodyHandlers.ofInputStream());
            try (var in = answer.body()) {
                if (answer.statusCode() != 200) throw new IOException(url + " answered " + answer.statusCode());
                long total = answer.headers().firstValueAsLong("Content-Length").orElse(0), told = 0;
                var out = new ByteArrayOutputStream();
                var some = new byte[1 << 16];
                for (int read = in.read(some); read >= 0; read = in.read(some)) {
                    out.write(some, 0, read);
                    long now = System.currentTimeMillis();
                    if (total == 0 || now - told < 100 && out.size() < total) continue;
                    told = now;
                    progress.downloaded(out.size(), total);
                }
                return out.toByteArray();
            }
        } catch (InterruptedException stopped) {
            Thread.currentThread().interrupt();
            throw new IOException("Stopped", stopped);
        }
    }

    /** @param folder where it runs, and where it keeps what belongs in the home folder when there's no lasting one */
    static ProcessBuilder command(Path folder, String... command) throws IOException {
        var builder = new ProcessBuilder(command).directory(folder.toFile()).redirectErrorStream(true);
        if (isHomeLasting()) return builder;
        Path home = Files.createDirectories(folder.resolve(".local/home").toAbsolutePath());
        var environment = builder.environment();
        environment.put("HOME", home.toString());
        // The sandbox points these at folders outside of that home.
        for (String each : List.of("XDG_CONFIG_HOME", "XDG_DATA_HOME", "XDG_STATE_HOME", "XDG_CACHE_HOME"))
            environment.remove(each);
        return builder;
    }

    /**
     * A launcher's sandbox, such as Prism's Flatpak, gives the game an empty home that's gone when it closes. Claude Code
     * and its login would be gone with it. When the player lets it into theirs, that's the one to use.
     */
    private static boolean isHomeLasting() {
        Path home = Path.of(System.getProperty("user.home"));
        try {
            return Files.isDirectory(home.resolve(".claude"))
                    || !Files.getFileStore(home).type().equals("tmpfs");
        } catch (IOException missing) {
            return true;
        }
    }

    /** Stops the chat's program, once its stdin is closed. */
    static void stop(Process process) {
        if (!IS_WINDOWS) {
            process.destroy();
            return;
        }
        // There it can't be asked to stop, only ended at once, and then Claude Code goes on without it. It stops by
        // itself when its stdin closes, and that takes up to three seconds.
        try {
            if (process.waitFor(5, TimeUnit.SECONDS)) return;
        } catch (InterruptedException closing) {
            Thread.currentThread().interrupt();
            return;
        }
        process.descendants().forEach(ProcessHandle::destroyForcibly);
        process.destroyForcibly();
    }

    /** @return what it printed */
    private static String run(Path folder, String... command) throws IOException {
        var process = command(folder, command).start();
        process.getOutputStream().close();
        try (var out = process.getInputStream()) {
            String said = new String(out.readAllBytes(), StandardCharsets.UTF_8).strip();
            if (process.waitFor() != 0) throw new IOException(String.join(" ", command) + " failed: " + said);
            return said;
        } catch (InterruptedException stopped) {
            process.destroy();
            Thread.currentThread().interrupt();
            throw new IOException("Stopped", stopped);
        }
    }

    private static String sha256(byte[] bytes) {
        try {
            return HexFormat.of().formatHex(MessageDigest.getInstance("SHA-256").digest(bytes));
        } catch (NoSuchAlgorithmException impossible) {
            throw new IllegalStateException(impossible);
        }
    }
}
