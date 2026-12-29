package dev.gtnhassistant.client;

import com.google.gson.Gson;
import com.google.gson.JsonObject;
import com.hfstudio.guidenh.ClientProxy;
import com.hfstudio.guidenh.guide.PageCollection;
import com.hfstudio.guidenh.guide.color.ColorUtils;
import com.hfstudio.guidenh.guide.document.block.LytDetailsBlock;
import com.hfstudio.guidenh.guide.document.block.LytDocument;
import com.hfstudio.guidenh.guide.document.block.LytNode;
import com.hfstudio.guidenh.guide.document.block.LytParagraph;
import com.hfstudio.guidenh.guide.document.block.LytVisitor;
import com.hfstudio.guidenh.guide.document.flow.LytFlowBreak;
import com.hfstudio.guidenh.guide.document.flow.LytFlowContent;
import com.hfstudio.guidenh.guide.document.flow.LytFlowInlineBlock;
import com.hfstudio.guidenh.guide.internal.GuideScreen;
import com.hfstudio.guidenh.guide.scene.LytGuidebookScene;
import com.hfstudio.guidenh.guide.style.TextStyle;
import cpw.mods.fml.client.registry.ClientRegistry;
import cpw.mods.fml.common.eventhandler.SubscribeEvent;
import cpw.mods.fml.common.gameevent.TickEvent;
import dev.gtnhassistant.Api;
import dev.gtnhassistant.GtnhAssistant;
import java.io.IOException;
import java.nio.file.Files;
import java.nio.file.Path;
import java.nio.file.StandardCopyOption;
import java.nio.file.attribute.FileTime;
import java.util.ArrayList;
import java.util.Comparator;
import java.util.HashMap;
import java.util.LinkedHashMap;
import java.util.LinkedHashSet;
import java.util.List;
import java.util.Map;
import java.util.Objects;
import java.util.Set;
import net.minecraft.client.Minecraft;
import net.minecraft.client.gui.GuiScreen;
import net.minecraft.client.settings.GameSettings;
import net.minecraft.client.settings.KeyBinding;
import org.apache.logging.log4j.Level;
import org.lwjgl.input.Keyboard;

/** The assistant's pages: sent over HTTP, kept in the config folder, and opened from the chat. */
public final class Pages {
    private static final Gson GSON = new Gson();
    /** Not an ID a page can have. */
    private static final String EXPANDED = "from-the-chat";

    private static final int LONGEST_TITLE = 80;
    private static final int CHECK_SECONDS = 20;

    /**
     * A page sent with the same ID replaces the old one. Every file the markdown points to is in {@code assets}, by name.
     */
    record Page(String id, String title, String markdown, Map<String, String> assets) {}

    /** What GuideNH's page host had before a check borrowed it. */
    private record Borrowed(LytDocument document, PageCollection pages, String pageId) {}

    private final Path folder;
    /** The last one sent or opened. Only the game's thread touches these. */
    private AssistantGuide guide;
    /** That one's file, since two worlds can have a page with the same ID. */
    private Path guideFile;
    /** The ID of the page to open next tick. */
    private String opening;

    private final Threads threads;
    private final Settings settings;
    private final Sounds sounds;
    final Toasts toasts;
    /** Places in the world that links in the chat point at. */
    final Pins pins;

    private AssistantScreen chat;
    /** The {@link Threads#world} it was last open in. */
    private String chatWorld;
    /** Opens the chat. Players change it in the game's controls. */
    private final KeyBinding key =
            new KeyBinding("key.gtnhassistant.chat", Keyboard.KEY_H, "key.categories.gtnhassistant");

    Pages(Path folder, Threads threads, Settings settings, Sounds sounds, Toasts toasts) {
        this.folder = folder;
        this.threads = threads;
        this.settings = settings;
        this.sounds = sounds;
        this.toasts = toasts;
        pins = new Pins(sounds, toasts);
        ClientRegistry.registerKeyBinding(key);
    }

