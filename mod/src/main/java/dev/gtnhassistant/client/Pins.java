package dev.gtnhassistant.client;

import codechicken.nei.guihook.GuiContainerManager;
import cpw.mods.fml.common.eventhandler.SubscribeEvent;
import cpw.mods.fml.common.network.FMLNetworkEvent;
import dev.gtnhassistant.Stacks;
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
import net.minecraft.client.renderer.RenderHelper;
import net.minecraft.client.renderer.Tessellator;
import net.minecraft.item.ItemStack;
import net.minecraft.util.AxisAlignedBB;
import net.minecraft.world.World;
import net.minecraft.world.WorldProvider;
import net.minecraftforge.client.event.RenderGameOverlayEvent;
import net.minecraftforge.client.event.RenderWorldLastEvent;
import net.minecraftforge.event.entity.player.PlayerInteractEvent;
import org.lwjgl.BufferUtils;
import org.lwjgl.opengl.GL11;
import org.lwjgl.opengl.GL12;

/**
 * Places the chat's links point at. Clicking one outlines the block through walls, with the link's text over it, until
 * the player uses the block or some minutes have passed. One that's only somewhere to go, such as a biome, goes once the
 * player is there, and stays for as long as they're getting closer.
 */
public final class Pins {
    /**
     * The links look like {@code https://at.invalid/0/100,64,200;102,64,200#Tools}: the dimension, the blocks and
     * the text. {@code 100,64,200..104,70,204} is a box between two corners, and a link with one of those is an area,
     * with one outline around all of it. {@code ?near} is for somewhere to go, and {@code ?icon=minecraft:bread@0} puts
     * that item next to the text. GuideNH only takes real URLs, and nobody can own a name under .invalid.
     */
    static final String HOST = "at.invalid";

    private static final long LASTS = 5 * 60 * 1000;
    /** How close is there, in blocks. */
    private static final int THERE = 10;

    private static final int COLOR = 0xC79BFF, EDGE = 12, ICON = 16;

    /** A block, or a box of them. The first corner has the lowest numbers, and the far one is part of it. */
    private record Spot(int x, int y, int z, int farX, int farY, int farZ) {
        static Spot read(String text) {
            int[] at = Arrays.stream(text.split(",|\\.\\."))
                    .mapToInt(Integer::parseInt)
                    .toArray();
            int far = at.length > 3 ? 3 : 0;
            return new Spot(
                    Math.min(at[0], at[far]),
                    Math.min(at[1], at[far + 1]),
                    Math.min(at[2], at[far + 2]),
                    Math.max(at[0], at[far]),
                    Math.max(at[1], at[far + 1]),
                    Math.max(at[2], at[far + 2]));
        }

        boolean isBox() {
            return x != farX || y != farY || z != farZ;
        }

        AxisAlignedBB box() {
            return AxisAlignedBB.getBoundingBox(x, y, z, farX + 1, farY + 1, farZ + 1);
        }

        /** Where it starts and ends along x, y or z. */
        int[] ends(int axis) {
            return switch (axis) {
                case 0 -> new int[] {x, farX + 1};
                case 1 -> new int[] {y, farY + 1};
                default -> new int[] {z, farZ + 1};
            };
        }
    }

    private static final class Pin {
        final String name;
        /** Null for none. */
        final ItemStack icon;

        final int dimension;
        final boolean isArea;
        List<Spot> spots;
        /** An area's outline, as lines from three numbers to three others. */
        List<int[]> outline = List.of();
        /** Whether it's somewhere to go. Its height is often a guess, so only the way over land counts. */
        boolean near;
        /** How close the player has been, for somewhere to go. */
        double closest = Double.MAX_VALUE;

        long until = System.currentTimeMillis() + LASTS;

        Pin(String name, ItemStack icon, int dimension, List<Spot> spots, boolean near) {
            this.name = name;
            this.icon = icon;
            this.dimension = dimension;
            this.spots = spots;
            this.near = near;
            isArea = spots.stream().anyMatch(Spot::isBox);
        }

        /** Around all of it. */
        AxisAlignedBB box() {
            return spots.stream()
                    .map(Spot::box)
                    .reduce(AxisAlignedBB::func_111270_a)
                    .orElseThrow();
        }
    }

