package dev.gtnhassistant.client;

import java.util.ArrayList;
import java.util.List;
import net.minecraft.client.Minecraft;
import net.minecraft.client.gui.FontRenderer;
import net.minecraft.client.gui.Gui;
import net.minecraft.client.gui.GuiScreen;
import org.lwjgl.input.Keyboard;

/** The box a question is written in. Long lines wrap, and Shift+Enter starts a new one. */
final class Composer {
    static final int LINE = 10;
    private static final int LONGEST = 8000;
    private static final int MOST_SHOWN = 6;
    private static final int TEXT = Skin.TEXT, HINT = Skin.DIM, SELECTED = 0x805C84D6;

    /** After a suggestion, for how to use it. */
    private static final String TAKE = "  Tab";

    private String text = "";
    /** The selection goes from one to the other, and is empty when they're the same. */
    private int cursor, anchor;

    private int width = 100;
    private int firstLine;
    private long moved;

    /** A line on screen, and where in the text it starts. */
    private record Line(int start, String text) {
        int end() {
            return start + text.length();
        }
    }

    String text() {
        return text;
    }

    void set(String text) {
        this.text = text;
        cursor = anchor = text.length();
    }

    private static FontRenderer font() {
        return Minecraft.getMinecraft().fontRenderer;
    }

    private List<Line> lines() {
        var lines = new ArrayList<Line>();
        int start = 0;
        for (String whole : text.split("\n", -1)) {
            String rest = whole;
            int at = start;
            while (font().getStringWidth(rest) > width) {
                int fits = Math.max(1, font().trimStringToWidth(rest, width).length());
                int space = rest.lastIndexOf(' ', fits - 1);
                if (space > 0) fits = space + 1;
                lines.add(new Line(at, rest.substring(0, fits)));
                rest = rest.substring(fits);
                at += fits;
            }
            lines.add(new Line(at, rest));
            start += whole.length() + 1;
        }
        return lines;
    }

    private static int lineOf(List<Line> lines, int place) {
        int line = 0;
        while (line + 1 < lines.size() && lines.get(line + 1).start <= place) line++;
        return line;
    }

    /** @return how high the text is at this width */
    int layout(int width) {
        this.width = width;
        return Math.min(MOST_SHOWN, lines().size()) * LINE;
    }

    /** @return what's left of a suggestion after what's typed, or null when it doesn't go on from there */
    private String rest(String suggestion) {
        if (suggestion == null || cursor != text.length() || cursor != anchor || suggestion.length() <= text.length())
            return null;
        return suggestion.regionMatches(true, 0, text, 0, text.length()) ? suggestion.substring(text.length()) : null;
    }

    /** Puts a suggestion in, if it's what draw shows. */
    boolean take(String suggestion) {
        if (rest(suggestion) == null) return false;
        set(suggestion);
        moved = System.currentTimeMillis();
        return true;
    }

    /** @param suggestion what the player may want to type, shown after the cursor. Null for none */
    void draw(int x, int y, String hint, String suggestion) {
        var lines = lines();
        int at = lineOf(lines, cursor);
        firstLine = Math.clamp(firstLine, Math.max(0, at - MOST_SHOWN + 1), at);
        firstLine = Math.min(firstLine, Math.max(0, lines.size() - MOST_SHOWN));
        String rest = rest(suggestion);
        if (rest != null) {
            var last = lines.getLast();
            int left = across(last, last.end()), room = width - left - font().getStringWidth(TAKE);
            String fits = font().trimStringToWidth(rest, room);
            int top = y + (lines.size() - 1 - firstLine) * LINE;
            if (room > 0) {
                font().drawString(fits, x + left, top, HINT);
                font().drawString(TAKE, x + left + font().getStringWidth(fits), top, Skin.SOFT);
            }
        } else if (text.isEmpty()) font().drawString(font().trimStringToWidth(hint, width), x, y, HINT);
        int from = Math.min(cursor, anchor), to = Math.max(cursor, anchor);
        for (int i = firstLine; i < Math.min(lines.size(), firstLine + MOST_SHOWN); i++) {
            var line = lines.get(i);
            int top = y + (i - firstLine) * LINE;
            if (from < to && from <= line.end() && to > line.start) {
                int left = across(line, from),
                        right = to > line.end() ? across(line, line.end()) + 2 : across(line, to);
                Gui.drawRect(x + left, top - 1, x + right, top + LINE - 1, SELECTED);
            }
            font().drawString(line.text, x, top, TEXT);
        }
        if ((System.currentTimeMillis() - moved) % 1000 < 500) {
            int left = x + across(lines.get(at), cursor), top = y + (at - firstLine) * LINE;
            Gui.drawRect(left, top - 1, left + 1, top + LINE - 1, TEXT);
        }
    }