    /**
     * {@code {"id": "fourBlastFurnaces", "title": "Four BBFs", "markdown": "...", "assets": {"model.snbt": "..."}}}. The
     * page is tried first, and one with errors on it is refused and changes nothing.
     */
    Object show(Api api, JsonObject request) throws Exception {
        Page page = read(request);
        AssistantGuide made = api.onGameThread(() -> new AssistantGuide(page));
        boolean checked = check(api, made);
        var errors = api.onGameThread(() -> errors(made.compiled().document()));
        if (!errors.isEmpty())
            throw new Api.Refused(422, "The page wasn't sent, because it has errors:\n" + String.join("\n", errors));
        return api.onGameThread(() -> {
            save(page);
            guide = made;
            guideFile = file(page.id);
            var game = Minecraft.getMinecraft();
            boolean open = game.currentScreen instanceof PageScreen screen && screen.page.id.equals(page.id);
            if (open) game.displayGuiScreen(screen());
            else if (!(game.currentScreen instanceof AssistantScreen)) toasts.page(page.title, page.id);
            var out = new LinkedHashMap<String, Object>();
            out.put("inWorld", game.thePlayer != null);
            out.put("open", open);
            out.put("checked", checked);
            return out;
        });
    }

    /** Tries out something for the chat, a {@link Threads.View}, without showing it. */
    Object view(Api api, JsonObject request) throws Exception {
        var view = GSON.fromJson(request, Threads.View.class);
        if (view.scene == null && view.markdown == null) throw new Api.Refused(400, "Needs scene or markdown");
        AssistantGuide made = api.onGameThread(() -> new AssistantGuide(
                view.markdown(AssistantScreen.SCENE_WIDTH, AssistantScreen.SCENE_HEIGHT), view.assets()));
        boolean checked = check(api, made);
        var errors = api.onGameThread(() -> errors(made.compiled().document()));
        if (!errors.isEmpty())
            throw new Api.Refused(422, "It isn't in the chat, because it has errors:\n" + String.join("\n", errors));
        return Map.of("checked", checked);
    }

    /** Opens something from the chat on a page of its own, which isn't kept. */
    void expand(String title, Threads.View view, GuiScreen from, int height) {
        try {
            // Leaves room for the page's edges and a model's sliders. GuideNH cuts models off in a wider shape than
            // this.
            int tall = height - 120;
            var page = new AssistantGuide(new Page(EXPANDED, title, view.markdown(tall * 2, tall), view.assets()));
            page.list(titles());
            Minecraft.getMinecraft().displayGuiScreen(new PageScreen(page, from, this::openSoon));
        } catch (Exception | LinkageError broken) {
            GtnhAssistant.log(Level.ERROR, "A view from the chat didn't open", broken);
        }
    }

    private static Page read(JsonObject request) throws Api.Refused {
        if (!request.has("id") || !request.has("title") || !request.has("markdown"))
            throw new Api.Refused(400, "Needs id, title and markdown");
        String id = request.get("id").getAsString();
        // It's a file's name too.
        if (!id.matches("[a-zA-Z][a-zA-Z0-9]{0,39}"))
            throw new Api.Refused(400, "An ID is up to 40 letters and digits, like fourBlastFurnaces");
        String title = request.get("title").getAsString().strip();
        if (title.isEmpty() || title.length() > LONGEST_TITLE || title.contains("\n"))
            throw new Api.Refused(400, "The title is one line of up to " + LONGEST_TITLE + " characters");
        var assets = new LinkedHashMap<String, String>();
        if (request.has("assets")) {
            for (var asset : request.getAsJsonObject("assets").entrySet()) {
                if (!asset.getKey().matches("[a-z0-9_-]+\\.[a-z0-9]+"))
                    throw new Api.Refused(400, "An asset's name looks like model.snbt, not " + asset.getKey());
                assets.put(asset.getKey(), asset.getValue().getAsString());
            }
        }
        return new Page(id, title, request.get("markdown").getAsString(), assets);
    }

