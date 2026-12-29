package dev.gtnhassistant.client;

import cpw.mods.fml.common.eventhandler.SubscribeEvent;
import cpw.mods.fml.common.network.FMLNetworkEvent;
import java.net.URI;
import java.nio.FloatBuffer;
import java.util.ArrayList;
import java.util.Arrays;
import java.util.Comparator;
import java.util.List;
import java.util.concurrent.CopyOnWriteArrayList;
import net.minecraft.block.BlockChest;
import net.minecraft.client.Minecraft;
import net.minecraft.client.gui.Gui;
import net.minecraft.client.renderer.RenderGlobal;
import net.minecraft.util.AxisAlignedBB;
import net.minecraft.world.World;
import net.minecraft.world.WorldProvider;
import net.minecraftforge.client.event.RenderGameOverlayEvent;
import net.minecraftforge.client.event.RenderWorldLastEvent;
import net.minecraftforge.event.entity.player.PlayerInteractEvent;
import org.lwjgl.BufferUtils;
import org.lwjgl.opengl.GL11;

/**
 * Places the chat's links point at. Clicking one outlines the block through walls, with the link's text over it, until
 * the player uses the block or some minutes have passed.
 */
public final class Pins {
    /**
     * The links look like {@code https://at.invalid/0/100,64,200;102,64,200#Tools}: the dimension, the blocks and
     * the text. GuideNH only takes real URLs, and nobody can own a name under .invalid.
     */
    static final String HOST = "at.invalid";

    private static final long LASTS = 5 * 60 * 1000;
    private static final int COLOR = 0xC79BFF, EDGE = 14, LINE = 13;

    private record Spot(int x, int y, int z) {}

    private record Pin(String name, int dimension, List<Spot> spots, long until) {}

    /** Where a pin's name goes, from -1 to 1 across the screen and up it. */
    private record Label(String text, float x, float y, boolean behind) {}

    /** Leaving a server clears them from the network's thread. */
    private final List<Pin> pins = new CopyOnWriteArrayList<>();

    private final List<Label> labels = new ArrayList<>();
    private final FloatBuffer buffer = BufferUtils.createFloatBuffer(16);

    private final Sounds sounds;
    private final Toasts toasts;

    Pins(Sounds sounds, Toasts toasts) {
        this.sounds = sounds;
        this.toasts = toasts;
    }

    /** @return the pin a link stands for, or null when it's another kind of link */
    private static Pin read(URI link) {
        if (link == null || !HOST.equals(link.getHost()) || QuestBook.isQuest(link)) return null;
        try {
            var path = link.getPath().split("/");
            var spots = new ArrayList<Spot>();
            for (String spot : path[2].split(";")) {
                var at = Arrays.stream(spot.split(","))
                        .mapToInt(Integer::parseInt)
                        .toArray();
                spots.add(new Spot(at[0], at[1], at[2]));
            }
            String name = link.getFragment();
            return new Pin(
                    name == null ? "Here" : name, Integer.parseInt(path[1]), spots, System.currentTimeMillis() + LASTS);
        } catch (RuntimeException broken) {
            return null;
        }
    }

    /** What a link's tooltip says, or null when it's another kind of link. */
    static String hint(URI link) {
        var pin = read(link);
        if (pin == null) return null;
        var spot = pin.spots.getFirst();
        String where = pin.spots.size() > 1 ? pin.spots.size() + " places" : spot.x + ", " + spot.y + ", " + spot.z;
        return "Click to see it in the world\n" + where + ", "
                + (pin.dimension == dimension() ? blocks(distance(nearest(pin))) + " away" : world(pin.dimension));
    }

    private static String world(int dimension) {
        try {
            return WorldProvider.getProviderForDimension(dimension).getDimensionName();
        } catch (RuntimeException unknown) {
            return "dimension " + dimension;
        }
    }

