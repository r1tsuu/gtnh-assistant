package dev.gtnhassistant.client;

import codechicken.nei.recipe.GuiCraftingRecipe;
import codechicken.nei.recipe.GuiUsageRecipe;
import com.hfstudio.guidenh.ClientProxy;
import com.hfstudio.guidenh.guide.PageAnchor;
import com.hfstudio.guidenh.guide.document.LytRect;
import com.hfstudio.guidenh.guide.document.block.LytDocument;
import com.hfstudio.guidenh.guide.document.block.LytNode;
import com.hfstudio.guidenh.guide.document.block.LytParagraph;
import com.hfstudio.guidenh.guide.document.flow.LytFlowLink;
import com.hfstudio.guidenh.guide.document.interaction.DocumentDragTarget;
import com.hfstudio.guidenh.guide.document.interaction.DocumentInteractionSnapshot;
import com.hfstudio.guidenh.guide.document.interaction.GuideTooltip;
import com.hfstudio.guidenh.guide.document.interaction.InteractiveElement;
import com.hfstudio.guidenh.guide.document.interaction.ItemTooltip;
import com.hfstudio.guidenh.guide.document.interaction.TextTooltip;
import com.hfstudio.guidenh.guide.internal.GuideScreen;
import com.hfstudio.guidenh.guide.internal.util.DisplayScale;
import com.hfstudio.guidenh.guide.layout.LayoutContext;
import com.hfstudio.guidenh.guide.layout.MinecraftFontMetrics;
import com.hfstudio.guidenh.guide.render.VanillaRenderContext;
import com.hfstudio.guidenh.guide.scene.LytGuidebookScene;
import com.hfstudio.guidenh.guide.scene.SceneTagCompiler;
import com.hfstudio.guidenh.guide.ui.GuideUiHost;
import dev.gtnhassistant.Api;
import dev.gtnhassistant.GtnhAssistant;
import java.io.IOException;
import java.net.URI;
import java.util.ArrayList;
import java.util.Collections;
import java.util.IdentityHashMap;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.Set;
import java.util.function.Consumer;
import net.minecraft.client.Minecraft;
import net.minecraft.client.gui.FontRenderer;
import net.minecraft.client.gui.GuiConfirmOpenLink;
import net.minecraft.client.gui.GuiScreen;
import net.minecraft.client.gui.GuiYesNoCallback;
import net.minecraft.client.gui.ScaledResolution;
import net.minecraft.client.resources.IReloadableResourceManager;
import net.minecraft.item.ItemStack;
import net.minecraft.util.ResourceLocation;
import org.apache.logging.log4j.Level;
import org.lwjgl.input.Keyboard;
import org.lwjgl.input.Mouse;
import org.lwjgl.opengl.GL11;

/**
 * The assistant's chat: threads and pages on the left, the open thread on the right. GuideNH draws the replies, each
 * part as a document of its own, so a reply that's still coming only changes at its end.
 *
 * It's a window in the resource pack's looks, and has a GUI scale of its own: the game's is changed while the chat is
 * drawn or gets input, which GuideNH and the tooltips go by too.
 */
final class AssistantScreen extends GuiScreen implements GuideUiHost, GuiYesNoCallback {
    private static final int TEXT = Skin.TEXT, SOFT = Skin.SOFT, DIM = Skin.DIM, BLUE = Skin.BLUE, RED = Skin.RED;
    /** The window is never larger than this, so there's some of the world around it. */
    private static final int LARGEST_WIDTH = 780, LARGEST_HEIGHT = 520;
    /** The window's title, the space around its wells, and between them. */
    private static final int TITLE = 19, EDGE = 6, BETWEEN = 2;

    private static final int ROW = 15, GAP = 7, WIDEST = 560;
    /** GuideNH puts this around every document. */
    private static final int PADDING = 5;
    /** A model in the chat. GuideNH makes it smaller to fit the column. */
    static final int SCENE_WIDTH = 480, SCENE_HEIGHT = 240;
    /** Around what a card shows, and its title's height. */
    private static final int INSET = 5, BAR = 17;

    private static final int TALLEST_PICTURE = 300;
    /** From one step of the assistant's work to the next, and how many of them show while it's at it. */
    private static final int STEP = 12, LIVE_STEPS = 6;
    /** With no text for this many milliseconds, the assistant is on to something else. */
    private static final int QUIET = 900;

    private static final String[] GEAR = {
        "....##....",
        ".##.##.##.",
        ".########.",
        "..##..##..",
        "###....###",
        "###....###",
        "..##..##..",
        ".########.",
        ".##.##.##.",
        "....##....",
    };
    private static final String[] BARS = {
        "....##....",
        "....##....",
        "....##....",
        "....##..##",
        "....##..##",
        "....##..##",
        "##..##..##",
        "##..##..##",
        "##..##..##",
        "##..##..##",
    };
    /** The only website a link can go to. */
    private static final String WIKI = "wiki.gtnewhorizons.com";
    /** Something to click, where it was last drawn. */
    private record Spot(int x, int y, int width, int height, boolean quiet, Runnable click) {
        boolean has(int mouseX, int mouseY) {
            return mouseX >= x && mouseX < x + width && mouseY >= y && mouseY < y + height;
        }
    }

    /** A document, where it was last drawn. */
    private record Shown(LytDocument document, int x, int y) {}

    /** The guide goes with its document: it has the files, and the scenes to let go of. */
    private record Compiled(AssistantGuide guide, LytDocument document) {}

    private record Hit(LytDocument document, DocumentInteractionSnapshot at, int x, int y) {}

    private final Threads threads;
    private final Pages pages;
    private final Settings settings;
    private final Sounds sounds;
    private final Skin skin = new Skin();
    private final Composer composer = new Composer();
    private final LayoutContext layout = new LayoutContext(new MinecraftFontMetrics());
    private final VanillaRenderContext context = new VanillaRenderContext(LytRect.empty(), 0);
    /** What the open thread's parts compiled to. */
    private final Map<Threads.Part, Compiled> documents = new IdentityHashMap<>();
    /** The open thread's pictures. One that can't be read is null. */
    private final Map<Threads.Part, PictureScreen.Texture> pictures = new IdentityHashMap<>();
    /** How the HUD would look with each card. Null when that can't be shown. */
    private final Map<Threads.View, HudPreview> huds = new IdentityHashMap<>();
    /** The views that start as a button, and the steps, that got clicked. */
    private final Set<Threads.Part> opened = Collections.newSetFromMap(new IdentityHashMap<>());
    /** What's picked for each question that isn't sent yet. */
    private final Map<Threads.Part, List<List<Integer>>> picking = new IdentityHashMap<>();

    private final List<Spot> spots = new ArrayList<>();
    private final List<Shown> shown = new ArrayList<>();
    /** The page the player was asked about opening. */
    private URI asked;
    /** When the browser last didn't open. */
    private long unopened;
    /** The open thread, or null for a new one. */
    private Threads.Talk talk;

    private Map<String, String> titles = Map.of();
    private int ticks;
    private boolean side = true;
    /** The thread whose delete button was clicked once. */
    private String deleting;

    private int scroll, furthest, sideScroll, sideFurthest;
    private float scrolled;
    /** Stays at the end while a reply grows, until the player scrolls up. */
    private boolean following = true;

    private long frame;
    private int thumbTop, thumbHeight, viewTop, viewHeight;
    private boolean draggingThumb;
    /** A new language or resource pack can change what's in the documents. */
    private boolean stale;
    /**
     * What the mouse is over, what it's dragging, and what it clicked since it got there. The wheel only zooms that last
     * one, so scrolling the chat never changes a model that comes by.
     */
    private LytGuidebookScene hovered, turning, clicked;

    private DocumentDragTarget dragging;
    private LytDocument draggingIn;
    private int composerX, composerY, composerWidth, composerHeight;
    /** The window, and its well for the thread. */
    private int windowX, windowY, windowWidth, windowHeight, wellX, wellWidth;
    /** How high the screen is at the game's own GUI scale. */
    private int heightInGame;
    /** The text size changed, so the screen has to be laid out again. */
    private boolean resized;
    /** Whether the list of models is open. */
    private boolean choosingModel;
    /** What to say about the button under the mouse. */
    private String hint;

    private final Account account;
    private final SettingsPanel settingsPanel;
    private final UsagePanel usagePanel;
    /** What's there instead of the thread, or null. */
    private Panel panel;

    AssistantScreen(Threads threads, Pages pages, Settings settings, Sounds sounds) {
        this.threads = threads;
        this.pages = pages;
        this.settings = settings;
        this.sounds = sounds;
        account = threads.account;
        settingsPanel = new SettingsPanel(this, account, settings);
        usagePanel = new UsagePanel(this, account);
        skin.read();
        talk = threads.all().stream().findFirst().orElse(null);
        ((IReloadableResourceManager) Minecraft.getMinecraft().getResourceManager())
                .registerReloadListener(manager -> stale = true);
    }

    boolean shows(Threads.Talk one) {
        return talk == one && panel == null;
    }