    /**
     * Fills in the page's recipes, icons and models the way opening it does, so what goes wrong there shows up now.
     * GuideNH has one host for that, so there's no check while a guide is open, and only
     * one check at a time.
     */
    private static synchronized boolean check(Api api, AssistantGuide guide) throws Exception {
        var document = guide.compiled().document();
        var closed = new ArrayList<LytDetailsBlock>();
        Borrowed before = api.onGameThread(() -> {
            var game = Minecraft.getMinecraft();
            if (game.theWorld == null || game.currentScreen instanceof GuideScreen) return null;
            var host = ClientProxy.getLytHost();
            var borrowed = new Borrowed(host.getDocument(), host.getCurrentPageCollection(), host.getCurrentPageId());
            host.setCurrentPageId(guide.pageId.toString());
            host.setCurrentPageCollection(guide);
            host.mountDocument(document);
            // What's inside a closed one is only filled in once it opens.
            closed.addAll(closed(document));
            for (var details : closed) details.setOpen(true);
            return borrowed;
        });
        if (before == null) return false;
        boolean done = false;
        long until = System.nanoTime() + CHECK_SECONDS * 1_000_000_000L;
        while (!done && System.nanoTime() < until) {
            Thread.sleep(50);
            var host = ClientProxy.getLytHost();
            // A guide opened meanwhile takes the host over, which ends the check.
            if (api.onGameThread(() -> host.getDocument() != document)) break;
            done = api.onGameThread(() -> !host.hasWork());
        }
        api.onGameThread(() -> {
            for (var details : closed) details.setOpen(false);
            var host = ClientProxy.getLytHost();
            if (host.getDocument() != document) return null;
            host.setCurrentPageId(before.pageId);
            host.setCurrentPageCollection(before.pages);
            host.mountDocument(before.document);
            guide.compiled().releaseRuntimeScenes();
            return null;
        });
        return done;
    }

    private static List<LytDetailsBlock> closed(LytNode node) {
        var found = new ArrayList<LytDetailsBlock>();
        if (node instanceof LytDetailsBlock details && !details.isOpen()) found.add(details);
        for (LytNode child : node.getLifecycleChildren()) found.addAll(closed(child));
        return found;
    }

    /** What GuideNH put on the page in red. It has no other way to say what went wrong. */
    static Set<String> errors(LytDocument document) {
        var found = new LinkedHashSet<String>();
        collect(document, found);
        return found;
    }

    private static void collect(LytNode node, Set<String> found) {
        if (isError(node.getStyle())) {
            found.add(node.getTextContent().strip());
            return;
        }
        if (node instanceof LytGuidebookScene scene && scene.getLoadFailure() != null)
            found.add(scene.getLoadFailure());
        if (node instanceof LytParagraph) {
            node.visit(new LytVisitor() {
                private LytFlowContent error;
                private final StringBuilder text = new StringBuilder();

                @Override
                public Result beforeFlowContent(LytFlowContent content) {
                    if (content instanceof LytFlowInlineBlock inline && inline.getBlock() != null) {
                        collect(inline.getBlock(), found);
                        return Result.SKIP_CHILDREN;
                    }
                    if (error != null && content instanceof LytFlowBreak) text.append('\n');
                    if (error == null && isError(content.getStyle())) error = content;
                    return Result.CONTINUE;
                }

                @Override
                public void text(String part) {
                    if (error != null) text.append(part);
                }

                @Override
                public Result afterFlowContent(LytFlowContent content) {
                    if (content == error) {
                        found.add(text.toString().strip());
                        text.setLength(0);
                        error = null;
                    }
                    return Result.CONTINUE;
                }
            });
        }
        // Unlike getChildren, this has what's inside a closed <details>.
        for (LytNode child : node.getLifecycleChildren()) collect(child, found);
    }

