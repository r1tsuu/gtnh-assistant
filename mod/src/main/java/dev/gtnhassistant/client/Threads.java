package dev.gtnhassistant.client;

import com.google.gson.Gson;
import com.google.gson.JsonArray;
import com.google.gson.JsonElement;
import com.google.gson.JsonObject;
import com.google.gson.JsonPrimitive;
import cpw.mods.fml.common.eventhandler.SubscribeEvent;
import cpw.mods.fml.common.gameevent.TickEvent;
import dev.gtnhassistant.GtnhAssistant;
import java.io.BufferedReader;
import java.io.IOException;
import java.io.InputStreamReader;
import java.net.ConnectException;
import java.net.URI;
import java.net.http.HttpClient;
import java.net.http.HttpRequest;
import java.net.http.HttpResponse;
import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.nio.file.Path;
import java.nio.file.StandardCopyOption;
import java.util.ArrayList;
import java.util.Comparator;
import java.util.List;
import java.util.Map;
import java.util.UUID;
import java.util.concurrent.ConcurrentLinkedQueue;
import java.util.function.Consumer;
import java.util.stream.Collectors;
import net.minecraft.client.Minecraft;
import org.apache.logging.log4j.Level;

/**
 * The chat's threads, kept in the config folder. The server half answers each question, with a line of JSON for each
 * change to the reply. Only the game's thread touches what's in here.
 */
public final class Threads {
    private static final Gson GSON = new Gson();
    private static final int LONGEST_TITLE = 60;
    /** How long questions about what the player is up to stay, in milliseconds. */
    private static final long IDEAS_LAST = 10 * 60_000;
    /** When there's nothing better, such as with the server gone. */
    private static final List<String> USUAL_IDEAS = List.of(
            "What should I do next?",
            "How is my power made?",
            "Where's my nearest copper vein?",
            "What do I still need for an EBF?");

    private static final HttpClient HTTP =
            HttpClient.newBuilder().version(HttpClient.Version.HTTP_1_1).build();

    /** A question with a button for each option. */
    static final class Ask {
        String question;
        List<Option> options = new ArrayList<>();
        /** Whether the player can pick more than one. */
        boolean many;
    }

    static final class Option {
        String label, about;
    }

    /** Something in the chat besides text. It has one of {@code scene}, {@code markdown}, {@code picture} and {@code ask}. */
    static final class View {
        /** The inside of a {@code <GameScene>}. */
        String scene;
        /** Where to look at the scene from, in degrees. From the northeast when there's none. */
        Integer turn;
        /** Starts as a button, for what the player didn't ask to see. */
        boolean closed;

        String markdown;
        /** A PNG, in Base64. */
        String picture;

        List<Ask> ask;
        /** The files {@code scene} or {@code markdown} points to, by name. */
        Map<String, String> assets;

        /** @return the markdown, with a scene of this size */
        String markdown(int width, int height) {
            if (scene == null) return markdown;
            return "<GameScene interactive={true} width=\"" + width + "\" height=\"" + height + "\""
                    + (turn == null ? "" : " rotateY={" + turn + "}") + ">\n  " + scene + "\n</GameScene>";
        }

        Map<String, String> assets() {
            return assets == null ? Map.of() : assets;
        }
    }

    /**
     * A piece of a reply: markdown, what the assistant did between two of them, or a view with {@code text} as its
     * title. Never changes.
     */
    static final class Part {
        String kind, text;
        View view;
        /** What a tool part is made of. Older threads don't have it. */
        List<Step> steps;

        boolean isTool() {
            return "tool".equals(kind);
        }
    }

    /** One thing the assistant looked up or did. */
    static final class Step {
        String text;
        /** In milliseconds. {@code took} is null until it's done. */
        long since;

        Long took;
    }

    /** A question and its reply. */
    static final class Turn {
        String question, error;
        /** The one that answers, once it's known. */
        String model;

        List<Part> parts = new ArrayList<>();
        /** In milliseconds. {@code ended} is 0 while the reply is being written. */
        long started, ended;
        /** The options the player picked, for each question in the reply. Null when they didn't use the buttons. */
        List<List<Integer>> picked;
        /** What the player likely types next. It comes a few seconds after the answer, or never. */
        String next;
        /** When the last bit of it came in. */
        transient long heard;

        /** Whether the reply ends with something to choose. */
        boolean asks() {
            return parts.stream().anyMatch(part -> part.view != null && part.view.ask != null);
        }
    }

    static final class Talk {
        String id, title;
        /** Claude Code's ID for the conversation, once there is one. */
        String session;

        long updated;
        List<Turn> turns = new ArrayList<>();
        /** Reads the reply. Interrupting it hangs up, and then the server stops the assistant. */
        private transient Thread work;

        boolean isWorking() {
            return !turns.isEmpty() && turns.getLast().ended == 0;
        }
    }

    private final Path folder;
    private final int port;
    private final String server;
    private final Settings settings;
    private final Sounds sounds;
    private final Toasts toasts;
    private final List<Talk> talks = new ArrayList<>();
    private List<String> ideas = List.of();
    private long ideasSince;
    private final ConcurrentLinkedQueue<Runnable> arrived = new ConcurrentLinkedQueue<>();