    void show(Threads.Talk next) {
        show((Panel) null);
        if (next == talk) return;
        talk = next;
        forget();
        deleting = null;
        toEnd();
    }

    /** Shows what belongs to the world that's open now, and not what was there in the last one. */
    void arrive() {
        show(threads.all().stream().findFirst().orElse(null));
        composer.set("");
        sideScroll = 0;
    }

    /** @param next null for the open thread */
    private void show(Panel next) {
        if (next == panel) return;
        panel = next;
        choosingModel = false;
        letGo();
        if (next == null) {
            toEnd();
            return;
        }
        following = false;
        scroll = 0;
        scrolled = 0;
        if (next == settingsPanel) settingsPanel.open();
        else usagePanel.open();
    }

    /** The first time, the chat opens on its settings, and goes on by itself once it works. */
    private void followAccount() {
        if (account.takeNeeded() && panel != settingsPanel) {
            // What they just asked goes back in the box, to send again after.
            String refused = account.takeRefused();
            if (refused != null && composer.text().isBlank()) composer.set(refused);
            show(settingsPanel);
        }
        if (account.takeReady() && panel == settingsPanel) show((Panel) null);
    }

    private void forget() {
        letGo();
        documents.clear();
        opened.clear();
        picking.clear();
        for (var picture : pictures.values()) if (picture != null) picture.delete();
        pictures.clear();
        huds.clear();
    }

    /** Lets go of the mouse, and of the worlds the models are in. GuideNH makes those again when a model is drawn. */
    private void letGo() {
        release();
        hover(null, 0, 0);
        shown.clear();
        for (var each : documents.values())
            if (each.guide != null) each.guide.compiled().releaseRuntimeScenes();
    }

    private void toEnd() {
        following = true;
        scroll = furthest = Integer.MAX_VALUE;
        scrolled = -1;
    }

    /** Runs something at the chat's own GUI scale. A screen it opened is laid out again at the game's. */
    private void scaled(Runnable work) {
        int before = mc.gameSettings.guiScale;
        mc.gameSettings.guiScale = settings.scale();
        try {
            work.run();
        } finally {
            mc.gameSettings.guiScale = before;
        }
        if (resized) {
            resized = false;
            setWorldAndResolution(mc, width, heightInGame);
        }
        if (mc.currentScreen == null || mc.currentScreen == this) return;
        var screen = new ScaledResolution(mc, mc.displayWidth, mc.displayHeight);
        mc.currentScreen.setWorldAndResolution(mc, screen.getScaledWidth(), screen.getScaledHeight());
    }

    @Override
    public void setWorldAndResolution(Minecraft game, int wide, int tall) {
        heightInGame = tall;
        int before = game.gameSettings.guiScale;
        game.gameSettings.guiScale = settings.scale();
        var own = new ScaledResolution(game, game.displayWidth, game.displayHeight);
        game.gameSettings.guiScale = before;
        super.setWorldAndResolution(game, own.getScaledWidth(), own.getScaledHeight());
    }

    private void resize(int by) {
        settings.resize(by);
        scrolled = -1;
        resized = true;
    }

    @Override
    public void initGui() {
        Keyboard.enableRepeatEvents(true);
        readPages();
        if (account.state() == null || account.isMissing()) account.look();
    }

    @Override
    public void onGuiClosed() {
        Keyboard.enableRepeatEvents(false);
        letGo();
    }

    @Override
    public boolean doesGuiPauseGame() {
        return false;
    }

    @Override
    public void updateScreen() {
        if (++ticks % 40 == 0) readPages();
    }

    private void readPages() {
        try {
            titles = pages.titles();
        } catch (IOException broken) {
            GtnhAssistant.log(Level.ERROR, "The pages can't be read", broken);
        }
    }

    private void send(String question) {
        if (question.isBlank() || talk != null && talk.isWorking()) return;
        talk = threads.ask(talk, question);
        composer.set("");
        sounds.sent();
        toEnd();
    }

    // Drawing

    @Override
    public void drawScreen(int mouseX, int mouseY, float partial) {
        // Dimmed as behind the inventory, at the game's scale.
        var screen = new ScaledResolution(mc, mc.displayWidth, mc.displayHeight);
        drawGradientRect(0, 0, screen.getScaledWidth(), screen.getScaledHeight(), 0xC0101010, 0xD0101010);
        scaled(() -> {
            mc.entityRenderer.setupOverlayRendering();
            var mouse = mouse();
            drawChat(mouse[0], mouse[1]);
            if (choosingModel) drawModels();
        });
        mc.entityRenderer.setupOverlayRendering();
    }

    private void drawChat(int mouseX, int mouseY) {
        spots.clear();
        shown.clear();
        hint = null;
        if (stale) {
            forget();
            skin.read();
        }
        stale = false;
        if (turning != null) turning.pollDrag();
        if (talk != null && threads.byId(talk.id) == null) forgetTalk();
        followAccount();
        long now = System.nanoTime();
        float passed = Math.min(0.1f, (now - frame) / 1e9f);
        frame = now;

        GL11.glDisable(GL11.GL_DEPTH_TEST);
        windowWidth = Math.min(LARGEST_WIDTH, width - 2 * Math.max(4, width / 32));
        windowHeight = Math.min(LARGEST_HEIGHT, height - 2 * Math.max(4, height / 36));
        windowX = (width - windowWidth) / 2;
        windowY = (height - windowHeight) / 2;
        int top = windowY + TITLE, bottom = windowY + windowHeight - EDGE;
        int sideWidth = side ? Math.clamp(windowWidth * 27 / 100, 104, 180) : 0;
        wellX = windowX + EDGE + (side ? sideWidth + BETWEEN : 0);
        wellWidth = windowX + windowWidth - EDGE - wellX;
        layoutComposer(bottom);
        int wellBottom = panel == null ? composerY - BETWEEN : bottom;
        viewTop = top + Skin.BORDER;
        viewHeight = Math.max(10, wellBottom - Skin.BORDER - viewTop);
        int column = Math.min(WIDEST, wellWidth - 32);

        skin.window(windowX, windowY, windowWidth, windowHeight);
        skin.well(wellX, top, wellWidth, wellBottom - top);
        drawThread(wellX + (wellWidth - column) / 2, column, passed);
        drawThumb();
        drawTitle(mouseX, mouseY);
        if (panel == null) drawComposer(mouseX, mouseY);
        if (side) drawSide(windowX + EDGE, top, sideWidth, bottom - top, mouseX, mouseY);
        hover(turning != null ? turning : scene(mouseX, mouseY), mouseX, mouseY);
        if (hint != null) drawHoveringText(List.of(hint), mouseX, mouseY, fontRendererObj);
        else if (inThread(mouseX, mouseY) && turning == null) drawTooltip(mouseX, mouseY);
        GL11.glDisable(GL11.GL_LIGHTING);
        GL11.glEnable(GL11.GL_DEPTH_TEST);
        GL11.glColor4f(1, 1, 1, 1);
    }

    FontRenderer font() {
        return fontRendererObj;
    }

    void hint(String about) {
        hint = about;
    }

    private void drawTitle(int mouseX, int mouseY) {
        int y = windowY + 5, text = windowY + 7;
        int color = titleButton(
                windowX + EDGE + 1,
                y,
                side ? "Hide the threads" : "Show the threads",
                true,
                mouseX,
                mouseY,
                () -> side = !side);
        int x = windowX + EDGE + 4;
        drawRect(x, y + 3, x + 7, y + 4, color);
        drawRect(x, y + 8, x + 7, y + 9, color);
        drawRect(x, y + 3, x + 1, y + 9, color);
        drawRect(x + 2, y + 3, x + 3, y + 9, color);
        drawRect(x + 6, y + 3, x + 7, y + 9, color);

        int right = windowX + windowWidth - EDGE - 13;
        titleButton(right, y, "x", "Close", true, mouseX, mouseY, this::close);
        titleButton(
                right - 17,
                y,
                "+",
                "Larger text (Ctrl and +)",
                settings.fits(settings.scale() + 1),
                mouseX,
                mouseY,
                () -> resize(1));
        titleButton(
                right - 31,
                y,
                "-",
                "Smaller text (Ctrl and -)",
                settings.fits(settings.scale() - 1),
                mouseX,
                mouseY,
                () -> resize(-1));
        int from = side ? wellX + 3 : windowX + EDGE + 19;
        if (side)
            fontRendererObj.drawString(
                    shorten("GTNH Assistant", wellX - windowX - EDGE - 22), windowX + EDGE + 19, text, skin.title());
        fontRendererObj.drawString(
                shorten(panel != null ? panel.title() : talk == null ? "New chat" : talk.title, right - 38 - from),
                from,
                text,
                skin.title());
    }

    private void titleButton(
            int x, int y, String label, String about, boolean on, int mouseX, int mouseY, Runnable click) {
        int color = titleButton(x, y, about, on, mouseX, mouseY, click);
        fontRendererObj.drawString(label, x + 7 - (fontRendererObj.getStringWidth(label) + 1) / 2, y + 2, color);
    }

