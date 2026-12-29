package dev.gtnhassistant.client;

import com.google.gson.Gson;
import com.google.gson.JsonObject;
import dev.gtnhassistant.GtnhAssistant;
import java.net.URI;
import java.util.ArrayList;
import java.util.List;
import net.minecraft.client.gui.GuiScreen;

/**
 * The player's Claude account and what the chat used, as the server half tells it. Setting everything up the first time
 * is part of signing in. It goes on when the chat closes. Only the game's thread touches what's in here.
 */
final class Account {
    private static final Gson GSON = new Gson();

    /** Without a {@code plan}, they pay the API by the token. */
    static final class State {
        boolean installed, signedIn;
        /** Claude Code thinks it's signed in, and Claude said no. */
        boolean expired;

        String email, plan;
        /** The login is the game's own, since it can't reach the one in the player's home folder. */
        boolean own;
    }

    static class Sum {
        double cost;
        long tokens;
    }

    static final class Bar extends Sum {
        String label;
    }

    static final class Model {
        String model;
        long input, output, cacheRead, cacheWrite;
        double cost;

        long tokens() {
            return input + output + cacheRead + cacheWrite;
        }
    }

    static final class Period extends Sum {
        String name;
        List<Bar> bars = new ArrayList<>();
        List<Model> models = new ArrayList<>();
        /** The part of it that went to titles and suggestions. */
        Sum extras = new Sum();
    }

    static final class Ever extends Sum {
        /** In milliseconds, or null when nothing was asked yet. */
        Long since;
    }

    static final class Usage {
        List<Period> periods = new ArrayList<>();
        Ever all = new Ever();
    }

    /** How much of the plan is gone. {@code resets} is in milliseconds. */
    static final class Limit {
        String name;
        double percent;
        Long resets;
    }

    /** How far a download is, in bytes. */
    static final class Progress {
        long done, total;
    }

    private final Threads threads;
    /** Null until the server told. */
    private State state;
    /** The one that did. */
    private String from;

    private Usage usage;
    private Limit[] limits;
    /** What's going on, for the settings. Null when nothing is. */
    private String doing;
    /** Null when that isn't a download. */
    private Progress progress;

    private String error, usageError;
    private URI link;
    private boolean unopened;
    private long copied;
    private Thread work;
    /** Something the screen reacts to once. */
    private boolean needed, ready;
    /** The question that ran into it, if one did. */
    private String refused;

    Account(Threads threads) {
        this.threads = threads;
    }

    State state() {
        // The player went from one server to another, or to a world of their own.
        if (state != null && !threads.place().equals(from)) {
            state = null;
            usage = null;
            limits = null;
        }
        return state;
    }

    Usage usage() {
        return usage;
    }

    /** @return null while they're being asked for */
    Limit[] limits() {
        return limits;
    }

    String doing() {
        return doing;
    }

    Progress progress() {
        return progress;
    }

    String error() {
        return error;
    }

    String usageError() {
        return usageError;
    }

    /** Claude's sign-in page, while it waits for the player there. */
    URI link() {
        return link;
    }

    /** Whether the browser didn't open, so that the link is on the clipboard instead. */
    boolean unopened() {
        return unopened;
    }

    boolean isMissing() {
        var now = state();
        return now != null && !now.signedIn;
    }

    /** Whether it turned out that the player has to set it up or sign in. Only once each time. */
    boolean takeNeeded() {
        boolean was = needed;
        needed = false;
        return was;
    }

    /** @return the question that couldn't be answered for it, or null */
    String takeRefused() {
        String was = refused;
        refused = null;
        return was;
    }

    /** Whether the player just got it to work. Only once each time. */
    boolean takeReady() {
        boolean was = ready;
        ready = false;
        return was;
    }

    void look() {
        if (doing == null) request("look", false, null);
    }

    void signIn(boolean api) {
        // For Claude Code there'd be nothing to do.
        request(state != null && state.expired ? "switch" : "sign in", api, "Setting up");
    }

    void change(boolean api) {
        request("switch", api, "Opening the sign-in page");
    }

    void signOut() {
        request("sign out", false, "Signing out");
    }

    void cancel() {
        if (work != null) work.interrupt();
        work = null;
        doing = null;
        progress = null;
        link = null;
    }

    /** For when no page shows up. A launcher's sandbox hands the link to the desktop, and never hears whether it opened. */
    void copyLink() {
        if (link == null) return;
        GuiScreen.setClipboardString(link.toString());
        copied = System.currentTimeMillis();
    }

    /** For a moment after that. */
    boolean isCopied() {
        return System.currentTimeMillis() - copied < 2000;
    }

    void openLink() {
        if (link == null) return;
        unopened = false;
        Browser.open(link, () -> unopened = true);
    }

    private void request(String what, boolean api, String start) {
        cancel();
        doing = start;
        error = null;
        var question = new JsonObject();
        question.addProperty("account", what);
        if (api) question.addProperty("api", true);
        var mine = new Thread[1];
        mine[0] = threads.send(
                question,
                change -> {
                    if (work != mine[0]) return;
                    if (change.has("progress")) progress = GSON.fromJson(change.get("progress"), Progress.class);
                    if (change.has("parts") && change.getAsJsonArray("parts").size() > 0) {
                        progress = null;
                        doing = change.getAsJsonArray("parts")
                                .get(0)
                                .getAsJsonObject()
                                .get("text")
                                .getAsString();
                    }
                    if (change.has("link")) arrived(change.get("link").getAsString());
                    if (change.has("account")) {
                        boolean first = isMissing() && !"look".equals(what);
                        heard(change.getAsJsonObject("account"));
                        if (first && state.signedIn) {
                            ready = true;
                            threads.forgetIdeas();
                        }
                        // They know: they just did that.
                        if ("sign out".equals(what)) needed = false;
                    }
                },
                failure -> {
                    if (work != mine[0]) return;
                    work = null;
                    doing = null;
                    link = null;
                    // Not being set up is no error here: the settings have a button for it.
                    if (failure != null && !("look".equals(what) && isMissing())) error = failure;
                });
        work = mine[0];
    }

    private void arrived(String page) {
        var next = URI.create(page);
        if (!isSignIn(next)) {
            GtnhAssistant.LOG.warn("The sign-in page isn't Claude's: " + next.getHost());
            return;
        }
        link = next;
        openLink();
    }

    /** Claude Code's own sign-in page. */
    private static boolean isSignIn(URI link) {
        return "https".equals(link.getScheme())
                && ("claude.com".equals(link.getHost()) || "claude.ai".equals(link.getHost()))
                && link.getPath() != null
                && link.getPath().endsWith("/oauth/authorize");
    }

    /** A question in the chat ran into this. */
    void refused(JsonObject told, String question) {
        heard(told);
        refused = question;
    }

    private void heard(JsonObject told) {
        state = GSON.fromJson(told, State.class);
        from = threads.place();
        needed = !state.signedIn;
    }

    /** Asks for what the chat used, and how much of the plan is left. */
    void count() {
        limits = null;
        usageError = null;
        var question = new JsonObject();
        question.addProperty("usage", true);
        threads.send(
                question,
                change -> {
                    if (change.has("usage")) usage = GSON.fromJson(change.get("usage"), Usage.class);
                    if (change.has("limits")) limits = GSON.fromJson(change.get("limits"), Limit[].class);
                },
                failure -> {
                    usageError = failure;
                    if (limits == null) limits = new Limit[0];
                });
    }
}
