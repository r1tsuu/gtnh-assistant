package dev.gtnhassistant.client;

import java.time.Instant;
import java.time.ZoneId;
import java.time.format.DateTimeFormatter;
import java.util.ArrayList;
import java.util.Locale;
import net.minecraft.client.gui.Gui;
import org.lwjgl.opengl.GL11;

/** What the chat used, in tokens and in what those cost on the API, and how much of the player's plan is left. */
final class UsagePanel extends Panel {
    private static final int CHART = 64, TILE = 40;
    private static final DateTimeFormatter DAY = DateTimeFormatter.ofPattern("d MMM yyyy", Locale.ENGLISH);

    private final Account account;
    private int period;
    /** What the bars show: tokens, or else the cost. */
    private boolean tokens;

    UsagePanel(AssistantScreen screen, Account account) {
        super(screen);
        this.account = account;
    }

    @Override
    String title() {
        return "Usage";
    }

    void open() {
        account.count();
    }

    @Override
    int draw(int x, int wide, int y, boolean draw) {
        y += 12;
        var usage = account.usage();
        if (usage == null || usage.periods.isEmpty()) {
            boolean failed = account.usageError() != null;
            String say = failed ? account.usageError() : "Counting" + AssistantScreen.dots();
            return text(say, x, wide, y, failed ? Skin.RED : Skin.DIM, draw);
        }
        var periods = new ArrayList<Choice>();
        for (int i = 0; i < usage.periods.size(); i++) {
            int at = i;
            periods.add(new Choice(usage.periods.get(i).name, i == period, () -> period = at));
        }
        y = buttons(periods, x, wide, y, draw) + 8;
        var shown = usage.periods.get(Math.min(period, usage.periods.size() - 1));
        int half = (wide - 4) / 2;
        tile(cost(shown.cost), "API estimate", !tokens, x, half, y, draw, () -> tokens = false);
        tile(count(shown.tokens), "Tokens", tokens, x + wide - half, half, y, draw, () -> tokens = true);
        y = chart(shown, x, wide, y + TILE + 10, draw) + 16;

        if (!shown.models.isEmpty()) {
            y = section("Models", x, wide, y, draw);
            for (var each : shown.models) {
                row(AssistantScreen.name(each.model), count(each.tokens()), cost(each.cost), x, wide, y, draw);
                y = text(
                                count(each.input) + " in, " + count(each.output) + " out, " + count(each.cacheRead)
                                        + " read from the cache, " + count(each.cacheWrite) + " written to it",
                                x,
                                wide,
                                y + LINE + 1,
                                Skin.DIM,
                                draw)
                        + 6;
            }
            if (shown.extras.tokens > 0) {
                if (draw && screen.visible(y, 9)) {
                    font().drawString("Titles and suggestions, in that", x, y, Skin.DIM);
                    right(count(shown.extras.tokens), x + wide - 60, y, Skin.DIM);
                    right(cost(shown.extras.cost), x + wide, y, Skin.DIM);
                }
                y += LINE;
            }
            y += 14;
        }
        y = plan(x, wide, y, draw) + 14;
        String ever = usage.all.since == null
                ? "Nothing yet. It counts what you ask in the game."
                : "Only what you asked in the game. Since "
                        + DAY.format(Instant.ofEpochMilli(usage.all.since).atZone(ZoneId.systemDefault())) + ": "
                        + cost(usage.all.cost) + ", " + count(usage.all.tokens) + " tokens.";
        return text(ever, x, wide, y, Skin.DIM, draw);
    }

    private void tile(
            String number, String about, boolean chosen, int x, int wide, int y, boolean draw, Runnable click) {
        if (!draw || !screen.visible(y, TILE)) return;
        boolean over = screen.buttonInside(x, y, wide, TILE, false, screen.mouse(), click);
        Gui.drawRect(x, y, x + wide, y + TILE, chosen ? Skin.BLUE : Skin.LINE);
        Gui.drawRect(x + 1, y + 1, x + wide - 1, y + TILE - 1, over ? 0xFF26262A : 0xFF17171A);
        GL11.glPushMatrix();
        GL11.glTranslatef(x + 8, y + 7, 0);
        GL11.glScalef(2, 2, 1);
        font().drawString(number, 0, 0, Skin.TEXT);
        GL11.glPopMatrix();
        font().drawString(about, x + 8, y + 27, chosen ? Skin.SOFT : Skin.DIM);
    }