    /** @return the color for what goes on it */
    private int titleButton(int x, int y, String about, boolean on, int mouseX, int mouseY, Runnable click) {
        boolean over = on && button(x, y, 13, 12, mouseX, mouseY, click);
        var state = !on ? Skin.State.OFF : over ? Skin.State.LIT : Skin.State.NORMAL;
        Skin.button(x, y, 13, 12, state);
        if (over) hint = about;
        return state.label();
    }

    private void drawSide(int x, int y, int wide, int tall, int mouseX, int mouseY) {
        skin.well(x, y, wide, tall);
        int left = x + Skin.BORDER + 1, room = wide - 2 * Skin.BORDER - 2;
        boolean fresh = button(left, y + 5, room, 16, mouseX, mouseY, () -> show((Threads.Talk) null));
        var state = fresh ? Skin.State.LIT : Skin.State.NORMAL;
        Skin.button(left, y + 5, room, 16, state);
        fontRendererObj.drawStringWithShadow("+ New chat", left + 5, y + 9, state.label());

        int foot = y + tall - Skin.BORDER - 17;
        icon(GEAR, "Settings", settingsPanel, left, foot, mouseX, mouseY);
        icon(BARS, "Usage", usagePanel, left + 18, foot, mouseX, mouseY);

        int top = y + 24, bottom = foot - 2;
        clip(x, top, wide, bottom - top);
        int at = top - sideScroll;
        // Behind the clip, so rows scrolled out of the well can't be clicked.
        int over = mouseY >= top && mouseY < bottom ? mouseY : Integer.MIN_VALUE;
        at = label("Threads", left, at);
        var all = threads.all();
        if (all.isEmpty()) {
            fontRendererObj.drawString("None yet", left + 5, at + 3, DIM);
            at += ROW;
        }
        for (var each : all) {
            if (at + ROW > top && at < bottom) thread(each, left, at, room, mouseX, over);
            at += ROW;
        }
        if (!titles.isEmpty()) {
            at = label("Pages", left, at + 6);
            for (var page : titles.entrySet()) {
                if (at + ROW > top && at < bottom) {
                    int color = row(left, at, room, false, mouseX, over, () -> pages.openSoon(page.getKey()));
                    fontRendererObj.drawString(shorten(page.getValue(), room - 10), left + 5, at + 3, color);
                }
                at += ROW;
            }
        }
        unclip();
        sideFurthest = Math.max(0, at + sideScroll + 4 - bottom);
        sideScroll = Math.clamp(sideScroll, 0, sideFurthest);
    }

    /** A button for a panel. It goes back to the thread when that's open already. */
    private void icon(String[] shape, String about, Panel to, int x, int y, int mouseX, int mouseY) {
        boolean open = panel == to, over = button(x, y, 16, 16, mouseX, mouseY, () -> show(open ? null : to));
        if (over || open) Skin.button(x, y, 16, 16, Skin.State.LIT);
        if (over) hint = about;
        int color = over || open ? Skin.State.LIT.label() : SOFT;
        int left = x + (16 - shape[0].length()) / 2, top = y + (16 - shape.length) / 2;
        for (int row = 0; row < shape.length; row++)
            for (int at = 0; at < shape[row].length(); at++)
                if (shape[row].charAt(at) == '#') drawRect(left + at, top + row, left + at + 1, top + row + 1, color);
    }

    private int label(String text, int x, int y) {
        fontRendererObj.drawString(text, x + 5, y + 3, DIM);
        return y + 14;
    }

    /** @return the color for its text */
    private int row(int x, int y, int wide, boolean open, int mouseX, int mouseY, Runnable click) {
        boolean over = button(x, y, wide, ROW - 1, mouseX, mouseY, click);
        if (!open && !over) return SOFT;
        var state = over ? Skin.State.LIT : Skin.State.NORMAL;
        Skin.button(x, y, wide, ROW - 1, state);
        return state.label();
    }

    private void thread(Threads.Talk each, int x, int y, int wide, int mouseX, int mouseY) {
        int text = row(x, y, wide, each == talk && panel == null, mouseX, mouseY, () -> show(each));
        boolean over = mouseX >= x && mouseX < x + wide && mouseY >= y && mouseY < y + ROW - 1;
        if (!over && each.id.equals(deleting)) deleting = null;
        String note =
                each.id.equals(deleting) ? "Delete?" : over ? "x" : each.isWorking() ? "Working" : ago(each.updated);
        int noteWidth = fontRendererObj.getStringWidth(note), noteX = x + wide - 5 - noteWidth;
        int color =
                each.id.equals(deleting) ? RED : each.isWorking() && !over ? BLUE : over || each == talk ? SOFT : DIM;
        if (over
                && button(noteX - 4, y, noteWidth + 8, ROW - 1, mouseX, mouseY, () -> delete(each))
                && deleting == null) color = TEXT;
        fontRendererObj.drawString(note, noteX, y + 3, color);
        fontRendererObj.drawString(shorten(each.title, noteX - x - 11), x + 5, y + 3, text);
    }

    /** The first click asks, and the second one deletes. */
    private void delete(Threads.Talk each) {
        if (!each.id.equals(deleting)) {
            deleting = each.id;
            return;
        }
        deleting = null;
        threads.delete(each);
        if (each == talk) forgetTalk();
    }

    /** For when the open thread is gone. A panel stays open. */
    private void forgetTalk() {
        talk = null;
        forget();
        if (panel == null) toEnd();
    }

    private static String ago(long then) {
        long minutes = Math.max(0, System.currentTimeMillis() - then) / 60_000;
        if (minutes < 1) return "now";
        if (minutes < 60) return minutes + "m";
        return minutes < 24 * 60 ? minutes / 60 + "h" : minutes / (24 * 60) + "d";
    }

    private String shorten(String text, int room) {
        if (fontRendererObj.getStringWidth(text) <= room) return text;
        return fontRendererObj
                        .trimStringToWidth(text, room - fontRendererObj.getStringWidth("..."))
                        .stripTrailing() + "...";
    }

    private void layoutComposer(int bottom) {
        composerX = wellX;
        composerWidth = wellWidth;
        composerHeight = Math.max(2 * Composer.LINE, composer.layout(wellWidth - 20)) + 32;
        composerY = bottom - composerHeight;
    }

    private void drawComposer(int mouseX, int mouseY) {
        skin.well(composerX, composerY, composerWidth, composerHeight);
        composer.draw(
                composerX + 10,
                composerY + 8,
                choosing() ? "Pick an answer above, or type your own" : "Ask about your world, a recipe or a build",
                suggestion());
        boolean working = talk != null && talk.isWorking();
        boolean ready = working || !composer.text().isBlank();
        String label = working ? "Stop" : "Send";
        int wide = 36,
                x = composerX + composerWidth - Skin.BORDER - 2 - wide,
                y = composerY + composerHeight - Skin.BORDER - 17;
        boolean over = ready
                && button(x, y, wide, 15, !working, mouseX, mouseY, () -> {
                    if (working) threads.stop(talk);
                    else send(composer.text());
                });
        var state = !ready ? Skin.State.OFF : over ? Skin.State.LIT : Skin.State.NORMAL;
        Skin.button(x, y, wide, 15, state);
        fontRendererObj.drawStringWithShadow(
                label, x + (wide - fontRendererObj.getStringWidth(label)) / 2, y + 3, state.label());
        String model = (settings.model().isEmpty() ? "Default" : name(settings.model()))
                + (settings.reasoning().isEmpty() ? "" : ", " + Settings.REASONING.get(settings.reasoning()));
        int room = fontRendererObj.getStringWidth(model) + 12, left = x - 3 - room;
        boolean lit = button(left, y, room, 15, mouseX, mouseY, () -> choosingModel = true) || choosingModel;
        if (lit) Skin.button(left, y, room, 15, Skin.State.LIT);
        fontRendererObj.drawString(model, left + 6, y + 3, lit ? Skin.State.LIT.label() : SOFT);
        if (lit && !choosingModel) hint = "Model and reasoning";
    }

    /** The models and how long to think, over the rest. A click anywhere else closes it. */
    private void drawModels() {
        var mouse = pointer();
        spots.add(new Spot(0, 0, width, height, true, () -> choosingModel = false));
        var models = new LinkedHashMap<String, String>();
        models.put("", "Default");
        for (String each : settings.models()) models.put(each, name(each));
        var reasoning = new LinkedHashMap<String, String>();
        reasoning.put("", "Default");
        reasoning.putAll(Settings.REASONING);
        int first = Math.max(90, widest(models)), second = Math.max(80, widest(reasoning));
        int wide = first + second + 2 * EDGE + 3 * Skin.BORDER,
                tall = Math.max(models.size(), reasoning.size()) * ROW + 16 + 2 * EDGE + 2 * Skin.BORDER;
        int x = composerX + composerWidth - wide, y = Math.max(2, composerY - 2 - tall);
        spots.add(new Spot(x, y, wide, tall, true, () -> {}));
        drawRect(x + 2, y + 2, x + wide - 2, y + tall - 2, 0xFF141416);
        skin.window(x, y, wide, tall);
        skin.well(x + EDGE, y + EDGE, wide - 2 * EDGE, tall - 2 * EDGE);
        int left = x + EDGE + Skin.BORDER, top = y + EDGE + Skin.BORDER;
        choices("Model", models, settings.model(), left, top, first, mouse, settings::useModel);
        choices(
                "Reasoning",
                reasoning,
                settings.reasoning(),
                left + first + Skin.BORDER,
                top,
                second,
                mouse,
                settings::useReasoning);
    }

