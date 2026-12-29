package dev.gtnhassistant.client;

import dev.gtnhassistant.Tags;
import java.util.List;

/** The Claude account, which is also where it gets set up the first time, and how the chat is. */
final class SettingsPanel extends Panel {
    private static final int GAP = 8;

    private final Account account;
    private final Settings settings;
    /** Whether the button to sign out was clicked once. */
    private boolean leaving;

    SettingsPanel(AssistantScreen screen, Account account, Settings settings) {
        super(screen);
        this.account = account;
        this.settings = settings;
    }

    @Override
    String title() {
        return "Settings";
    }

    void open() {
        leaving = false;
        // Claude Code doesn't know yet that its login was refused.
        if (account.state() == null || !account.state().expired) account.look();
    }

    @Override
    int draw(int x, int wide, int y, boolean draw) {
        y = section("Claude account", x, wide, y + 12, draw);
        y = account(x, wide, y, draw) + 18;
        y = section("Chat", x, wide, y, draw);
        y = setting(
                "Sounds",
                "Such as a ding when an answer is ready",
                settings.sounds(),
                () -> settings.useSounds(!settings.sounds()),
                x,
                wide,
                y,
                draw);
        y = setting(
                "Suggestions",
                "Questions to start with, and a guess at what you type next. They use a little of your plan",
                settings.suggestions(),
                () -> settings.useSuggestions(!settings.suggestions()),
                x,
                wide,
                y,
                draw);
        // A release is only a number. With more after it, somebody built it from newer code.
        boolean isReleased = Tags.VERSION.matches("[\\d.]+(-(alpha|beta|rc)\\.\\d+)?");
        String version = "GTNH Assistant " + Tags.VERSION + (isReleased ? "" : ", a development build");
        return text(version, x, wide, y + 8, isReleased ? Skin.DIM : Skin.ORANGE, draw) + 4;
    }

    private int account(int x, int wide, int y, boolean draw) {
        var state = account.state();
        if (account.doing() != null) {
            String doing = account.link() == null ? account.doing() : "Waiting for you to sign in";
            if (draw && screen.visible(y, 9)) screen.tool(doing + AssistantScreen.dots(), x, y, Skin.BLUE);
            if (account.link() == null) return progress(x, wide, y, draw);
            // The browser is what they look at now, so this only has to say what to do there.
            y = text(
                            account.unopened()
                                    ? "The browser didn't open. The link is copied, so you can paste it there."
                                    : "Sign in on the page in your browser, then come back here. If no page opened, copy the link and paste it there.",
                            x,
                            wide,
                            y + LINE + 4,
                            Skin.SOFT,
                            draw)
                    + GAP;
            return buttons(
                    List.of(
                            new Choice("Open the page again", false, account::openLink),
                            new Choice(account.isCopied() ? "Copied" : "Copy the link", false, account::copyLink),
                            new Choice("Cancel", false, account::cancel)),
                    x,
                    wide,
                    y,
                    draw);
        }
        if (account.error() != null) y = text(account.error(), x, wide, y, Skin.RED, draw) + GAP;
        if (state == null)
            return account.error() != null ? y : text("Checking" + AssistantScreen.dots(), x, wide, y, Skin.DIM, draw);
        if (!state.signedIn) {
            y = text(
                            state.expired
                                    ? "Claude doesn't accept this login anymore, so sign in again."
                                    : state.installed
                                            ? "Claude Code answers the chat, and it isn't signed in."
                                            : "Claude Code answers the chat. This gets it, and Bun to run the assistant with, if they aren't on this computer yet. That's up to 350 MB. Then Claude's sign-in page opens in your browser.",
                            x,
                            wide,
                            y,
                            Skin.SOFT,
                            draw)
                    + 4;
            y = text("It needs a paid Claude plan or an API account.", x, wide, y, Skin.DIM, draw) + GAP;
            String start = state.installed ? "Sign in" : "Set up and sign in";
            return buttons(
                    List.of(
                            new Choice(start, false, () -> account.signIn(false)),
                            new Choice("Use an API account", false, () -> account.signIn(true))),
                    x,
                    wide,
                    y,
                    draw);
        }
        y = text(
                state.email == null ? "Signed in with an API key" : "Signed in as " + state.email,
                x,
                wide,
                y,
                Skin.TEXT,
                draw);
        y = text(
                        (state.plan == null ? "Paid by the token" : state.plan + " plan")
                                + (state.own
                                        ? ". The launcher keeps the game in a sandbox, so this login is only for the game."
                                        : ". It's the same login as Claude Code has everywhere on this computer."),
                        x,
                        wide,
                        y + 2,
                        Skin.DIM,
                        draw)
                + GAP;
        return buttons(
                List.of(
                        new Choice("Switch account", false, () -> account.change(state.plan == null)),
                        new Choice(
                                leaving ? (state.own ? "Really sign out?" : "Sign out everywhere here?") : "Sign out",
                                leaving,
                                this::leave)),
                x,
                wide,
                y,
                draw);
    }

    /** A bar for a download, under what it's for. There's room for it all along, so nothing jumps. */
    private int progress(int x, int wide, int y, boolean draw) {
        var progress = account.progress();
        int end = y + LINE + 10;
        if (progress == null || progress.total <= 0 || !draw || !screen.visible(y, end - y)) return end;
        right(megabytes(progress.done) + " of " + megabytes(progress.total) + " MB", x + wide, y, Skin.DIM);
        bar((double) progress.done / progress.total, x, wide, y + LINE + 4, Skin.BLUE);
        return end;
    }

    private static long megabytes(long bytes) {
        return Math.round(bytes / 1e6);
    }

    /** The first click asks, since it's usually also the login outside of the game. */
    private void leave() {
        if (leaving) account.signOut();
        leaving = !leaving;
    }

    private int setting(String name, String about, boolean on, Runnable change, int x, int wide, int y, boolean draw) {
        int side = 34;
        if (draw && screen.visible(y, BUTTON)) {
            int left = x + wide - side;
            boolean over = screen.buttonInside(left, y, side, BUTTON, false, screen.mouse(), change);
            var state = over ? Skin.State.LIT : on ? Skin.State.NORMAL : Skin.State.OFF;
            Skin.button(left, y, side, BUTTON, state);
            String label = on ? "On" : "Off";
            font().drawStringWithShadow(label, left + (side - font().getStringWidth(label)) / 2, y + 4, state.label());
        }
        int end = text(name, x, wide - side - 10, y, Skin.TEXT, draw);
        return Math.max(y + BUTTON, text(about, x, wide - side - 10, end + 1, Skin.DIM, draw)) + GAP;
    }
}
