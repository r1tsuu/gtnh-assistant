package dev.gtnhassistant.client;

import java.util.List;
import net.minecraft.client.gui.FontRenderer;
import net.minecraft.client.gui.Gui;

/** Something the chat's window shows in place of a thread. It scrolls like one. */
abstract class Panel {
    static final int LINE = 10, BUTTON = 16;

    final AssistantScreen screen;

    Panel(AssistantScreen screen) {
        this.screen = screen;
    }

    abstract String title();

    /** Lays it out from {@code y} down, and draws it when asked to. @return where it ends */
    abstract int draw(int x, int wide, int y, boolean draw);

    FontRenderer font() {
        return screen.font();
    }

    /** Wraps. @return where it ends */
    int text(String text, int x, int wide, int y, int color, boolean draw) {
        for (Object line : font().listFormattedStringToWidth(text, wide)) {
            if (draw && screen.visible(y, 9)) font().drawString((String) line, x, y, color);
            y += LINE;
        }
        return y;
    }

    void right(String text, int end, int y, int color) {
        font().drawString(text, end - font().getStringWidth(text), y, color);
    }

    /** @param part how much of it is full, from 0 to 1 */
    static void bar(double part, int x, int wide, int y, int color) {
        Gui.drawRect(x, y, x + wide, y + 4, 0xFF2A2A2E);
        Gui.drawRect(x, y, x + (int) Math.round(wide * Math.clamp(part, 0, 1)), y + 4, color);
    }

    /** A title with a line under it. @return where what's in it goes */
    int section(String title, int x, int wide, int y, boolean draw) {
        if (draw && screen.visible(y, 12)) {
            font().drawString(title, x, y, Skin.TEXT);
            Gui.drawRect(x, y + 12, x + wide, y + 13, Skin.LINE);
        }
        return y + 20;
    }

    record Choice(String label, boolean chosen, Runnable click) {}

    /** Buttons next to each other, on the next line when there's no room. @return where they end */
    int buttons(List<Choice> choices, int x, int wide, int y, boolean draw) {
        int left = x;
        for (var each : choices) {
            int room = font().getStringWidth(each.label) + 16;
            if (left > x && left + room > x + wide) {
                left = x;
                y += BUTTON + 3;
            }
            if (draw && screen.visible(y, BUTTON)) {
                boolean over = screen.buttonInside(left, y, room, BUTTON, false, screen.mouse(), each.click);
                var state = over || each.chosen ? Skin.State.LIT : Skin.State.NORMAL;
                Skin.button(left, y, room, BUTTON, state);
                font().drawStringWithShadow(each.label, left + 8, y + 4, state.label());
            }
            left += room + 3;
        }
        return y + BUTTON;
    }
}