    private int widest(Map<String, String> names) {
        return names.values().stream()
                        .mapToInt(fontRendererObj::getStringWidth)
                        .max()
                        .orElse(0)
                + 14;
    }

    private void choices(
            String title,
            Map<String, String> names,
            String chosen,
            int x,
            int y,
            int wide,
            int[] mouse,
            Consumer<String> choose) {
        y = label(title, x, y);
        for (var each : names.entrySet()) {
            int text = row(
                    x, y, wide, each.getKey().equals(chosen), mouse[0], mouse[1], () -> choose.accept(each.getKey()));
            fontRendererObj.drawString(each.getValue(), x + 5, y + 3, text);
            y += ROW;
        }
    }

    /** What the player likely types next in the open thread, or null. */
    private String suggestion() {
        return talk == null || talk.isWorking() || talk.turns.isEmpty() || choosing()
                ? null
                : talk.turns.getLast().next;
    }

    /** Whether the open thread waits for the player to pick something. */
    private boolean choosing() {
        return talk != null
                && !talk.isWorking()
                && !talk.turns.isEmpty()
                && talk.turns.getLast().asks();
    }

    /** claude-opus-5-6 as Opus 5.6. */
    static String name(String model) {
        var parts = model.split("-");
        if (parts.length < 4) return model;
        return Character.toUpperCase(parts[1].charAt(0)) + parts[1].substring(1) + " " + parts[2] + "." + parts[3];
    }

    private void drawThread(int x, int wide, float passed) {
        clipThread();
        if (panel == null && talk == null) {
            drawIdeas(x, wide);
            unclip();
            return;
        }
        // Heights first: the scroll depends on them.
        int end = drawContent(x, wide, 0, false);
        furthest = Math.max(0, end - viewHeight);
        if (following || panel == null && scroll >= furthest) {
            following = true;
            scroll = furthest;
        }
        scroll = Math.clamp(scroll, 0, furthest);
        if (scrolled < 0) scrolled = scroll;
        scrolled += (scroll - scrolled) * (1 - (float) Math.exp(-22 * passed));
        if (Math.abs(scroll - scrolled) < 0.5f) scrolled = scroll;
        drawContent(x, wide, viewTop - Math.round(scrolled), true);
        unclip();
    }

    private int drawContent(int x, int wide, int y, boolean draw) {
        return panel == null ? drawTurns(x, wide, y, draw) : panel.draw(x, wide, y, draw) + 10;
    }

    /** Questions to start with, about what the player is up to. A click puts one in the box, to change it first. */
    private void drawIdeas(int x, int wide) {
        String ask = "What do you want to know?";
        int y = viewTop + Math.max(6, viewHeight / 2 - 50);
        fontRendererObj.drawString(ask, x + (wide - fontRendererObj.getStringWidth(ask)) / 2, y, TEXT);
        y += 20;
        var ideas = threads.ideas();
        if (ideas.isEmpty()) {
            String looking = "Looking at what you're up to";
            fontRendererObj.drawString(
                    looking + dots(), x + (wide - fontRendererObj.getStringWidth(looking)) / 2, y + 4, DIM);
        }
        var mouse = mouse();
        for (String idea : ideas) {
            String label = shorten(idea, wide - 16);
            int room = fontRendererObj.getStringWidth(label) + 16, left = x + (wide - room) / 2;
            boolean over = visible(y, 16) && button(left, y, room, 16, mouse[0], mouse[1], () -> composer.set(idea));
            var state = over ? Skin.State.LIT : Skin.State.NORMAL;
            Skin.button(left, y, room, 16, state);
            fontRendererObj.drawStringWithShadow(label, left + 8, y + 4, state.label());
            y += 20;
        }
    }

    /** Lays the turns out from {@code y} down, and draws them when asked to. @return where they end */
    private int drawTurns(int x, int wide, int y, boolean draw) {
        y += 8;
        for (var turn : talk.turns) {
            y = drawQuestion(turn.question, x, wide, y, draw) + 9;
            boolean working = turn.ended == 0;
            if (draw && visible(y, 14)) {
                String about = (working ? "Working for " : "Worked for ")
                        + time((working ? System.currentTimeMillis() : turn.ended) - turn.started);
                fontRendererObj.drawString(turn.model == null ? about : about + ", " + name(turn.model), x, y, DIM);
                drawRect(x, y + 12, x + wide, y + 13, Skin.LINE);
            }
            y += 13 + GAP;
            for (var part : turn.parts) {
                if (part.isTool()) {
                    y += drawSteps(part, working && part == turn.parts.getLast(), x, wide, y, draw) + GAP;
                    continue;
                }
                if (part.view != null && part.view.ask != null) {
                    y = drawAsk(turn, part, x, wide, y, draw) + GAP;
                    continue;
                }
                if (part.view != null && part.view.changes != null) {
                    y += drawChanges(part, !working, x, wide, y, draw) + GAP;
                    continue;
                }
                if (part.view != null && part.view.closed && !opened.contains(part)) {
                    y += drawClosed(part, x, wide, y, draw) + GAP;
                    continue;
                }
                if (part.view != null) {
                    y += drawView(part, x, wide, y, draw) + GAP;
                    continue;
                }
                var document = document(part, wide);
                int tall = document.getContentHeight();
                if (draw && visible(y - PADDING, tall)) draw(document, x - PADDING, y - PADDING, wide + 2 * PADDING);
                y += Math.max(0, tall - 2 * PADDING) + GAP;
            }
            if (working && isThinking(turn)) {
                if (draw && visible(y, 9)) tool((turn.waiting == null ? "Thinking" : turn.waiting) + dots(), x, y, DIM);
                y += 9 + GAP;
            }
            if (turn.error != null) {
                for (Object line : fontRendererObj.listFormattedStringToWidth(turn.error, wide)) {
                    if (draw && visible(y, 9))
                        fontRendererObj.drawString((String) line, x, y, turn.error.equals("Stopped.") ? DIM : RED);
                    y += 10;
                }
                y += GAP;
                if (turn == talk.turns.getLast() && !turn.error.equals("Stopped."))
                    y = drawRetry(turn, x, y, draw) + GAP;
            }
            y += 10;
        }
        return y;
    }

    /** Asks the same again. @return where it ends */
    private int drawRetry(Threads.Turn turn, int x, int y, boolean draw) {
        if (!draw || !visible(y, 16)) return y + 16;
        String label = "Try again";
        int room = fontRendererObj.getStringWidth(label) + 16;
        boolean over = buttonInside(x, y, room, 16, true, mouse(), () -> {
            threads.ask(talk, turn.question);
            sounds.sent();
            toEnd();
        });
        var state = over ? Skin.State.LIT : Skin.State.NORMAL;
        Skin.button(x, y, room, 16, state);
        fontRendererObj.drawStringWithShadow(label, x + 8, y + 4, state.label());
        return y + 16;
    }

    boolean visible(int y, int tall) {
        return y + tall > viewTop && y < viewTop + viewHeight;
    }

    void tool(String text, int x, int y, int color) {
        drawRect(x + 2, y + 2, x + 5, y + 5, color);
        fontRendererObj.drawString(text, x + 12, y, color);
    }

    static String dots() {
        return ".".repeat((int) (System.currentTimeMillis() / 400 % 4));
    }

    /** Whether nothing else shows that it's still going: no step that runs, and no text coming in. */
    private static boolean isThinking(Threads.Turn turn) {
        if (turn.parts.isEmpty()) return true;
        var last = turn.parts.getLast();
        if (last.isTool()) return last.steps == null || last.steps.stream().allMatch(step -> step.took != null);
        return !"text".equals(last.kind) || System.currentTimeMillis() - turn.heard > QUIET;
    }

