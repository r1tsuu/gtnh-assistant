package dev.gtnhassistant.client;

import com.hfstudio.guidenh.guide.internal.util.DisplayScale;
import java.awt.image.BufferedImage;
import java.io.ByteArrayInputStream;
import java.io.IOException;
import java.util.Base64;
import javax.imageio.ImageIO;
import net.minecraft.client.gui.GuiScreen;
import net.minecraft.client.renderer.Tessellator;
import net.minecraft.client.renderer.texture.DynamicTexture;
import org.lwjgl.input.Keyboard;
import org.lwjgl.input.Mouse;
import org.lwjgl.opengl.GL11;
import org.lwjgl.opengl.GL12;
import org.lwjgl.opengl.GL30;

/** A picture from the chat on the whole screen. The wheel zooms, dragging moves it, and Esc goes back. */
final class PictureScreen extends GuiScreen {
    private static final int MARGIN = 10, HEADER = 22;
    private static final float CLOSEST = 8;

    /** A picture on the graphics card. */
    record Texture(DynamicTexture on, int width, int height) {
        static Texture of(String png) throws IOException {
            BufferedImage image =
                    ImageIO.read(new ByteArrayInputStream(Base64.getDecoder().decode(png)));
            if (image == null) throw new IOException("Not a picture");
            var on = new DynamicTexture(image);
            GL11.glBindTexture(GL11.GL_TEXTURE_2D, on.getGlTextureId());
            // It's mostly shown smaller than it is, and Minecraft's own settings would drop pixels from its text.
            GL11.glTexParameteri(GL11.GL_TEXTURE_2D, GL12.GL_TEXTURE_MAX_LEVEL, 1000);
            GL30.glGenerateMipmap(GL11.GL_TEXTURE_2D);
            GL11.glTexParameteri(GL11.GL_TEXTURE_2D, GL11.GL_TEXTURE_MIN_FILTER, GL11.GL_LINEAR_MIPMAP_LINEAR);
            GL11.glTexParameteri(GL11.GL_TEXTURE_2D, GL11.GL_TEXTURE_MAG_FILTER, GL11.GL_LINEAR);
            return new Texture(on, image.getWidth(), image.getHeight());
        }

        void draw(float x, float y, float wide, float tall) {
            GL11.glEnable(GL11.GL_TEXTURE_2D);
            GL11.glEnable(GL11.GL_BLEND);
            GL11.glBlendFunc(GL11.GL_SRC_ALPHA, GL11.GL_ONE_MINUS_SRC_ALPHA);
            GL11.glColor4f(1, 1, 1, 1);
            GL11.glBindTexture(GL11.GL_TEXTURE_2D, on.getGlTextureId());
            var corners = Tessellator.instance;
            corners.startDrawingQuads();
            corners.addVertexWithUV(x, y + tall, 0, 0, 1);
            corners.addVertexWithUV(x + wide, y + tall, 0, 1, 1);
            corners.addVertexWithUV(x + wide, y, 0, 1, 0);
            corners.addVertexWithUV(x, y, 0, 0, 0);
            corners.draw();
        }

        void delete() {
            on.deleteGlTexture();
        }
    }

    private final GuiScreen from;
    private final String title;
    private final Texture picture;
    /** How many times larger than when it fits the screen. */
    private float zoom = 1;
    /** The middle of the picture, from the middle of the screen. */
    private float x, y;

    private int grabbedX, grabbedY;

    PictureScreen(GuiScreen from, String title, Texture picture) {
        this.from = from;
        this.title = title;
        this.picture = picture;
    }

    /** GUI pixels for one of the picture's, when it fits the screen. Never larger than the picture itself. */
    private float fit() {
        return Math.min(
                1f / DisplayScale.scaleFactor(),
                Math.min((width - 2f * MARGIN) / picture.width, (height - HEADER - MARGIN) / (float) picture.height));
    }

    private float middleY() {
        return HEADER + (height - HEADER - MARGIN) / 2f;
    }

    @Override
    public void drawScreen(int mouseX, int mouseY, float partial) {
        drawRect(0, 0, width, height, 0xFF16181D);
        float wide = picture.width * fit() * zoom, tall = picture.height * fit() * zoom;
        picture.draw(width / 2f + x - wide / 2, middleY() + y - tall / 2, wide, tall);
        drawRect(0, 0, width, HEADER - 4, 0xE016181D);
        fontRendererObj.drawString(title, MARGIN, 5, 0xFFECE8F0);
        String hint = "Wheel to zoom, drag to move, Esc to go back";
        fontRendererObj.drawString(hint, width - MARGIN - fontRendererObj.getStringWidth(hint), 5, 0xFF827C8C);
    }

    @Override
    public void handleMouseInput() {
        super.handleMouseInput();
        int wheel = Mouse.getEventDWheel();
        if (wheel == 0) return;
        float before = zoom;
        zoom = Math.clamp(
                zoom * (wheel > 0 ? 1.25f : 0.8f), 1, Math.max(1, CLOSEST / (fit() * DisplayScale.scaleFactor())));
        // What's under the mouse stays there.
        float mouseX = Mouse.getEventX() * width / (float) mc.displayWidth - width / 2f;
        float mouseY = height - Mouse.getEventY() * height / (float) mc.displayHeight - middleY();
        x = mouseX - (mouseX - x) * zoom / before;
        y = mouseY - (mouseY - y) * zoom / before;
        keepInside();
    }

    private void keepInside() {
        float roomX = Math.max(0, picture.width * fit() * zoom - (width - 2 * MARGIN)) / 2;
        float roomY = Math.max(0, picture.height * fit() * zoom - (height - HEADER - MARGIN)) / 2;
        x = Math.clamp(x, -roomX, roomX);
        y = Math.clamp(y, -roomY, roomY);
    }

    @Override
    protected void mouseClicked(int mouseX, int mouseY, int button) {
        grabbedX = mouseX;
        grabbedY = mouseY;
    }

    @Override
    protected void mouseClickMove(int mouseX, int mouseY, int button, long held) {
        x += mouseX - grabbedX;
        y += mouseY - grabbedY;
        grabbedX = mouseX;
        grabbedY = mouseY;
        keepInside();
    }

    @Override
    protected void keyTyped(char typed, int code) {
        if (code == Keyboard.KEY_ESCAPE) mc.displayGuiScreen(from);
    }

    @Override
    public boolean doesGuiPauseGame() {
        return false;
    }
}
