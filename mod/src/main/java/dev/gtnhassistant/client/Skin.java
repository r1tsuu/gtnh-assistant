package dev.gtnhassistant.client;

import com.hfstudio.guidenh.guide.internal.recipe.WindowNinePatch;
import cpw.mods.fml.client.config.GuiUtils;
import dev.gtnhassistant.GtnhAssistant;
import java.io.IOException;
import javax.imageio.ImageIO;
import net.minecraft.client.Minecraft;
import net.minecraft.client.gui.Gui;
import net.minecraft.util.ResourceLocation;
import org.apache.logging.log4j.Level;
import org.lwjgl.opengl.GL11;

/**
 * Draws the chat's window with textures the resource pack can change: GuideNH's window, and Minecraft's buttons.
 * What's read goes in wells, which are dark in every pack, as the game's own text fields are.
 */
final class Skin {
    static final int TEXT = 0xFFEAEAEA,
            SOFT = 0xFFBDBDBD,
            DIM = 0xFF8C8C8C,
            BLUE = 0xFF62A8F8,
            ORANGE = 0xFFE8A34C,
            RED = 0xFFF08A8A,
            LINE = 0x40FFFFFF;
    /** What Minecraft writes on its buttons, and on one with the mouse over it. */
    private static final int LABEL = 0xFFE0E0E0, LABEL_LIT = 0xFFFFFFA0, LABEL_OFF = 0xFFA0A0A0;
    /** Around a window and a well. */
    static final int BORDER = WindowNinePatch.BORDER;

    private static final ResourceLocation WIDGETS = new ResourceLocation("textures/gui/widgets.png");

    enum State {
        OFF,
        NORMAL,
        LIT;

        int label() {
            return this == OFF ? LABEL_OFF : this == LIT ? LABEL_LIT : LABEL;
        }
    }

    /** Whether the pack's window can be seen through, and whether it's a light one. */
    private boolean glass, light;

    /** Looks at the middle of the pack's window. */
    void read() {
        glass = light = false;
        try (var file = Minecraft.getMinecraft()
                .getResourceManager()
                .getResource(WindowNinePatch.WINDOW)
                .getInputStream()) {
            var image = ImageIO.read(file);
            int color = image.getRGB(image.getWidth() / 2, image.getHeight() / 2);
            glass = color >>> 24 < 128;
            light = !glass && ((color >> 16 & 255) * 3 + (color >> 8 & 255) * 6 + (color & 255)) / 10 > 110;
        } catch (IOException | RuntimeException broken) {
            GtnhAssistant.log(
                    Level.WARN,
                    "The resource pack's window can't be read, so the chat takes it for a dark one",
                    broken);
        }
    }

    /** For what's written on the window itself. The game's own windows have dark titles. */
    int title() {
        return light ? 0xFF404040 : TEXT;
    }

    void window(int x, int y, int wide, int tall) {
        if (glass) Gui.drawRect(x + 2, y + 2, x + wide - 2, y + tall - 2, 0x70101012);
        WindowNinePatch.drawWindow(x, y, wide, tall);
    }

    void well(int x, int y, int wide, int tall) {
        WindowNinePatch.drawWindowInner(x, y, wide, tall);
        int in = BORDER - 1;
        Gui.drawRect(x + in, y + in, x + wide - in, y + tall - in, light ? 0xFF1A1A1C : 0x78101012);
        GL11.glColor4f(1, 1, 1, 1);
    }

    static void button(int x, int y, int wide, int tall, State state) {
        GL11.glEnable(GL11.GL_TEXTURE_2D);
        GuiUtils.drawContinuousTexturedBox(
                WIDGETS, x, y, 0, 46 + state.ordinal() * 20, wide, tall, 200, 20, 2, 3, 2, 2, 0);
    }
}