    /**
     * What the assistant did between two pieces of text. While it's at it, that's a line for each step. After that it's
     * one line, and a click shows the rest. @return its height
     */
    private int drawSteps(Threads.Part part, boolean isLive, int x, int wide, int y, boolean draw) {
        int count = part.steps == null ? 0 : part.steps.size(), top = y;
        boolean isOpen = opened.contains(part);
        if (!isLive || count == 0) {
            if (draw && visible(y, 9)) {
                boolean over = count > 1
                        && buttonInside(x, y - 2, wide, 13, false, mouse(), () -> {
                            if (!opened.remove(part)) opened.add(part);
                            following = false;
                        });
                int color = over ? TEXT : SOFT;
                if (count > 1) fontRendererObj.drawString(isOpen ? "-" : "+", x + 1, y, color);
                else drawRect(x + 2, y + 2, x + 5, y + 5, color);
                fontRendererObj.drawString(isOpen ? count + " steps" : shorten(part.text, wide - 14), x + 12, y, color);
            }
            if (!isOpen) return 9;
            y += STEP;
        }
        int left = isLive ? x : x + 12, from = isLive ? Math.max(0, count - LIVE_STEPS) : 0;
        if (from > 0) {
            if (draw && visible(y, 9)) fontRendererObj.drawString("+ " + from + " before that", left + 12, y, DIM);
            y += STEP;
        }
        for (var step : part.steps.subList(from, count)) {
            boolean runs = isLive && step.took == null;
            if (draw && visible(y, 9)) {
                long took = step.took != null ? step.took : runs ? System.currentTimeMillis() - step.since : 0;
                String time = took < 2000 ? "" : time(took);
                int room = x + wide - left - 14 - (time.isEmpty() ? 0 : fontRendererObj.getStringWidth(time) + 10);
                tool(shorten(step.text, room - (runs ? 8 : 0)) + (runs ? dots() : ""), left, y, runs ? BLUE : SOFT);
                if (!time.isEmpty())
                    fontRendererObj.drawString(time, x + wide - fontRendererObj.getStringWidth(time), y, DIM);
            }
            y += STEP;
        }
        return y - top - (STEP - 9);
    }

    private static String time(long millis) {
        long seconds = Math.max(1, millis / 1000);
        return seconds < 60 ? seconds + "s" : seconds / 60 + "m " + seconds % 60 + "s";
    }

    private int drawQuestion(String question, int x, int wide, int y, boolean draw) {
        var lines = new ArrayList<String>();
        int widest = 0;
        for (Object line : fontRendererObj.listFormattedStringToWidth(question, wide * 3 / 4 - 16)) {
            lines.add((String) line);
            widest = Math.max(widest, fontRendererObj.getStringWidth((String) line));
        }
        int tall = lines.size() * 10 + 11;
        if (draw && visible(y, tall)) {
            int left = x + wide - widest - 16;
            Skin.button(left, y, widest + 16, tall, Skin.State.OFF);
            for (int i = 0; i < lines.size(); i++)
                fontRendererObj.drawString(lines.get(i), left + 8, y + 6 + i * 10, TEXT);
        }
        return y + tall;
    }

    /**
     * Questions with a button for each option. A click sends the answer when there's one thing to pick, and otherwise
     * there's a button to send them all. Later on, it shows what was picked. @return where it ends
     */
    private int drawAsk(Threads.Turn turn, Threads.Part part, int x, int wide, int y, boolean draw) {
        var asked = part.view.ask;
        boolean open = turn.ended != 0 && turn == talk.turns.getLast();
        boolean atOnce = asked.size() == 1 && !asked.getFirst().many;
        var picked = turn.picked != null ? turn.picked : picking.get(part);
        if (picked == null) {
            picked = new ArrayList<>();
            for (int i = 0; i < asked.size(); i++) picked.add(new ArrayList<>());
            if (open) picking.put(part, picked);
        }
        var picks = picked;
        var mouse = mouse();
        for (int i = 0; i < asked.size(); i++) {
            var ask = asked.get(i);
            for (Object line : fontRendererObj.listFormattedStringToWidth(ask.question, wide)) {
                if (draw && visible(y, 9)) fontRendererObj.drawString((String) line, x, y, TEXT);
                y += 10;
            }
            y += 3;
            var mine = picks.get(i);
            for (int at = 0; at < ask.options.size(); at++) {
                int option = at;
                y = drawOption(
                                ask.options.get(at),
                                mine.contains(at),
                                !atOnce || turn.picked != null,
                                open,
                                atOnce,
                                x,
                                wide,
                                y,
                                draw,
                                mouse,
                                () -> {
                                    if (mine.contains(option)) mine.remove(Integer.valueOf(option));
                                    else {
                                        if (!ask.many) mine.clear();
                                        mine.add(option);
                                    }
                                    if (atOnce) sendPicked(asked, picks);
                                })
                        + 2;
            }
            y += 6;
        }
        if (atOnce || !open) return y - 8;
        boolean ready = picks.stream().noneMatch(List::isEmpty);
        if (draw && visible(y, 16)) {
            String label = asked.size() == 1 ? "Send answer" : "Send answers";
            int room = fontRendererObj.getStringWidth(label) + 16;
            boolean over = ready && buttonInside(x, y, room, 16, true, mouse, () -> sendPicked(asked, picks));
            var state = !ready ? Skin.State.OFF : over ? Skin.State.LIT : Skin.State.NORMAL;
            Skin.button(x, y, room, 16, state);
            fontRendererObj.drawStringWithShadow(label, x + 8, y + 4, state.label());
        }
        return y + 16;
    }

    private int drawOption(
            Threads.Option option,
            boolean picked,
            boolean boxes,
            boolean open,
            boolean quiet,
            int x,
            int wide,
            int y,
            boolean draw,
            int[] mouse,
            Runnable click) {
        int left = boxes ? 21 : 8;
        var label = fontRendererObj.listFormattedStringToWidth(option.label, wide - left - 8);
        var about = option.about == null
                ? List.of()
                : fontRendererObj.listFormattedStringToWidth(option.about, wide - left - 8);
        int tall = 7 + 10 * (label.size() + about.size());
        if (!draw || !visible(y, tall)) return y + tall;
        boolean over = open && buttonInside(x, y, wide, tall, quiet, mouse, click);
        var state = over ? Skin.State.LIT : open || picked ? Skin.State.NORMAL : Skin.State.OFF;
        Skin.button(x, y, wide, tall, state);
        if (boxes) {
            int top = y + 3;
            drawRect(x + 8, top, x + 17, top + 9, 0xFFA0A0A0);
            drawRect(x + 9, top + 1, x + 16, top + 8, 0xFF000000);
            if (picked) drawRect(x + 11, top + 3, x + 14, top + 6, Skin.State.LIT.label());
        }
        int line = y + 4;
        for (Object text : label) {
            fontRendererObj.drawStringWithShadow((String) text, x + left, line, state.label());
            line += 10;
        }
        for (Object text : about) {
            fontRendererObj.drawStringWithShadow((String) text, x + left, line, open || picked ? 0xFFD4D4D4 : DIM);
            line += 10;
        }
        return y + tall;
    }

    private void sendPicked(List<Threads.Ask> asked, List<List<Integer>> picks) {
        if (talk == null || talk.isWorking()) return;
        threads.pick(talk, asked, picks);
        sounds.sent();
        toEnd();
    }

    /** The button for a view that isn't open. @return its height */
    private int drawClosed(Threads.Part part, int x, int wide, int y, boolean draw) {
        if (!draw || !visible(y, 16)) return 16;
        String label = shorten("Show " + part.text, wide - 16);
        int room = fontRendererObj.getStringWidth(label) + 16;
        boolean over = buttonInside(x, y, room, 16, false, mouse(), () -> {
            opened.add(part);
            // It opens where the button was, instead of moving up with the end of the thread.
            following = false;
        });
        var state = over ? Skin.State.LIT : Skin.State.NORMAL;
        Skin.button(x, y, room, 16, state);
        fontRendererObj.drawStringWithShadow(label, x + 8, y + 4, state.label());
        return 16;
    }