    /** Where a pin's name goes, from -1 to 1 across the screen and up it. */
    private record Label(String text, ItemStack icon, float x, float y, boolean behind) {}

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
            var spots = Arrays.stream(path[2].split(";")).map(Spot::read).toList();
            boolean near = false;
            ItemStack icon = null;
            String query = link.getQuery();
            for (String each : query == null ? new String[0] : query.split("&")) {
                if (each.equals("near")) near = true;
                if (each.startsWith("icon=")) icon = Stacks.stack(each.substring("icon=".length()));
            }
            String name = link.getFragment();
            return new Pin(name == null ? "Here" : name, icon, Integer.parseInt(path[1]), spots, near);
        } catch (RuntimeException broken) {
            return null;
        }
    }

    /** What a link's tooltip says, or null when it's another kind of link. */
    static String hint(URI link) {
        var pin = read(link);
        if (pin == null) return null;
        var spot = pin.spots.getFirst();
        var box = pin.box();
        String where = pin.isArea
                ? Math.round(box.maxX - box.minX) + " x " + Math.round(box.maxY - box.minY) + " x "
                        + Math.round(box.maxZ - box.minZ) + " blocks"
                : pin.spots.size() > 1 ? pin.spots.size() + " places" : spot.x + ", " + spot.y + ", " + spot.z;
        return "Click to see it in the world\n" + where + ", "
                + (pin.dimension == dimension() ? blocks(distance(pin)) + " away" : world(pin.dimension));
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
        if (pin.isArea) pin.outline = outline(pin.spots);
        // It would be gone before they saw it.
        if (isThere(pin)) pin.near = false;
        pins.add(pin);
        sounds.pinned();
        if (pin.dimension != dimension()) toasts.note(Toasts.Mark.NOTE, pin.name + ": " + world(pin.dimension));
        return true;
    }

    private static int dimension() {
        return Minecraft.getMinecraft().thePlayer.dimension;
    }

    /** To the middle of the block, or of the closest one in a box. */
    private static double distance(Pin pin, Spot spot) {
        var player = Minecraft.getMinecraft().thePlayer;
        return Math.sqrt(player.getDistanceSq(
                Math.clamp(player.posX, spot.x + 0.5, spot.farX + 0.5),
                pin.near ? player.posY : Math.clamp(player.posY, spot.y + 0.5, spot.farY + 0.5),
                Math.clamp(player.posZ, spot.z + 0.5, spot.farZ + 0.5)));
    }

    private static double distance(Pin pin) {
        return distance(pin, nearest(pin));
    }

    private static Spot nearest(Pin pin) {
        return pin.spots.stream()
                .min(Comparator.comparingDouble(spot -> distance(pin, spot)))
                .orElseThrow();
    }

    private static boolean isThere(Pin pin) {
        return pin.near && pin.dimension == dimension() && distance(pin) <= THERE;
    }

    /** The minutes for somewhere to go start over with every block the player gets closer than before. */
    private static void follow(Pin pin) {
        if (!pin.near || pin.dimension != dimension()) return;
        double now = distance(pin);
        if (now > pin.closest - 1) return;
        pin.closest = now;
        pin.until = System.currentTimeMillis() + LASTS;
    }

    private static String blocks(double distance) {
        long whole = Math.round(distance);
        return whole == 1 ? "1 block" : whole + " blocks";
    }

    /** The block's own shape, and both halves of a double chest. */
    private static AxisAlignedBB box(World world, Spot spot) {
        var box = spot.box();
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

    /** The edges of boxes taken as one shape: none where they touch, and none across a flat side. */
    private static List<int[]> outline(List<Spot> spots) {
        // Between two of these, nothing changes.
        int[][] steps = new int[3][];
        for (int axis = 0; axis < 3; axis++) {
            int along = axis;
            steps[axis] = spots.stream()
                    .flatMapToInt(spot -> Arrays.stream(spot.ends(along)))
                    .sorted()
                    .distinct()
                    .toArray();
        }
        // With room around it, so that the outside is empty.
        var full = new boolean[steps[0].length + 1][steps[1].length + 1][steps[2].length + 1];
        for (Spot spot : spots) {
            int[][] from = new int[3][];
            for (int axis = 0; axis < 3; axis++) {
                int[] ends = spot.ends(axis);
                from[axis] = new int[] {
                    Arrays.binarySearch(steps[axis], ends[0]) + 1, Arrays.binarySearch(steps[axis], ends[1]) + 1
                };
            }
            for (int i = from[0][0]; i < from[0][1]; i++)
                for (int j = from[1][0]; j < from[1][1]; j++)
                    for (int k = from[2][0]; k < from[2][1]; k++) full[i][j][k] = true;
        }
        var out = new ArrayList<int[]>();
        for (int axis = 0; axis < 3; axis++) {
            int across = (axis + 1) % 3, over = (axis + 2) % 3;
            int[] at = new int[3];
            for (at[axis] = 1; at[axis] < steps[axis].length; at[axis]++)
                for (at[across] = 0; at[across] < steps[across].length; at[across]++)
                    for (at[over] = 0; at[over] < steps[over].length; at[over]++) {
                        // The four around this line.
                        boolean a = full[at[0]][at[1]][at[2]];
                        at[across]++;
                        boolean b = full[at[0]][at[1]][at[2]];
                        at[over]++;
                        boolean d = full[at[0]][at[1]][at[2]];
                        at[across]--;
                        boolean c = full[at[0]][at[1]][at[2]];
                        at[over]--;
                        if (a == b && c == d || a == c && b == d) continue;
                        int[] line = new int[6];
                        line[axis] = steps[axis][at[axis] - 1];
                        line[axis + 3] = steps[axis][at[axis]];
                        line[across] = line[across + 3] = steps[across][at[across]];
                        line[over] = line[over + 3] = steps[over][at[over]];
                        out.add(line);
                    }
        }
        return out;
    }

    @SubscribeEvent
    public void draw(RenderWorldLastEvent event) {
        labels.clear();
        long now = System.currentTimeMillis();
        pins.removeIf(pin -> now > pin.until);
        var game = Minecraft.getMinecraft();
        if (pins.isEmpty() || game.thePlayer == null) return;
        pins.removeIf(Pins::isThere);
        pins.forEach(Pins::follow);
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
            if (pin.isArea) {
                var lines = Tessellator.instance;
                lines.startDrawing(GL11.GL_LINES);
                for (int[] line : pin.outline) {
                    lines.addVertex(line[0] - x, line[1] - y, line[2] - z);
                    lines.addVertex(line[3] - x, line[4] - y, line[5] - z);
                }
                lines.draw();
            } else
                for (Spot spot : pin.spots)
                    RenderGlobal.drawOutlinedBoundingBox(
                            box(game.theWorld, spot).expand(0.01, 0.01, 0.01).getOffsetBoundingBox(-x, -y, -z), -1);
            var near = nearest(pin);
            var box = pin.isArea ? pin.box() : box(game.theWorld, near);
            float[] at = through(lens, through(view, new float[] {
                (float) ((box.minX + box.maxX) / 2 - x),
                (float) (box.maxY + 0.35 - y),
                (float) ((box.minZ + box.maxZ) / 2 - z),
                1
            }));
            float depth = Math.max(0.01f, Math.abs(at[3]));
            String text = pin.name + ", " + blocks(distance(pin, near));
            labels.add(new Label(text, pin.icon, at[0] / depth, at[1] / depth, at[3] <= 0));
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
            int icon = label.icon == null ? 0 : ICON + 3;
            // The text goes in the middle of an icon's height.
            int high = label.icon == null ? 12 : ICON + 2;
            int length = font.getStringWidth(text) + icon;
            int left = Math.clamp(Math.round((x + 1) / 2 * wide) - length / 2, 4, Math.max(4, wide - length - 4));
            int top = Math.clamp(Math.round((1 - y) / 2 * tall) + 1 - high, EDGE, tall - 62);
            // Names that would cover each other go in a pile.
            int right = left + length;
            for (int[] other; (other = covering(taken, left, right, top, top + high)) != null; ) top = other[3] + 1;
            taken.add(new int[] {left, right, top, top + high});
            Gui.drawRect(left - 3, top, right + 3, top + high, 0xB0140F1A);
            if (label.icon != null) drawIcon(label.icon, left, top + 1);
            font.drawStringWithShadow(text, left + icon, top + (high - 8) / 2, aside ? 0xFFB4ADBF : 0xFF000000 | COLOR);
        }
        GL11.glColor4f(1, 1, 1, 1);
        GL11.glEnable(GL11.GL_BLEND);
    }

    private static void drawIcon(ItemStack icon, int x, int y) {
        GL11.glPushAttrib(GL11.GL_ALL_ATTRIB_BITS);
        RenderHelper.enableGUIStandardItemLighting();
        GL11.glEnable(GL12.GL_RESCALE_NORMAL);
        GL11.glColor4f(1, 1, 1, 1);
        // It handles items that can't be drawn.
        GuiContainerManager.drawItem(x, y, icon);
        RenderHelper.disableStandardItemLighting();
        GL11.glPopAttrib();
    }

    private static int[] covering(List<int[]> taken, int left, int right, int top, int bottom) {
        for (int[] other : taken)
            if (left < other[1] + 6 && right > other[0] - 6 && top <= other[3] && bottom >= other[2]) return other;
        return null;
    }

    /** Using the block means it's found, and so does any block of an area. */
    @SubscribeEvent
    public void use(PlayerInteractEvent event) {
        if (!event.world.isRemote || event.action != PlayerInteractEvent.Action.RIGHT_CLICK_BLOCK) return;
        for (Pin pin : List.copyOf(pins)) {
            if (pin.dimension != event.entityPlayer.dimension) continue;
            var left = pin.spots.stream()
                    .filter(spot -> !has(box(event.world, spot), event))
                    .toList();
            if (left.size() == pin.spots.size()) continue;
            if (left.isEmpty() || pin.isArea) pins.remove(pin);
            else pin.spots = left;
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
