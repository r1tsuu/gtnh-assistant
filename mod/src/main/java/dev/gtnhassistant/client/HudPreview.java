package dev.gtnhassistant.client;

import com.github.lunatrius.ingameinfo.Alignment;
import com.github.lunatrius.ingameinfo.InGameInfoCore;
import com.github.lunatrius.ingameinfo.client.gui.InfoText;
import com.github.lunatrius.ingameinfo.tag.Tag;
import dev.gtnhassistant.Api;
import java.io.IOException;
import java.util.EnumMap;
import java.util.List;
import java.util.Map;
import java.util.stream.Collectors;
import net.minecraft.client.Minecraft;
import net.minecraft.client.gui.GuiScreen;
import org.lwjgl.opengl.GL11;

/**
 * The HUD as a card in the chat would make it, before anything has changed. The mod's own code draws it, so it has the
 * icons, colors and values it'll have. Only loaded when the pack has InGame Info XML.
 */
final class HudPreview {
    /** From one line to the next, as the mod has it. */
    private static final int LINE = 10;
    /** How long the values stay, in nanoseconds. The mod asks for them every tick too. */
    private static final long FRESH = 50_000_000;

    private final Map<Alignment, List<InfoText>> lines = new EnumMap<>(Alignment.class);
    private final Map<Alignment, String> offsets = new EnumMap<>(Alignment.class);
    private final float scale;
    private final boolean isShown;
    private long updated;

    HudPreview(List<Threads.Change> changes) throws IOException, Api.Refused {
        var changed = changes.stream().collect(Collectors.toMap(each -> each.setting, each -> each.value));
        for (var at : Alignment.VALUES) {
            lines.put(at, Hud.drawn(at, now(Hud.setting(at), changed)));
            offsets.put(at, now(Hud.offset(at), changed));
        }
        scale = Integer.parseInt(now(Hud.SCALE, changed)) / 10f;
        isShown = now(Hud.SHOWN, changed).equals("true");
    }

    private static String now(String id, Map<String, String> changed) throws IOException, Api.Refused {
        return changed.containsKey(id) ? changed.get(id) : Hud.now(id);
    }

    /** @param wide the screen's, at the game's own GUI scale */
    void update(int wide, int tall) {
        long now = System.nanoTime();
        if (now - updated < FRESH) return;
        updated = now;
        Tag.update();
        // Each line works out where it goes from these.
        var core = InGameInfoCore.INSTANCE;
        int wideNow = core.scaledWidth, tallNow = core.scaledHeight;
        core.scaledWidth = (int) (wide / scale);
        core.scaledHeight = (int) (tall / scale);
        try {
            for (var at : Alignment.VALUES) {
                int x = at.x, y = at.y;
                at.setXY(offsets.get(at));
                int above = 0;
                for (var line : lines.get(at)) {
                    line.update(above);
                    if (line.isActive()) above++;
                }
                at.x = x;
                at.y = y;
            }
        } finally {
            core.scaledWidth = wideNow;
            core.scaledHeight = tallNow;
        }
    }

    /** As it is when the game draws the HUD. Without it, icons get hard edges. */
    private static void blend() {
        GL11.glEnable(GL11.GL_BLEND);
        GL11.glBlendFunc(GL11.GL_SRC_ALPHA, GL11.GL_ONE_MINUS_SRC_ALPHA);
    }

    /** All of it, where it goes on the screen. */
    private void draw() {
        if (!isShown) return;
        GL11.glPushMatrix();
        blend();
        GL11.glScalef(scale, scale, scale);
        for (var each : lines.values()) for (var line : each) line.draw();
        GL11.glPopMatrix();
        GL11.glColor4f(1, 1, 1, 1);
    }

    /**
     * The lines of one position, as large as they are on the screen, for the card.
     *
     * @param pixel how many of the chat's pixels one of the game's GUI takes
     * @return the height
     */
    int draw(Threads.Change of, int x, int y, int room, float pixel, boolean draw) {
        var at = Hud.at(of.setting);
        var all = lines.get(at);
        int widest = 1, tall = 0;
        for (var line : all) {
            if (!line.isActive()) continue;
            widest = Math.max(widest, line.getWidth());
            tall += LINE;
        }
        int mark = 8;
        float size = Math.min(scale * pixel, room / (float) (widest + mark));
        if (draw && tall > 0) {
            GL11.glPushMatrix();
            blend();
            GL11.glTranslatef(x, y, 0);
            GL11.glScalef(size, size, 1);
            int row = 0;
            for (int i = 0; i < all.size(); i++) {
                var line = all.get(i);
                if (!line.isActive()) continue;
                if (of.added != null && of.added.contains(i)) mark("+", row);
                int space = widest - line.getWidth();
                String side = at.name();
                line.x = mark + (side.endsWith("LEFT") ? 0 : side.endsWith("RIGHT") ? space : space / 2);
                line.y = row;
                line.draw();
                row += LINE;
            }
            GL11.glPopMatrix();
            GL11.glColor4f(1, 1, 1, 1);
        }
        return (int) Math.ceil(tall * size);
    }

    private static void mark(String text, int y) {
        Minecraft.getMinecraft().fontRenderer.drawString(text, 0, y, Skin.State.LIT.label());
    }

    /** All of it over the game, without the chat. A click or a key goes back to that. */
    static final class Screen extends GuiScreen {
        private static final String HINT = "Preview. Click or press a key to go back";

        private final GuiScreen from;
        private final HudPreview preview;

        Screen(GuiScreen from, HudPreview preview) {
            this.from = from;
            this.preview = preview;
        }

        @Override
        public void drawScreen(int mouseX, int mouseY, float partial) {
            preview.update(width, height);
            preview.draw();
            // Under the crosshair, where the HUD usually has nothing.
            int wide = fontRendererObj.getStringWidth(HINT), x = (width - wide) / 2, y = height / 2 + 24;
            drawRect(x - 6, y - 5, x + wide + 6, y + 13, 0xC0101012);
            fontRendererObj.drawString(HINT, x, y, Skin.TEXT);
        }

        @Override
        protected void mouseClicked(int mouseX, int mouseY, int button) {
            mc.displayGuiScreen(from);
        }

        @Override
        protected void keyTyped(char typed, int code) {
            mc.displayGuiScreen(from);
        }

        @Override
        public boolean doesGuiPauseGame() {
            return false;
        }
    }
}