    /** A card with a model, a picture or something else to look at. @return its height */
    private int drawView(Threads.Part part, int x, int wide, int y, boolean draw) {
        int room = wide - 2 * INSET, tall;
        LytDocument document = null;
        PictureScreen.Texture picture = null;
        float size = 0;
        boolean loading = false;
        if (part.view.picture != null) {
            if (!pictures.containsKey(part)) pictures.put(part, texture(part));
            picture = pictures.get(part);
            if (picture != null)
                size = Math.min(
                        1f / DisplayScale.scaleFactor(),
                        Math.min((float) room / picture.width(), (float) TALLEST_PICTURE / picture.height()));
            tall = picture == null ? 9 : Math.round(picture.height() * size);
        } else {
            document = document(part, room);
            tall = document.getContentHeight() - 2 * PADDING;
            // GuideNH builds a model over the next ticks. The card has about its height until then.
            var coming = coming(document);
            loading = coming != null;
            if (loading) tall = coming.height * Math.min(coming.width, room) / coming.width;
        }
        int whole = BAR + tall + INSET;
        if (!draw || !visible(y, whole)) return whole;

        var mouse = mouse();
        drawRect(x, y, x + wide, y + whole, Skin.LINE);
        drawRect(x + 1, y + 1, x + wide - 1, y + whole - 1, 0xC0101012);
        String action = "Expand";
        int actionX = x + wide - 7 - fontRendererObj.getStringWidth(action);
        int titleEnd = actionX;
        if (part.view.closed) {
            titleEnd -= 14 + fontRendererObj.getStringWidth("Hide");
            boolean over = buttonInside(titleEnd - 5, y, actionX - titleEnd, BAR, false, mouse, () -> {
                opened.remove(part);
                following = false;
            });
            fontRendererObj.drawString("Hide", titleEnd, y + 5, over ? TEXT : SOFT);
        }
        fontRendererObj.drawString(shorten(part.text, titleEnd - x - 16), x + 7, y + 5, TEXT);
        if (part.view.picture == null || picture != null) {
            var texture = picture;
            Runnable expand = () -> {
                if (texture == null) pages.expand(part.text, part.view, this, heightInGame);
                else mc.displayGuiScreen(new PictureScreen(this, part.text, texture));
            };
            boolean over = buttonInside(actionX - 5, y, wide - (actionX - 5 - x), BAR, false, mouse, expand);
            if (picture != null) over |= buttonInside(x, y + BAR, wide, tall + INSET, false, mouse, expand);
            fontRendererObj.drawString(action, actionX, y + 5, over ? TEXT : SOFT);
        }
        int top = y + BAR;
        if (loading) {
            String text = "Loading" + ".".repeat((int) (System.currentTimeMillis() / 400 % 4));
            fontRendererObj.drawString(
                    text, x + (wide - fontRendererObj.getStringWidth("Loading...")) / 2, top + tall / 2 - 4, DIM);
        } else if (document != null) {
            draw(document, x + INSET - PADDING, top - PADDING, room + 2 * PADDING);
        } else if (picture != null) {
            float across = picture.width() * size;
            picture.draw(x + (wide - across) / 2, top, across, picture.height() * size);
        } else {
            fontRendererObj.drawString("This picture can't be read.", x + 7, top, DIM);
        }
        return whole;
    }

    /**
     * A card with settings the assistant would change, and the button that does it. After that it has one to take it all
     * back, and one that measures what it did. @return its height
     */
    private int drawChanges(Threads.Part part, boolean isReady, int x, int wide, int y, boolean draw) {
        if (!draw) return layChanges(part, isReady, x, wide, y, false);
        int whole = layChanges(part, isReady, x, wide, y, false);
        if (!visible(y, whole)) return whole;
        drawRect(x, y, x + wide, y + whole, Skin.LINE);
        drawRect(x + 1, y + 1, x + wide - 1, y + whole - 1, 0xC0101012);
        return layChanges(part, isReady, x, wide, y, true);
    }

    private int layChanges(Threads.Part part, boolean isReady, int x, int wide, int y, boolean draw) {
        var view = part.view;
        var tuner = threads.tuner;
        int top = y, left = x + 7, room = wide - 14;
        if (draw && visible(y, BAR)) fontRendererObj.drawString(shorten(part.text, room), left, y + 5, TEXT);
        y += BAR + 2;
        for (var each : view.changes) {
            String arrow = " > ";
            int to = fontRendererObj.getStringWidth(each.to), between = fontRendererObj.getStringWidth(arrow);
            int from = fontRendererObj.getStringWidth(each.from);
            // Long names of shader packs don't fit next to each other.
            boolean fits = fontRendererObj.getStringWidth(each.name) + 10 + from + between + to <= room;
            if (draw && visible(y, 9)) fontRendererObj.drawString(shorten(each.name, room), left, y, TEXT);
            if (!fits) y += 10;
            if (draw && visible(y, 9)) {
                String was = fits ? each.from : shorten(each.from, Math.max(0, room - 10 - between - to));
                int at = fits ? left + room - from - between - to : left + 10;
                fontRendererObj.drawString(was + arrow, at, y, DIM);
                at += fontRendererObj.getStringWidth(was) + between;
                fontRendererObj.drawString(shorten(each.to, left + room - at), at, y, Skin.State.LIT.label());
            }
            y += 10;
            var hud = each.lines == null ? null : hud(view);
            if (hud != null) {
                // As large as it is on the screen, and not as the chat's own text.
                float pixel = Math.round(mc.displayHeight / (float) heightInGame) / (float) DisplayScale.scaleFactor();
                y += hud.draw(each, left, y + 1, room, pixel, draw) + 3;
            }
            if (each.lines != null)
                for (String line : each.lines)
                    if (hud == null || line.startsWith("-") || line.endsWith(Hud.EMPTY))
                        y = lines(line, left, room, y, line.startsWith("+") ? Skin.State.LIT.label() : DIM, draw);
            if (each.why != null) y = lines(each.why, left, room, y, DIM, draw);
            y += 5;
        }
        var tried = view.tried;
        if (tried != null && tried.problem != null) y = lines(tried.problem, left, room, y, RED, draw) + 4;
        if (view.problem != null) y = lines(view.problem, left, room, y, RED, draw) + 4;
        if (view.stayed != null) y = lines(view.stayed, left, room, y, SOFT, draw) + 4;
        if (tried != null && !tuner.isApplying(view))
            y = lines(result(view, tuner), left, room, y, tuner.isMeasuring(view) ? BLUE : SOFT, draw) + 4;

        int at = left;
        if (tuner.isApplying(view)) at = cardButton(tried == null ? "Applying..." : "Undoing...", at, y, draw, null);
        else if (tried == null) {
            at = cardButton("Apply", at, y, draw, isReady && !tuner.isBusy() ? () -> tuner.apply(talk, view) : null);
            if (view.isHud()) at = cardButton("Preview", at, y, draw, () -> previewHud(view));
        } else {
            boolean isFree = !tuner.isBusy();
            at = cardButton("Undo", at, y, draw, isFree ? () -> tuner.undo(talk, view) : null);
            if (view.isHud()) return y + 16 + INSET - top;
            if (tuner.isMeasuring(view)) at = cardButton("Stop measuring", at, y, draw, tuner::stopMeasuring);
            else
                at = cardButton(
                        tried.after == null ? "Measure FPS" : "Measure again",
                        at,
                        y,
                        draw,
                        isFree ? () -> tuner.measure(talk, view) : null);
        }
        return y + 16 + INSET - top;
    }

    private HudPreview hud(Threads.View view) {
        if (!huds.containsKey(view)) huds.put(view, newHud(view));
        var out = huds.get(view);
        if (out != null) out.update(mc.displayWidth * heightInGame / mc.displayHeight, heightInGame);
        return out;
    }

    private static HudPreview newHud(Threads.View view) {
        try {
            return new HudPreview(view.changes);
        } catch (Api.Refused | IOException | LinkageError broken) {
            GtnhAssistant.log(Level.WARN, "The HUD on a card can't be shown", broken);
            return null;
        }
    }

    /** Over the game, with what's there now around it. */
    private void previewHud(Threads.View view) {
        // A new one, since the rest of the HUD can be another by now.
        var hud = newHud(view);
        if (hud == null) view.problem = "This can't be shown with the HUD you have now. The game's log says why.";
        else mc.displayGuiScreen(new HudPreview.Screen(this, hud));
    }

    /** What's known about how the game runs with a card's settings. */
    private static String result(Threads.View view, Tuner tuner) {
        var tried = view.tried;
        if (view.isHud() && tried.problem == null) return "Applied. Close the chat to see it.";
        if (tuner.isMeasuring(view)) return "Measuring. Keep the chat open and look at the same place" + dots();
        if (tried.after == null) return tried.problem == null ? "Applied." : "Applied, as far as it went.";
        String now = tried.after + " FPS now";
        // It could go faster than the limit, so the two say nothing about the settings.
        if (Tuner.isLimited(tried.after, tried.afterLimit)) now += ", which is all your FPS limit allows";
        return tried.before == null ? now + "." : tried.before + " FPS before, " + now + ".";
    }

    /** @return where it ends */
    private int lines(String text, int x, int wide, int y, int color, boolean draw) {
        for (Object line : fontRendererObj.listFormattedStringToWidth(text, wide)) {
            if (draw && visible(y, 9)) fontRendererObj.drawString((String) line, x, y, color);
            y += 10;
        }
        return y;
    }

    /** @param click null when it's off for now. @return where the next one goes */
    private int cardButton(String label, int x, int y, boolean draw, Runnable click) {
        int room = fontRendererObj.getStringWidth(label) + 16;
        if (!draw || !visible(y, 16)) return x + room + 3;
        boolean over = click != null && buttonInside(x, y, room, 16, false, mouse(), click);
        var state = click == null ? Skin.State.OFF : over ? Skin.State.LIT : Skin.State.NORMAL;
        Skin.button(x, y, room, 16, state);
        fontRendererObj.drawStringWithShadow(label, x + 8, y + 4, state.label());
        return x + room + 3;
    }

    /** A button in the thread, as far as it isn't scrolled out of view. */
    boolean buttonInside(int x, int y, int wide, int tall, boolean quiet, int[] mouse, Runnable click) {
        int top = Math.max(y, viewTop), bottom = Math.min(y + tall, viewTop + viewHeight);
        return bottom > top && button(x, top, wide, bottom - top, quiet, mouse[0], mouse[1], click);
    }