    /** @return false when it's another kind of link */
    boolean show(URI link) {
        var pin = read(link);
        if (pin == null) return false;
        pins.removeIf(each -> each.dimension == pin.dimension && each.spots.equals(pin.spots));
        pins.add(pin);
        sounds.pinned();
        if (pin.dimension != dimension()) toasts.note(Toasts.Mark.NOTE, pin.name + ": " + world(pin.dimension));
        return true;
    }

    private static int dimension() {
        return Minecraft.getMinecraft().thePlayer.dimension;
    }

    private static double distance(Spot spot) {
        return Math.sqrt(Minecraft.getMinecraft().thePlayer.getDistanceSq(spot.x + 0.5, spot.y + 0.5, spot.z + 0.5));
    }

    private static Spot nearest(Pin pin) {
        return pin.spots.stream()
                .min(Comparator.comparingDouble(Pins::distance))
                .orElseThrow();
    }

    private static String blocks(double distance) {
        long whole = Math.round(distance);
        return whole == 1 ? "1 block" : whole + " blocks";
    }

    /** The block's own shape, and both halves of a double chest. */
    private static AxisAlignedBB box(World world, Spot spot) {
        var box = AxisAlignedBB.getBoundingBox(spot.x, spot.y, spot.z, spot.x + 1, spot.y + 1, spot.z + 1);
        if (!world.blockExists(spot.x, spot.y, spot.z)) return box;
        var block = world.getBlock(spot.x, spot.y, spot.z);
        if (!(block instanceof BlockChest)) return box;
        for (int[] side : new int[][] {{1, 0}, {-1, 0}, {0, 1}, {0, -1}}) {
            int x = spot.x + side[0], z = spot.z + side[1];
            if (world.getBlock(x, spot.y, z) == block)
                box = box.func_111270_a(AxisAlignedBB.getBoundingBox(x, spot.y, z, x + 1, spot.y + 1, z + 1));
        }
        return box;
    }

    @SubscribeEvent
    public void draw(RenderWorldLastEvent event) {
        labels.clear();
        long now = System.currentTimeMillis();
        pins.removeIf(pin -> now > pin.until);
        var game = Minecraft.getMinecraft();
        if (pins.isEmpty() || game.thePlayer == null) return;
        var eye = game.renderViewEntity;
        double x = eye.lastTickPosX + (eye.posX - eye.lastTickPosX) * event.partialTicks;
        double y = eye.lastTickPosY + (eye.posY - eye.lastTickPosY) * event.partialTicks;
        double z = eye.lastTickPosZ + (eye.posZ - eye.lastTickPosZ) * event.partialTicks;
        float[] view = matrix(GL11.GL_MODELVIEW_MATRIX), lens = matrix(GL11.GL_PROJECTION_MATRIX);

        GL11.glPushAttrib(GL11.GL_ALL_ATTRIB_BITS);
        GL11.glDisable(GL11.GL_DEPTH_TEST);
        GL11.glDisable(GL11.GL_TEXTURE_2D);
        GL11.glDisable(GL11.GL_LIGHTING);
        GL11.glDisable(GL11.GL_FOG);
        GL11.glEnable(GL11.GL_BLEND);
        GL11.glBlendFunc(GL11.GL_SRC_ALPHA, GL11.GL_ONE_MINUS_SRC_ALPHA);
        GL11.glLineWidth(4);
        // It pulses, so it doesn't pass for part of the block.
        float bright = 0.75f + 0.25f * (float) Math.sin(now / 250.0);
        GL11.glColor4f(
                (COLOR >> 16 & 255) / 255f * bright,
                (COLOR >> 8 & 255) / 255f * bright,
                (COLOR & 255) / 255f * bright,
                1);
        for (Pin pin : pins) {
            if (pin.dimension != dimension()) continue;
            for (Spot spot : pin.spots)
                RenderGlobal.drawOutlinedBoundingBox(
                        box(game.theWorld, spot).expand(0.01, 0.01, 0.01).getOffsetBoundingBox(-x, -y, -z), -1);
            var near = nearest(pin);
            var box = box(game.theWorld, near);
            float[] at = through(lens, through(view, new float[] {
                (float) ((box.minX + box.maxX) / 2 - x),
                (float) (box.maxY + 0.35 - y),
                (float) ((box.minZ + box.maxZ) / 2 - z),
                1
            }));
            float depth = Math.max(0.01f, Math.abs(at[3]));
            labels.add(new Label(pin.name + ", " + blocks(distance(near)), at[0] / depth, at[1] / depth, at[3] <= 0));
        }
        GL11.glPopAttrib();
        GL11.glColor4f(1, 1, 1, 1);
    }