    private static boolean isError(TextStyle style) {
        return style != null && ColorUtils.ERROR_TEXT.equals(style.color());
    }

    @SubscribeEvent
    public void open(TickEvent.ClientTickEvent event) {
        if (event.phase != TickEvent.Phase.START) return;
        toasts.key(key.getKeyCode() == Keyboard.KEY_NONE ? "" : GameSettings.getKeyDisplayString(key.getKeyCode()));
        // Only counts presses in the world, not ones typed on a screen.
        if (key.isPressed()) {
            var toast = toasts.take();
            if (toast != null && toast.page() != null) opening = toast.page();
            else chat(toast == null ? null : toast.thread());
        }
        if (opening == null) return;
        String id = opening;
        opening = null;
        try {
            if (!file(id).equals(guideFile)) {
                guide = new AssistantGuide(load(id));
                guideFile = file(id);
            }
            Minecraft.getMinecraft().displayGuiScreen(screen());
        } catch (Exception | LinkageError broken) {
            // GuideNH's insides change between versions, and that mustn't take the game down.
            GtnhAssistant.log(Level.ERROR, "The page didn't open", broken);
            toasts.note(Toasts.Mark.FAILED, "The page didn't open");
        }
    }

    /** @param thread the one to show, or null for the one that was open last */
    private void chat(Threads.Talk thread) {
        if (chat == null) chat = new AssistantScreen(threads, this, settings, sounds);
        String world = Threads.world();
        if (!Objects.equals(world, chatWorld)) chat.arrive();
        chatWorld = world;
        // It can be from the world they just left.
        if (thread != null && Threads.isHere(thread)) chat.show(thread);
        Minecraft.getMinecraft().displayGuiScreen(chat);
    }

    void openSoon(String id) {
        opening = id;
    }

    /** Titles by ID, newest first. */
    Map<String, String> titles() throws IOException {
        var titles = new LinkedHashMap<String, String>();
        for (String id : ids()) titles.put(id, titleOf(id));
        return titles;
    }

    /** The sidebar has the other pages, as they are now. */
    private PageScreen screen() throws IOException {
        guide.list(titles());
        var now = Minecraft.getMinecraft().currentScreen;
        var from = now instanceof PageScreen page ? page.from : now instanceof AssistantScreen ? now : null;
        return new PageScreen(guide, from, this::openSoon);
    }

    /** Each singleplayer world has its own pages. */
    private Path folder() {
        String world = Threads.world();
        return world == null ? folder : folder.resolve("saves").resolve(world);
    }

    private Path file(String id) {
        return folder().resolve(id + ".json");
    }

    private void save(Page page) throws IOException {
        Files.createDirectories(folder());
        Path half = folder().resolve(page.id + ".part");
        Files.writeString(half, GSON.toJson(page));
        Files.move(half, file(page.id), StandardCopyOption.REPLACE_EXISTING);
    }

    /** Newest first. */
    private List<String> ids() throws IOException {
        Path folder = folder();
        if (!Files.isDirectory(folder)) return List.of();
        var changed = new HashMap<String, FileTime>();
        try (var files = Files.newDirectoryStream(folder, "*.json")) {
            for (Path file : files)
                changed.put(file.getFileName().toString().replaceAll("\\.json$", ""), Files.getLastModifiedTime(file));
        }
        return changed.keySet().stream()
                .sorted(Comparator.comparing(changed::get).reversed())
                .toList();
    }

    private String titleOf(String id) {
        try {
            return load(id).title;
        } catch (IOException broken) {
            return id;
        }
    }

    private Page load(String id) throws IOException {
        try {
            return read(GSON.fromJson(Files.readString(file(id)), JsonObject.class));
        } catch (RuntimeException | Api.Refused broken) {
            throw new IOException("Can't read " + file(id), broken);
        }
    }
}