    private static int across(Line line, int place) {
        return font().getStringWidth(line.text.substring(0, Math.clamp(place - line.start, 0, line.text.length())));
    }

    /** @param x and y from the text's corner */
    void click(int x, int y, boolean keepAnchor) {
        var lines = lines();
        var line = lines.get(Math.clamp(firstLine + Math.floorDiv(y, LINE), 0, lines.size() - 1));
        move(
                line.start
                        + font().trimStringToWidth(line.text, Math.max(0, x + 2))
                                .length(),
                keepAnchor);
    }

    private void move(int place, boolean select) {
        cursor = Math.clamp(place, 0, text.length());
        if (!select) anchor = cursor;
        moved = System.currentTimeMillis();
    }

    private void insert(String added) {
        int from = Math.min(cursor, anchor), to = Math.max(cursor, anchor);
        added = added.replace("\r\n", "\n")
                .replace('\r', '\n')
                .replace("\t", "    ")
                .replace("§", "");
        added = added.substring(0, Math.clamp(LONGEST - text.length() + to - from, 0, added.length()));
        text = text.substring(0, from) + added + text.substring(to);
        move(from + added.length(), false);
    }

    private String selected() {
        return text.substring(Math.min(cursor, anchor), Math.max(cursor, anchor));
    }

    /** The next word's edge, or the next character without Ctrl. */
    private int step(int way) {
        if (!GuiScreen.isCtrlKeyDown()) return cursor + way;
        int at = cursor;
        while (inside(at, way) && Character.isWhitespace(next(at, way))) at += way;
        while (inside(at, way) && !Character.isWhitespace(next(at, way))) at += way;
        return at;
    }

    private boolean inside(int at, int way) {
        return way < 0 ? at > 0 : at < text.length();
    }

    private char next(int at, int way) {
        return text.charAt(way < 0 ? at - 1 : at);
    }

    private void remove(int way) {
        if (cursor == anchor) cursor = Math.clamp(step(way), 0, text.length());
        insert("");
    }

    /** @return whether the key did something here */
    boolean key(char typed, int code) {
        boolean shift = GuiScreen.isShiftKeyDown();
        if (GuiScreen.isCtrlKeyDown()) {
            switch (code) {
                case Keyboard.KEY_A -> {
                    anchor = 0;
                    move(text.length(), true);
                    return true;
                }
                case Keyboard.KEY_C, Keyboard.KEY_X -> {
                    if (cursor == anchor) return false;
                    GuiScreen.setClipboardString(selected());
                    if (code == Keyboard.KEY_X) insert("");
                    return true;
                }
                case Keyboard.KEY_V -> {
                    insert(GuiScreen.getClipboardString());
                    return true;
                }
                default -> {}
            }
        }
        var lines = lines();
        int at = lineOf(lines, cursor);
        switch (code) {
            case Keyboard.KEY_BACK -> remove(-1);
            case Keyboard.KEY_DELETE -> remove(1);
            case Keyboard.KEY_LEFT -> move(cursor != anchor && !shift ? Math.min(cursor, anchor) : step(-1), shift);
            case Keyboard.KEY_RIGHT -> move(cursor != anchor && !shift ? Math.max(cursor, anchor) : step(1), shift);
            case Keyboard.KEY_HOME -> move(lines.get(at).start, shift);
            case Keyboard.KEY_END -> move(lines.get(at).end(), shift);
            case Keyboard.KEY_UP, Keyboard.KEY_DOWN -> {
                int other = at + (code == Keyboard.KEY_UP ? -1 : 1);
                if (other < 0) move(0, shift);
                else if (other >= lines.size()) move(text.length(), shift);
                else
                    move(
                            lines.get(other).start
                                    + font().trimStringToWidth(lines.get(other).text, across(lines.get(at), cursor) + 1)
                                            .length(),
                            shift);
            }
            case Keyboard.KEY_RETURN, Keyboard.KEY_NUMPADENTER -> insert("\n");
            default -> {
                if (typed < ' ' || typed == 127 || typed == '§') return false;
                insert(String.valueOf(typed));
            }
        }
        return true;
    }
}