    private static PictureScreen.Texture texture(Threads.Part part) {
        try {
            return PictureScreen.Texture.of(part.view.picture);
        } catch (IOException | RuntimeException broken) {
            GtnhAssistant.log(Level.WARN, "A picture in the chat can't be read", broken);
            return null;
        }
    }

    /** A model GuideNH hasn't built yet. */
    private static SceneTagCompiler.ScenePlaceholder coming(LytNode node) {
        if (node instanceof SceneTagCompiler.ScenePlaceholder scene) return scene;
        for (LytNode child : node.getLifecycleChildren()) {
            var found = coming(child);
            if (found != null) return found;
        }
        return null;
    }

    /** Compiled once for each part. Its layout is redone when the width changes, or when a recipe in it has loaded. */
    private LytDocument document(Threads.Part part, int wide) {
        var document = documents.computeIfAbsent(part, AssistantScreen::compile).document;
        document.updateLayout(layout, wide + 2 * PADDING);
        return document;
    }

    private static Compiled compile(Threads.Part part) {
        String markdown = part.view == null ? part.text : part.view.markdown(SCENE_WIDTH, SCENE_HEIGHT);
        try {
            var guide = new AssistantGuide(markdown, part.view == null ? Map.of() : part.view.assets());
            var document = guide.compiled().document();
            if (Pages.errors(document).isEmpty()) {
                fill(guide, document);
                return new Compiled(guide, document);
            }
        } catch (Api.Refused | RuntimeException | LinkageError broken) {
            GtnhAssistant.log(
                    Level.WARN, "A part of a reply isn't markdown GuideNH can read, so it's shown as it is", broken);
        }
        var plain = new LytDocument();
        plain.append(LytParagraph.of(part.view == null ? part.text : "This can't be shown."));
        return new Compiled(null, plain);
    }

    /** Has GuideNH look up the items and recipes. Its host may be busy with a page, which gets it back right away. */
    private static void fill(AssistantGuide guide, LytDocument document) {
        var host = ClientProxy.getLytHost();
        var pages = host.getCurrentPageCollection();
        String page = host.getCurrentPageId();
        host.setCurrentPageCollection(guide);
        host.setCurrentPageId(guide.pageId.toString());
        host.dispatchToSubtree(document);
        // The rest comes over the next ticks, and needs one of our guides to be there for its files. GuideNH's own
        // screen
        // sets its guide again when it opens.
        if (!(pages instanceof AssistantGuide)) return;
        host.setCurrentPageCollection(pages);
        host.setCurrentPageId(page);
    }

    private void draw(LytDocument document, int x, int y, int wide) {
        shown.add(new Shown(document, x, y));
        var mouse = mouse();
        boolean inside = mouse[1] >= viewTop && mouse[1] < viewTop + viewHeight;
        document.setHoveredElement(inside ? document.pick(mouse[0] - x, mouse[1] - y) : null);
        context.setViewport(new LytRect(0, Math.max(0, viewTop - y), wide, viewHeight));
        context.setScreenHeight(height);
        context.setDocumentOrigin(x, y);
        context.pushScissor(new LytRect(x, viewTop, wide, viewHeight));
        GL11.glPushMatrix();
        GL11.glTranslatef(x, y, 0);
        try {
            document.render(context);
        } finally {
            GL11.glPopMatrix();
            context.restoreExternalRenderState();
            context.popScissor();
        }
        clipThread();
    }

    private void drawThumb() {
        thumbHeight = 0;
        if (panel == null && talk == null || furthest <= 0) return;
        thumbHeight = Math.max(14, viewHeight * viewHeight / (viewHeight + furthest));
        thumbTop = viewTop + Math.round((viewHeight - thumbHeight) * Math.min(1, scrolled / furthest));
        // As in the game's own lists.
        int x = thumbX();
        drawRect(x, viewTop, x + 5, viewTop + viewHeight, 0x80000000);
        drawRect(x, thumbTop, x + 5, thumbTop + thumbHeight, 0xFF808080);
        drawRect(x, thumbTop, x + 4, thumbTop + thumbHeight - 1, draggingThumb ? 0xFFE0E0E0 : 0xFFC0C0C0);
    }

    private int thumbX() {
        return wellX + wellWidth - Skin.BORDER - 6;
    }

    boolean inThread(int x, int y) {
        return y >= viewTop && y < viewTop + viewHeight && x >= wellX && x < wellX + wellWidth;
    }

    /** The model at a place on the screen, with its buttons and sliders. */
    private LytGuidebookScene scene(int x, int y) {
        var hit = inThread(x, y) ? hit(x, y) : null;
        var scene = hit == null ? null : GuideScreen.findSceneAncestor(hit.at.node());
        return scene != null && scene.isInteractive() ? scene : null;
    }

    /** Lights up the block under the mouse. */
    private void hover(LytGuidebookScene scene, int x, int y) {
        if (hovered != null && hovered != scene) {
            hovered.clearAnnotationHover();
            still(hovered);
        }
        hovered = scene;
        if (clicked != scene) clicked = null;
        if (scene == null) return;
        boolean slider = scene.containsBottomControlSlider(x, y);
        if (slider) scene.clearAnnotationHover();
        if (slider || scene.updateAnnotationHover(x, y) != null) {
            still(scene);
            return;
        }
        scene.setHoveredStructureLibHatch(scene.pickStructureLibHatch(x, y));
        scene.updateHoveredSceneTarget(x, y);
    }

    private static void still(LytGuidebookScene scene) {
        scene.setHoveredStructureLibHatch(null);
        scene.setHoveredBlock(null);
        scene.setHoveredEntity(null);
    }

    private static GuideTooltip tooltip(LytGuidebookScene scene, int x, int y) {
        var button = scene.sceneButtonAt(x, y);
        if (button != null) return new TextTooltip(button.tooltip());
        if (!scene.containsSceneInteractiveTarget(x, y)) return null;
        var hatch = scene.getHoveredStructureLibHatch();
        var block = hatch != null ? hatch : scene.getHoveredBlock();
        if (block == null) return null;
        // Only the name. A machine's whole tooltip would cover the model.
        String name = GuideScreen.blockDisplayName(scene, block[0], block[1], block[2]);
        return name == null ? null : new TextTooltip(name);
    }

    private void drawTooltip(int mouseX, int mouseY) {
        if (System.currentTimeMillis() - unopened < 6000) {
            drawHoveringText(
                    List.of("The browser didn't open.", "The link is copied, so you can paste it there."),
                    mouseX,
                    mouseY,
                    fontRendererObj);
            GL11.glDisable(GL11.GL_LIGHTING);
            return;
        }
        var hit = hit(mouseX, mouseY);
        var tooltip = hovered != null ? tooltip(hovered, mouseX, mouseY) : hit == null ? null : tooltip(hit);
        if (tooltip instanceof ItemTooltip item && item.getStack() != null)
            renderToolTip(item.getStack(), mouseX, mouseY);
        else if (tooltip instanceof TextTooltip text)
            drawHoveringText(
                    fontRendererObj.listFormattedStringToWidth(text.getText(), 200), mouseX, mouseY, fontRendererObj);
        GL11.glDisable(GL11.GL_LIGHTING);
    }

    private Hit hit(int mouseX, int mouseY) {
        for (var each : shown) {
            int x = mouseX - each.x, y = mouseY - each.y;
            if (y < 0 || y >= each.document.getContentHeight()) continue;
            var at = each.document.pick(x, y);
            if (at != null) return new Hit(each.document, at, x, y);
        }
        return null;
    }

    private static GuideTooltip tooltip(Hit hit) {
        for (var each : hit.at.interactiveFlowTargets()) {
            String place = each instanceof LytFlowLink link ? Pins.hint(link.getExternalUrl()) : null;
            if (place != null) return new TextTooltip(place);
            if (each instanceof LytFlowLink link && QuestBook.isQuest(link.getExternalUrl()))
                return new TextTooltip("Click to open it in the quest book");
            if (each instanceof LytFlowLink link && isWiki(link.getExternalUrl()))
                return new TextTooltip("Click to open the wiki in your browser");
            var found = GuideScreen.tryGetTooltip(each, hit.x, hit.y);
            if (found.isPresent()) return found.get();
        }
        for (LytNode node = hit.at.node(); node != null; node = node.getParent()) {
            var found = GuideScreen.tryGetTooltip(node, hit.x, hit.y);
            if (found.isPresent()) return found.get();
        }
        return null;
    }

    private boolean button(int x, int y, int wide, int tall, int mouseX, int mouseY, Runnable click) {
        return button(x, y, wide, tall, false, mouseX, mouseY, click);
    }

    /** @param quiet when it makes a sound of its own */
    private boolean button(int x, int y, int wide, int tall, boolean quiet, int mouseX, int mouseY, Runnable click) {
        var spot = new Spot(x, y, wide, tall, quiet, click);
        spots.add(spot);
        return spot.has(mouseX, mouseY);
    }

    /** Where the mouse is, for everything but the list of models. That covers the rest while it's open. */
    int[] mouse() {
        return choosingModel ? new int[] {-1, -1} : pointer();
    }