    /** @param server the server's folder, for its token. Empty when it isn't set. */
    Threads(Path folder, int port, String server, Settings settings, Sounds sounds, Toasts toasts) {
        this.folder = folder;
        this.port = port;
        this.server = server;
        this.settings = settings;
        this.sounds = sounds;
        this.toasts = toasts;
        if (!Files.isDirectory(folder)) return;
        try (var files = Files.newDirectoryStream(folder, "*.json")) {
            for (Path file : files) {
                try {
                    var talk = GSON.fromJson(Files.readString(file), Talk.class);
                    if (talk.isWorking()) end(talk.turns.getLast(), "The game closed before this was done.");
                    talks.add(talk);
                } catch (IOException | RuntimeException broken) {
                    GtnhAssistant.log(Level.ERROR, "A chat can't be read, so it's left out: " + file, broken);
                }
            }
        } catch (IOException broken) {
            GtnhAssistant.log(Level.ERROR, "The chats can't be read", broken);
        }
    }

    /** Newest first. */
    List<Talk> all() {
        talks.sort(Comparator.comparingLong((Talk talk) -> talk.updated).reversed());
        return talks;
    }

    Talk byId(String id) {
        return talks.stream().filter(talk -> talk.id.equals(id)).findFirst().orElse(null);
    }

    /** @param talk null starts a new one */
    Talk ask(Talk talk, String question) {
        boolean untitled = talk == null;
        if (untitled) {
            talk = new Talk();
            talk.id = UUID.randomUUID().toString();
            String line = question.strip().replaceAll("\\s+", " ");
            talk.title = line.length() > LONGEST_TITLE ? line.substring(0, LONGEST_TITLE - 3) + "..." : line;
            talks.add(talk);
        }
        var turn = new Turn();
        turn.question = question.strip();
        turn.started = talk.updated = System.currentTimeMillis();
        talk.turns.add(turn);
        start(talk, turn, untitled);
        save(talk);
        return talk;
    }

    /** Sends what the player picked as their next message. One answer is only its label, and several go with their questions. */
    void pick(Talk talk, List<Ask> asked, List<List<Integer>> picked) {
        var lines = new ArrayList<String>();
        for (int i = 0; i < asked.size(); i++) {
            var ask = asked.get(i);
            String labels = picked.get(i).stream()
                    .sorted()
                    .map(at -> ask.options.get(at).label)
                    .collect(Collectors.joining(", "));
            lines.add(asked.size() == 1 ? labels : ask.question + " " + labels);
        }
        talk.turns.getLast().picked = picked;
        ask(talk, String.join("\n", lines));
    }

    void stop(Talk talk) {
        if (!talk.isWorking()) return;
        if (talk.work != null) talk.work.interrupt();
        end(talk.turns.getLast(), "Stopped.");
        save(talk);
    }

    void delete(Talk talk) {
        stop(talk);
        talks.remove(talk);
        try {
            Files.deleteIfExists(file(talk));
        } catch (IOException broken) {
            GtnhAssistant.log(Level.ERROR, "A chat's file couldn't be deleted", broken);
        }
    }

    private void start(Talk talk, Turn turn, boolean untitled) {
        var question = new JsonObject();
        question.addProperty("text", turn.question);
        if (talk.session != null) question.addProperty("session", talk.session);
        if (untitled) question.addProperty("untitled", true);
        if (!settings.model().isEmpty()) question.addProperty("model", settings.model());
        if (!settings.reasoning().isEmpty()) question.addProperty("effort", settings.reasoning());
        if (settings.suggestions()) question.addProperty("guess", true);
        talk.work = new Thread(
                () -> {
                    String failure = read(question, change -> arrived.add(() -> apply(talk, turn, change)));
                    arrived.add(() -> {
                        if (turn.ended == 0) finish(talk, turn, failure);
                    });
                },
                "GTNH Assistant chat");
        talk.work.setDaemon(true);
        talk.work.start();
    }

    /** Questions to start a chat with. Empty while they're being written, which takes some seconds. */
    List<String> ideas() {
        if (!settings.suggestions()) return USUAL_IDEAS;
        long now = System.currentTimeMillis();
        if (now - ideasSince < IDEAS_LAST) return ideas;
        ideasSince = now;
        ideas = List.of();
        var wish = new JsonObject();
        wish.addProperty("ideas", true);
        var asked = new JsonArray();
        all().stream()
                .filter(talk -> !talk.turns.isEmpty())
                .limit(5)
                .forEach(talk -> asked.add(new JsonPrimitive(talk.turns.getLast().question)));
        wish.add("asked", asked);
        var work = new Thread(
                () -> {
                    read(wish, change -> {
                        if (!change.has("ideas")) return;
                        var made = new ArrayList<String>();
                        for (JsonElement each : change.getAsJsonArray("ideas")) made.add(each.getAsString());
                        arrived.add(() -> ideas = made);
                    });
                    arrived.add(() -> {
                        if (ideas.isEmpty()) ideas = USUAL_IDEAS;
                    });
                },
                "GTNH Assistant ideas");
        work.setDaemon(true);
        work.start();
        return ideas;
    }