    private float[] matrix(int which) {
        buffer.clear();
        GL11.glGetFloat(which, buffer);
        float[] out = new float[16];
        buffer.get(out);
        return out;
    }

    private static float[] through(float[] matrix, float[] point) {
        float[] out = new float[4];
        for (int row = 0; row < 4; row++)
            for (int column = 0; column < 4; column++) out[row] += matrix[column * 4 + row] * point[column];
        return out;
    }

    /** Names stay on the screen: one that's out of view sits at the edge to turn to. */
    @SubscribeEvent
    public void draw(RenderGameOverlayEvent.Post event) {
        if (event.type != RenderGameOverlayEvent.ElementType.ALL || labels.isEmpty()) return;
        var font = Minecraft.getMinecraft().fontRenderer;
        int wide = event.resolution.getScaledWidth(), tall = event.resolution.getScaledHeight();
        var taken = new ArrayList<int[]>();
        for (Label label : labels) {
            boolean aside = label.behind || Math.abs(label.x) > 1 || Math.abs(label.y) > 1;
            String text = label.text;
            float x = label.x, y = label.y;
            if (label.behind || Math.abs(x) > 1) {
                boolean onRight = x >= 0;
                x = onRight ? 1 : -1;
                text = onRight ? text + " >" : "< " + text;
            }
            // Up and down mean little for what's behind.
            if (label.behind) y = 0;
            int half = font.getStringWidth(text) / 2;
            int left = Math.clamp(Math.round((x + 1) / 2 * wide) - half, 4, Math.max(4, wide - 2 * half - 4));
            int top = Math.clamp(Math.round((1 - y) / 2 * tall) - 9, EDGE, tall - 60);
            // Names that would cover each other go in a pile.
            int right = left + 2 * half;
            for (int[] other; (other = covering(taken, left, right, top)) != null; ) top = other[2] + LINE;
            taken.add(new int[] {left, right, top});
            Gui.drawRect(left - 3, top - 2, left + 2 * half + 3, top + 10, 0xB0140F1A);
            font.drawStringWithShadow(text, left, top, aside ? 0xFFB4ADBF : 0xFF000000 | COLOR);
        }
        GL11.glColor4f(1, 1, 1, 1);
        GL11.glEnable(GL11.GL_BLEND);
    }

    private static int[] covering(List<int[]> taken, int left, int right, int top) {
        for (int[] other : taken)
            if (left < other[1] + 6 && right > other[0] - 6 && Math.abs(top - other[2]) < LINE) return other;
        return null;
    }

    /** Using the block means it's found. */
    @SubscribeEvent
    public void use(PlayerInteractEvent event) {
        if (!event.world.isRemote || event.action != PlayerInteractEvent.Action.RIGHT_CLICK_BLOCK) return;
        for (Pin pin : List.copyOf(pins)) {
            if (pin.dimension != event.entityPlayer.dimension) continue;
            var left = pin.spots.stream()
                    .filter(spot -> !has(box(event.world, spot), event))
                    .toList();
            if (left.size() == pin.spots.size()) continue;
            pins.remove(pin);
            if (!left.isEmpty()) pins.add(new Pin(pin.name, pin.dimension, left, pin.until));
        }
    }

    private static boolean has(AxisAlignedBB box, PlayerInteractEvent event) {
        return event.x >= box.minX
                && event.x < box.maxX
                && event.y >= box.minY
                && event.y < box.maxY
                && event.z >= box.minZ
                && event.z < box.maxZ;
    }

    @SubscribeEvent
    public void leave(FMLNetworkEvent.ClientDisconnectionFromServerEvent event) {
        pins.clear();
    }
}