    private int[] pointer() {
        return new int[] {Mouse.getX() * width / mc.displayWidth, height - Mouse.getY() * height / mc.displayHeight - 1
        };
    }

    private void clipThread() {
        clip(wellX + Skin.BORDER, viewTop, wellWidth - 2 * Skin.BORDER, viewHeight);
    }

    private void clip(int x, int y, int wide, int tall) {
        int scale = DisplayScale.scaleFactor();
        GL11.glEnable(GL11.GL_SCISSOR_TEST);
        GL11.glScissor(
                Math.max(0, x * scale),
                Math.max(0, mc.displayHeight - (y + tall) * scale),
                Math.max(0, wide * scale),
                Math.max(0, tall * scale));
    }

    private static void unclip() {
        GL11.glDisable(GL11.GL_SCISSOR_TEST);
    }

    // Input

    @Override
    public void handleInput() {
        scaled(super::handleInput);
    }

    @Override
    protected void keyTyped(char typed, int code) {
        if (code == Keyboard.KEY_ESCAPE && choosingModel) choosingModel = false;
        else if (code == Keyboard.KEY_ESCAPE && panel != null && !account.isMissing()) show((Panel) null);
        else if (code == Keyboard.KEY_ESCAPE) mc.displayGuiScreen(null);
        else if (panel == null
                && (code == Keyboard.KEY_RETURN || code == Keyboard.KEY_NUMPADENTER)
                && !isShiftKeyDown()) send(composer.text());
        else if (isCtrlKeyDown() && (code == Keyboard.KEY_EQUALS || code == Keyboard.KEY_ADD)) resize(1);
        else if (isCtrlKeyDown() && (code == Keyboard.KEY_MINUS || code == Keyboard.KEY_SUBTRACT)) resize(-1);
        else if (isCtrlKeyDown() && (code == Keyboard.KEY_0 || code == Keyboard.KEY_NUMPAD0)) resize(0);
        else if (code == Keyboard.KEY_PRIOR) scrollBy(-viewHeight + 20);
        else if (code == Keyboard.KEY_NEXT) scrollBy(viewHeight - 20);
        else if (panel != null) return;
        else if (code == Keyboard.KEY_TAB) composer.take(suggestion());
        else composer.key(typed, code);
    }

    private void scrollBy(int by) {
        scroll = Math.clamp(scroll + by, 0, furthest);
        following = panel == null && scroll >= furthest;
    }

    @Override
    public void handleMouseInput() {
        super.handleMouseInput();
        int wheel = Mouse.getEventDWheel();
        if (wheel == 0) return;
        int by = -Integer.signum(wheel) * (isShiftKeyDown() ? 90 : 30);
        int x = Mouse.getEventX() * width / mc.displayWidth,
                y = height - Mouse.getEventY() * height / mc.displayHeight - 1;
        if (clicked != null && clicked == scene(x, y) && clicked.containsSceneInteractiveTarget(x, y)) {
            clicked.scroll(x, y, wheel);
            return;
        }
        if (side && x < wellX) sideScroll = Math.clamp(sideScroll + by, 0, sideFurthest);
        else scrollBy(by);
    }

    /** Lets go of what's being dragged. */
    private void release() {
        if (turning != null) turning.endDrag();
        if (dragging != null) dragging.endDrag();
        turning = null;
        dragging = null;
        draggingIn = null;
    }

    @Override
    protected void mouseClicked(int mouseX, int mouseY, int button) {
        // The last one drawn is on top.
        for (int i = spots.size() - 1; button == 0 && i >= 0; i--) {
            if (!spots.get(i).has(mouseX, mouseY)) continue;
            if (!spots.get(i).quiet) sounds.click();
            spots.get(i).click.run();
            return;
        }
        if (panel == null
                && mouseX >= composerX
                && mouseX < composerX + composerWidth
                && mouseY >= composerY
                && mouseY < composerY + composerHeight) {
            if (button == 0) composer.click(mouseX - composerX - 10, mouseY - composerY - 8, isShiftKeyDown());
            return;
        }
        if (!inThread(mouseX, mouseY)) return;
        if (button == 0 && thumbHeight > 0 && mouseX >= thumbX() - 2 && mouseX < wellX + wellWidth) {
            draggingThumb = true;
            drag(mouseY);
            return;
        }
        var scene = scene(mouseX, mouseY);
        if (scene != null) {
            clicked = scene;
            var pressed = button == 0 ? scene.sceneButtonAt(mouseX, mouseY) : null;
            if (pressed == null && button == 0) pressed = scene.ponderButtonAt(mouseX, mouseY);
            if (pressed != null) {
                scene.activateSceneButton(pressed);
                sounds.click();
            } else if (button <= 1 && scene.containsSceneInteractiveTarget(mouseX, mouseY)) {
                release();
                turning = scene;
                scene.startDrag(mouseX, mouseY, button);
            }
            return;
        }
        var hit = hit(mouseX, mouseY);
        if (hit != null) click(hit, button);
    }

    private void click(Hit hit, int button) {
        // An item opens in NEI, as it does everywhere else in the pack: left for recipes, right for uses.
        if (button <= 1 && tooltip(hit) instanceof ItemTooltip item && item.getStack() != null) {
            ItemStack stack = item.getStack();
            sounds.click();
            if (button == 0) GuiCraftingRecipe.openRecipeGui("item", stack);
            else GuiUsageRecipe.openRecipeGui("item", stack);
            return;
        }
        for (var each : hit.at.interactiveFlowTargets()) {
            if (each instanceof InteractiveElement active && active.mouseClicked(this, hit.x, hit.y, button, false))
                return;
        }
        for (LytNode node = hit.at.node(); node != null; node = node.getParent()) {
            if (node instanceof InteractiveElement active && active.mouseClicked(this, hit.x, hit.y, button, false))
                return;
        }
        for (LytNode node = hit.at.node(); node != null; node = node.getParent()) {
            if (!(node instanceof DocumentDragTarget target) || !target.beginDrag(hit.x, hit.y, button)) continue;
            release();
            dragging = target;
            draggingIn = hit.document;
            return;
        }
    }

    @Override
    protected void mouseClickMove(int mouseX, int mouseY, int button, long held) {
        if (draggingThumb) drag(mouseY);
        // It turns by itself, but its sliders don't move without this.
        else if (turning != null) turning.drag(mouseX, mouseY);
        else if (dragging != null)
            shown.stream()
                    .filter(each -> each.document == draggingIn)
                    .findFirst()
                    .ifPresent(each -> dragging.dragTo(mouseX - each.x, mouseY - each.y));
        else if (panel == null
                && button == 0
                && mouseX >= composerX
                && mouseX < composerX + composerWidth
                && mouseY >= composerY) composer.click(mouseX - composerX - 10, mouseY - composerY - 8, true);
    }

    @Override
    protected void mouseMovedOrUp(int mouseX, int mouseY, int button) {
        if (button == 0) draggingThumb = false;
        // It's -1 when the mouse only moved.
        if (button != -1) release();
    }

    private void drag(int mouseY) {
        scroll = Math.clamp(
                Math.round((float) furthest
                        * (mouseY - viewTop - thumbHeight / 2f)
                        / Math.max(1, viewHeight - thumbHeight)),
                0,
                furthest);
        scrolled = scroll;
        following = panel == null && scroll >= furthest;
    }

    // What GuideNH's elements ask of their screen

    @Override
    public void navigateTo(PageAnchor anchor) {}

    @Override
    public void navigateTo(ResourceLocation guide, PageAnchor anchor) {
        GuideScreen.open(guide, anchor);
    }

    /** A place in the world, where the chat closes so the player sees it, a quest, or a page on the wiki. */
    @Override
    public void openExternalUrl(URI link) {
        if (pages.pins.show(link)) close();
        else if (QuestBook.isQuest(link)) {
            if (!QuestBook.open(link, this))
                pages.toasts.note(Toasts.Mark.NOTE, "Your quest book doesn't have this quest");
        } else if (isWiki(link)) {
            asked = link;
            mc.displayGuiScreen(new GuiConfirmOpenLink(this, link.toString(), 0, false) {
                @Override
                protected void keyTyped(char typed, int code) {
                    // Minecraft would go back to the world.
                    if (code == Keyboard.KEY_ESCAPE) mc.displayGuiScreen(AssistantScreen.this);
                }
            });
        }
    }

    private static boolean isWiki(URI link) {
        return link != null && "https".equals(link.getScheme()) && WIKI.equals(link.getHost());
    }

    @Override
    public void confirmClicked(boolean yes, int id) {
        URI link = asked;
        asked = null;
        mc.displayGuiScreen(this);
        if (yes && link != null) Browser.open(link, () -> unopened = System.currentTimeMillis());
    }

    @Override
    public void close() {
        Minecraft.getMinecraft().displayGuiScreen(null);
    }

    @Override
    public boolean copyCodeBlock(String text) {
        setClipboardString(text);
        return true;
    }
}
