package dev.gtnhassistant.client;

import com.cleanroommc.bogosorter.ClientEventHandler;
import com.cleanroommc.bogosorter.common.config.Serializer;
import com.cleanroommc.bogosorter.common.config.SortRulesConfig;
import com.cleanroommc.bogosorter.mixins.early.minecraft.SlotAccessor;
import com.google.gson.Gson;
import com.google.gson.JsonObject;
import cpw.mods.fml.client.FMLClientHandler;
import cpw.mods.fml.common.FMLCommonHandler;
import cpw.mods.fml.common.eventhandler.SubscribeEvent;
import cpw.mods.fml.common.gameevent.TickEvent;
import dev.gtnhassistant.Api;
import dev.gtnhassistant.PlaygroundReload;
import java.io.File;
import java.util.Map;
import net.minecraft.client.Minecraft;
import net.minecraft.client.gui.GuiDownloadTerrain;
import net.minecraft.client.gui.GuiIngameMenu;
import net.minecraft.client.gui.GuiMainMenu;
import net.minecraft.client.gui.inventory.GuiContainer;
import net.minecraft.client.multiplayer.GuiConnecting;
import net.minecraft.client.multiplayer.ServerData;
import net.minecraft.entity.player.InventoryPlayer;
import net.minecraft.inventory.Slot;
import net.minecraft.util.Vec3;
import net.minecraft.world.EnumDifficulty;

/** Opens a chest and sorts it as the player would, to compare the assistant with. It also flies the player around, for videos. */
public final class PlaygroundHands {
    /** How long to leave the main menu up before joining, and between tries, in ticks. */
    private static final int PATIENCE = 60;

    private final Api api;
    /** The server to join, as {@code host:port}. Null before it's ready, and once the player is in. */
    private String join;
    /** The singleplayer world to open, by its folder. Null once the player is in. */
    private String world;
    private int waited;
    /** Where the player flies through, each x, y, z, yaw and pitch, from {@link #left} on for {@link #lasts} nanoseconds. Null when they're free. */
    private double[][] path;
    private long left, lasts;
    private boolean hasFlown;

    private PlaygroundHands(Api api) {
        this.api = api;
    }

    public static void start() throws Exception {
        var api = new Api(Integer.getInteger("gtnhassistant.playground", 25593), new File(Minecraft.getMinecraft().mcDataDir, "config/gtnh-assistant.token").toPath());
        var hands = new PlaygroundHands(api);
        api.route("/v1/play/join", request -> api.onGameThread(() -> {
            hands.join = request.get("address").getAsString();
            return Map.of();
        }));
        api.route("/v1/play/world", request -> api.onGameThread(() -> {
            hands.world = request.get("folder").getAsString();
            return Map.of();
        }));
        api.route("/v1/play/leave", request -> leave(api));
        api.route("/v1/play/pause", request -> api.onGameThread(() -> {
            Minecraft.getMinecraft().displayGuiScreen(request.get("on").getAsBoolean() ? new GuiIngameMenu() : null);
            return Map.of();
        }));
        api.route("/v1/play/open", request -> api.onGameThread(() -> open(request)));
        api.route("/v1/play/sort", request -> api.onGameThread(PlaygroundHands::sort));
        api.route("/v1/play/close", request -> api.onGameThread(() -> {
            Minecraft.getMinecraft().thePlayer.closeScreen();
            return Map.of();
        }));
        api.route("/v1/play/rules", request -> api.onGameThread(() -> rules(request)));
        api.route("/v1/play/fly", request -> api.onGameThread(() -> hands.fly(request)));
        api.route("/v1/play/reload", request -> PlaygroundReload.take(request.get("jar").getAsString(), request.get("folder").getAsString()));
        api.route("/v1/play/reloaded", request -> PlaygroundReload.state());
        FMLCommonHandler.instance().bus().register(hands);
        api.start();
    }

    @SubscribeEvent
    public void tick(TickEvent.ClientTickEvent event) {
        if (event.phase != TickEvent.Phase.END) return;
        api.tick();
        if (join != null || world != null) join();
    }

    /** {@code {"path": [[x, y, z, yaw, pitch], ...], "seconds"}}: starts slow, ends slow, and passes the points between on a curve. */
    private Object fly(JsonObject request) {
        path = new Gson().fromJson(request.get("path"), double[][].class);
        hasFlown = true;
        lasts = (long) (request.get("seconds").getAsDouble() * 1e9);
        left = System.nanoTime();
        return Map.of();
    }

