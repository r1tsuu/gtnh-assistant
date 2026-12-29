package dev.gtnhassistant.client;

import cpw.mods.fml.common.eventhandler.SubscribeEvent;
import cpw.mods.fml.common.gameevent.TickEvent;
import java.util.ArrayList;
import java.util.List;
import net.minecraft.client.Minecraft;
import net.minecraft.client.gui.Gui;
import net.minecraft.client.gui.ScaledResolution;
import org.lwjgl.opengl.GL11;

/**
 * Small notes in the corner, over whatever screen is open: an answer that's ready, for one. The chat's key opens what the
 * newest one is about.
 */
public final class Toasts {
    /** In milliseconds. */
    private static final long LASTS = 7000, SLIDE = 180;

    private static final int MOST = 3, WIDEST = 170, TALL = 22, MARGIN = 4;

    enum Mark {
        DONE,
        CHOICE,
        FAILED,
        NOTE
    }

    /** @param thread what to open, or null. Only one of this and {@code page}, the ID of a page, is there. */
    record Toast(Mark mark, String text, Threads.Talk thread, String page, long since) {}

    private final List<Toast> toasts = new ArrayList<>();
    private final Skin skin = new Skin();
    /** What the player presses to open the chat. */
    private String key = "";

    void key(String name) {
        key = name;
    }

    void thread(Mark mark, Threads.Talk thread) {
        add(new Toast(mark, thread.title, thread, null, System.currentTimeMillis()));
    }

    void page(String title, String id) {
        add(new Toast(Mark.DONE, title, null, id, System.currentTimeMillis()));
    }

    void note(Mark mark, String text) {
        add(new Toast(mark, text, null, null, System.currentTimeMillis()));
    }

    private void add(Toast toast) {
        if (Minecraft.getMinecraft().thePlayer == null) return;
        // The resource pack may have changed since the last one.
        skin.read();
        // A second answer in the same thread, or a page sent again, takes the place of the first.
        toasts.removeIf(old -> toast.thread != null && old.thread == toast.thread
                || toast.page != null && toast.page.equals(old.page));
        toasts.addFirst(toast);
        while (toasts.size() > MOST) toasts.removeLast();
    }

    /** @return the newest that opens something, or null. It's taken off the screen. */
    Toast take() {
        for (var toast : toasts) {
            if (toast.thread == null && toast.page == null) continue;
            toasts.remove(toast);
            return toast;
        }
        return null;
    }

    /** After the open screen is drawn, so it's on top of that too. */
    @SubscribeEvent
    public void draw(TickEvent.RenderTickEvent event) {
        if (event.phase != TickEvent.Phase.END || toasts.isEmpty()) return;
        var game = Minecraft.getMinecraft();
        long now = System.currentTimeMillis();
        toasts.removeIf(toast -> now - toast.since > LASTS);
        if (game.thePlayer == null) toasts.clear();
        if (toasts.isEmpty() || game.gameSettings.hideGUI && game.currentScreen == null) return;

        game.entityRenderer.setupOverlayRendering();
        GL11.glPushAttrib(GL11.GL_ALL_ATTRIB_BITS);
        GL11.glDisable(GL11.GL_DEPTH_TEST);
        GL11.glDisable(GL11.GL_LIGHTING);
        GL11.glEnable(GL11.GL_BLEND);
        GL11.glBlendFunc(GL11.GL_SRC_ALPHA, GL11.GL_ONE_MINUS_SRC_ALPHA);
        GL11.glColor4f(1, 1, 1, 1);
        int right = new ScaledResolution(game, game.displayWidth, game.displayHeight).getScaledWidth() - MARGIN,
                y = MARGIN;
        for (var toast : toasts) {
            draw(toast, now, right, y);
            y += TALL + 2;
        }
        GL11.glPopAttrib();
        GL11.glColor4f(1, 1, 1, 1);
    }

    private void draw(Toast toast, long now, int right, int y) {
        var font = Minecraft.getMinecraft().fontRenderer;
        String text = toast.text;
        if (font.getStringWidth(text) > WIDEST)
            text = font.trimStringToWidth(text, WIDEST - font.getStringWidth("..."))
                            .stripTrailing() + "...";
        boolean opens = toast.thread != null || toast.page != null;
        int hint = opens && !key.isEmpty() ? font.getStringWidth(key) + 8 : 0;
        int wide = 25 + font.getStringWidth(text) + (hint == 0 ? 0 : hint + 6);
        // Slides in from the edge, and out again.
        long shown = Math.min(now - toast.since, toast.since + LASTS - now);
        float out = Math.clamp(1 - (float) shown / SLIDE, 0, 1);
        int x = right - wide + Math.round(out * out * (wide + MARGIN));

        skin.window(x, y, wide, TALL);
        mark(toast.mark, x + 7, y + 7);
        font.drawString(text, x + 19, y + 7, skin.title());
        if (hint == 0) return;
        int left = x + wide - hint - 6;
        Skin.button(left, y + 5, hint, 12, Skin.State.NORMAL);
        font.drawStringWithShadow(key, left + 4, y + 7, Skin.State.NORMAL.label());
    }

    private void mark(Mark mark, int x, int y) {
        var font = Minecraft.getMinecraft().fontRenderer;
        switch (mark) {
            case DONE -> {
                // A tick, two pixels thick.
                for (int i = 0; i < 3; i++) Gui.drawRect(x + i, y + 3 + i, x + i + 1, y + 5 + i, 0xFF4FC25A);
                for (int i = 0; i < 5; i++) Gui.drawRect(x + 3 + i, y + 4 - i, x + 4 + i, y + 6 - i, 0xFF4FC25A);
            }
            case CHOICE -> font.drawString("?", x + 1, y, 0xFFE3A93B);
            case FAILED -> font.drawString("!", x + 2, y, 0xFFE05A5A);
            case NOTE -> Gui.drawRect(x + 1, y + 2, x + 5, y + 6, Skin.BLUE);
        }
    }
}