    /** A bar for each hour or day. */
    private int chart(Account.Period shown, int x, int wide, int y, boolean draw) {
        int end = y + CHART;
        if (!draw || !screen.visible(y, CHART + 14)) return end + 12;
        double most = shown.bars.stream().mapToDouble(this::size).max().orElse(0);
        int bars = shown.bars.size();
        var mouse = screen.mouse();
        for (int i = 0; i < bars; i++) {
            var bar = shown.bars.get(i);
            int left = x + wide * i / bars, right = x + wide * (i + 1) / bars;
            int gap = Math.clamp((right - left) / 6, 1, 6);
            // As good as nothing still shows as something.
            int tall = most == 0 || size(bar) == 0 ? 0 : Math.max(1, (int) Math.round((CHART - 12) * size(bar) / most));
            boolean over = screen.inThread(mouse[0], mouse[1])
                    && mouse[0] >= left
                    && mouse[0] < right
                    && mouse[1] >= y
                    && mouse[1] < end;
            if (over) {
                Gui.drawRect(left, y, right, end, 0x18FFFFFF);
                screen.hint(bar.label + ": " + cost(bar.cost) + ", " + count(bar.tokens) + " tokens");
            }
            Gui.drawRect(left + gap, end - tall, right - gap, end, over ? 0xFF9CCBFF : Skin.BLUE);
        }
        Gui.drawRect(x, end, x + wide, end + 1, Skin.LINE);
        if (most > 0) font().drawString(tokens ? count((long) most) : cost(most), x, y, Skin.DIM);
        if (bars > 0) {
            font().drawString(shown.bars.getFirst().label, x, end + 4, Skin.DIM);
            right(shown.bars.getLast().label, x + wide, end + 4, Skin.DIM);
        }
        return end + 12;
    }

    private double size(Account.Sum each) {
        return tokens ? each.tokens : each.cost;
    }

    private int plan(int x, int wide, int y, boolean draw) {
        var state = account.state();
        var limits = account.limits();
        boolean byToken = state != null && state.signedIn && state.plan == null;
        y = section("Your plan" + (state == null || state.plan == null ? "" : ": " + state.plan), x, wide, y, draw);
        if (byToken)
            return text(
                    "You pay for tokens instead of having a plan. The estimate above goes by the API's prices.",
                    x,
                    wide,
                    y,
                    Skin.DIM,
                    draw);
        if (limits == null) return text("Checking" + AssistantScreen.dots(), x, wide, y, Skin.DIM, draw);
        if (limits.length == 0)
            return text("Claude Code doesn't say how much of it is left.", x, wide, y, Skin.DIM, draw);
        for (var each : limits) {
            if (draw && screen.visible(y, 20)) {
                int color = each.percent >= 90 ? Skin.RED : Skin.BLUE;
                font().drawString(each.name, x, y, Skin.SOFT);
                right(
                        Math.round(each.percent) + "% used"
                                + (each.resets == null ? "" : ", resets in " + until(each.resets)),
                        x + wide,
                        y,
                        Skin.DIM);
                bar(each.percent / 100, x, wide, y + 11, color);
            }
            y += 22;
        }
        return text(
                "These count everything you use Claude for, not only the game. Your plan covers it, so the API estimate isn't a bill.",
                x,
                wide,
                y,
                Skin.DIM,
                draw);
    }

    private void row(String name, String middle, String last, int x, int wide, int y, boolean draw) {
        if (!draw || !screen.visible(y, 9)) return;
        font().drawString(name, x, y, Skin.SOFT);
        right(middle, x + wide - 60, y, Skin.SOFT);
        right(last, x + wide, y, Skin.TEXT);
    }

    private static String until(long then) {
        long minutes = Math.max(1, (then - System.currentTimeMillis()) / 60_000);
        if (minutes < 60) return minutes + "m";
        long hours = minutes / 60;
        return hours < 24 ? hours + "h " + minutes % 60 + "m" : hours / 24 + "d " + hours % 24 + "h";
    }

    private static String cost(double dollars) {
        if (dollars > 0 && dollars < 0.01) return "<$0.01";
        return String.format(Locale.ROOT, "$%.2f", dollars);
    }

    private static String count(long tokens) {
        if (tokens < 1000) return Long.toString(tokens);
        if (tokens < 999_500) return String.format(Locale.ROOT, tokens < 99_950 ? "%.1fk" : "%.0fk", tokens / 1e3);
        return String.format(Locale.ROOT, "%.1fM", tokens / 1e6);
    }
}