    /** For each frame, since twenty steps a second would show. */
    @SubscribeEvent
    public void frame(TickEvent.RenderTickEvent event) {
        var player = Minecraft.getMinecraft().thePlayer;
        if (player == null || event.phase != TickEvent.Phase.START) return;
        // Or their arm is in the picture.
        if (hasFlown) player.setInvisible(true);
        if (path == null) return;
        double part = Math.min(1, (double) (System.nanoTime() - left) / lasts), at = part * part * (3 - 2 * part) * (path.length - 1);
        int from = Math.min((int) at, path.length - 2);
        var now = new double[5];
        for (int i = 0; i < 5; i++) now[i] = curve(path[Math.max(0, from - 1)][i], path[from][i], path[from + 1][i], path[Math.min(path.length - 1, from + 2)][i], at - from);
        player.capabilities.isFlying = true;
        player.motionX = player.motionY = player.motionZ = 0;
        player.setPosition(now[0], now[1] + player.yOffset, now[2]);
        player.prevPosX = player.lastTickPosX = player.posX;
        player.prevPosY = player.lastTickPosY = player.posY;
        player.prevPosZ = player.lastTickPosZ = player.posZ;
        player.rotationYaw = player.prevRotationYaw = (float) now[3];
        player.rotationPitch = player.prevRotationPitch = (float) now[4];
        if (part == 1) path = null;
    }

    /** Catmull-Rom, from b to c. */
    private static double curve(double a, double b, double c, double d, double t) {
        return b + t * (c - a + t * (2 * a - 5 * b + 4 * c - d + t * (3 * (b - c) + d - a))) / 2;
    }

    /** Waits for the main menu, and tries again if it's thrown out. */
    private void join() {
        var game = Minecraft.getMinecraft();
        if (game.theWorld != null) join = world = null;
        boolean isIdle = game.theWorld == null && game.currentScreen != null && !(game.currentScreen instanceof GuiConnecting) && !(game.currentScreen instanceof GuiDownloadTerrain);
        waited = isIdle ? waited + 1 : 0;
        if (waited < PATIENCE) return;
        waited = 0;
        if (world != null) {
            game.gameSettings.difficulty = EnumDifficulty.PEACEFUL;
            game.launchIntegratedServer(world, world, null);
            return;
        }
        FMLClientHandler.instance().setupServerList();
        FMLClientHandler.instance().connectToServer(new GuiMainMenu(), new ServerData("Playground", join));
    }

    /** Save and quit to title. The answer comes once all of it is saved. */
    private static Object leave(Api api) throws Exception {
        var server = api.onGameThread(() -> {
            var game = Minecraft.getMinecraft();
            var running = game.getIntegratedServer();
            game.theWorld.sendQuittingDisconnectingPacket();
            game.loadWorld(null);
            game.displayGuiScreen(new GuiMainMenu());
            return running;
        });
        while (!server.isServerStopped()) Thread.sleep(50);
        return Map.of();
    }

    /** {@code {"position", "side"}}: a right click on the block. */
    private static Object open(JsonObject request) {
        var game = Minecraft.getMinecraft();
        var at = request.getAsJsonArray("position");
        int x = at.get(0).getAsInt(), y = at.get(1).getAsInt(), z = at.get(2).getAsInt();
        boolean used = game.playerController.onPlayerRightClick(game.thePlayer, game.theWorld, game.thePlayer.getHeldItem(), x, y, z, request.get("side").getAsInt(), Vec3.createVectorHelper(x + 0.5, y + 0.5, z + 0.5));
        return Map.of("used", used);
    }

    /** What InventoryBogoSorter's own key does, on the open screen's first slot. */
    private static Object sort() {
        var screen = Minecraft.getMinecraft().currentScreen;
        if (!(screen instanceof GuiContainer container) || container.inventorySlots.inventorySlots.stream().noneMatch(PlaygroundHands::isFilled)) return Map.of("sorted", false, "screen", String.valueOf(screen));
        return Map.of("sorted", ClientEventHandler.sort(screen, (SlotAccessor) container.inventorySlots.getSlot(0)), "screen", screen.getClass().getSimpleName());
    }

    private static boolean isFilled(Object slot) {
        return !(((Slot) slot).inventory instanceof InventoryPlayer) && ((Slot) slot).getHasStack();
    }

    /** {@code {"ItemSortRules", "NbtSortRules"}}: the player's sort settings, saved as its own screen does. Gives the old ones. */
    private static Object rules(JsonObject request) {
        var old = new JsonObject();
        SortRulesConfig.save(old);
        if (request.has("ItemSortRules")) {
            SortRulesConfig.load(request);
            Serializer.saveConfig();
        }
        return old;
    }
}