    /** @return what went wrong, for when the reply never got to its end */
    private String read(JsonObject question, Consumer<JsonObject> changes) {
        if (server.isBlank())
            return "Set server in config/gtnhassistant.cfg to the server's folder, then restart the game.";
        Path token = Path.of(server, "config", "gtnh-assistant.token");
        String bearer;
        try {
            bearer = "Bearer " + Files.readString(token).strip();
        } catch (IOException broken) {
            GtnhAssistant.log(Level.ERROR, "The server's token can't be read", broken);
            return "The game can't read " + token + ". Is server right in config/gtnhassistant.cfg?";
        }
        var request = HttpRequest.newBuilder(URI.create("http://127.0.0.1:" + port + "/v1/chat"))
                .header("Authorization", bearer)
                .POST(HttpRequest.BodyPublishers.ofString(GSON.toJson(question)))
                .build();
        try {
            var response = HTTP.send(request, HttpResponse.BodyHandlers.ofInputStream());
            try (var lines = new BufferedReader(new InputStreamReader(response.body(), StandardCharsets.UTF_8))) {
                if (response.statusCode() != 200) return refusal(response.statusCode(), lines.readLine());
                // What isn't JSON is from the program's stderr, and the last of it says best what went wrong.
                String noise = "";
                for (String line = lines.readLine(); line != null; line = lines.readLine()) {
                    if (line.startsWith("{\"")) {
                        changes.accept(GSON.fromJson(line, JsonObject.class));
                    } else if (!line.isBlank()) {
                        noise = line.strip();
                        GtnhAssistant.LOG.warn("Chat: " + noise);
                    }
                }
                return "The assistant stopped before it was done. " + noise;
            }
        } catch (ConnectException off) {
            return "The server isn't running on this computer, or it doesn't have the GTNH Assistant mod.";
        } catch (InterruptedException stopped) {
            return "Stopped.";
        } catch (IOException | RuntimeException broken) {
            GtnhAssistant.log(Level.WARN, "The chat lost the server", broken);
            return "The server went away before this was done.";
        }
    }

    private static String refusal(int status, String answer) {
        if (answer != null && answer.startsWith("{\"error\""))
            return GSON.fromJson(answer, JsonObject.class).get("error").getAsString();
        return "The server can't answer the chat (" + status + "). Is its GTNH Assistant mod up to date?";
    }

    private void apply(Talk talk, Turn turn, JsonObject change) {
        if (!talks.contains(talk)) return;
        if (change.has("title")) talk.title = change.get("title").getAsString();
        if (change.has("session")) talk.session = change.get("session").getAsString();
        if (change.has("model")) turn.model = change.get("model").getAsString();
        if (change.has("next") && turn.error == null) {
            turn.next = change.get("next").getAsString();
            save(talk);
        }
        // Stopped, with a line still on its way.
        if (turn.ended != 0) return;
        if (change.has("size")) {
            turn.heard = System.currentTimeMillis();
            int size = change.get("size").getAsInt();
            while (turn.parts.size() > size) turn.parts.removeLast();
            for (var each : change.getAsJsonArray("parts")) {
                int at = each.getAsJsonObject().get("at").getAsInt();
                var part = GSON.fromJson(each, Part.class);
                if (at < turn.parts.size()) turn.parts.set(at, part);
                else turn.parts.add(part);
            }
        }
        if (!change.has("end")) return;
        finish(talk, turn, change.has("error") ? change.get("error").getAsString() : null);
    }

    /** Lets the player know too, unless they stopped it themselves. */
    private void finish(Talk talk, Turn turn, String error) {
        end(turn, error);
        talk.updated = turn.ended;
        save(talk);
        var game = Minecraft.getMinecraft();
        if (error != null) sounds.failed();
        else sounds.answered(game.currentScreen instanceof AssistantScreen screen && screen.shows(talk));
        if (game.currentScreen instanceof AssistantScreen) return;
        toasts.thread(error != null ? Toasts.Mark.FAILED : turn.asks() ? Toasts.Mark.CHOICE : Toasts.Mark.DONE, talk);
    }

    private static void end(Turn turn, String error) {
        turn.ended = Math.max(turn.started + 1, System.currentTimeMillis());
        turn.error = error;
    }

    @SubscribeEvent
    public void tick(TickEvent.ClientTickEvent event) {
        if (event.phase != TickEvent.Phase.START) return;
        for (var next = arrived.poll(); next != null; next = arrived.poll()) next.run();
    }

    private Path file(Talk talk) {
        return folder.resolve(talk.id + ".json");
    }

    private void save(Talk talk) {
        try {
            Files.createDirectories(folder);
            Path half = folder.resolve(talk.id + ".part");
            Files.writeString(half, GSON.toJson(talk));
            Files.move(half, file(talk), StandardCopyOption.REPLACE_EXISTING);
        } catch (IOException broken) {
            GtnhAssistant.log(Level.ERROR, "A chat couldn't be saved", broken);
        }
    }
}
