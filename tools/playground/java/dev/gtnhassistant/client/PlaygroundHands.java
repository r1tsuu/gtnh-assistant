package dev.gtnhassistant.client;

import com.cleanroommc.bogosorter.ClientEventHandler;
import com.cleanroommc.bogosorter.common.config.Serializer;
import com.cleanroommc.bogosorter.common.config.SortRulesConfig;
import com.cleanroommc.bogosorter.mixins.early.minecraft.SlotAccessor;
import com.google.gson.JsonObject;
import cpw.mods.fml.common.FMLCommonHandler;
import cpw.mods.fml.common.eventhandler.SubscribeEvent;
import cpw.mods.fml.common.gameevent.TickEvent;
import dev.gtnhassistant.Api;
import java.io.File;
import java.util.Map;
import net.minecraft.client.Minecraft;
import net.minecraft.client.gui.inventory.GuiContainer;
import net.minecraft.entity.player.InventoryPlayer;
import net.minecraft.inventory.Slot;
import net.minecraft.util.Vec3;

/** Opens a chest and sorts it as the player would, to compare the assistant with. */
public final class PlaygroundHands {
    private final Api api;

    private PlaygroundHands(Api api) {
        this.api = api;
    }

    public static void start() throws Exception {
        var api = new Api(Integer.getInteger("gtnhassistant.playground", 25593), new File(Minecraft.getMinecraft().mcDataDir, "config/gtnh-assistant.token").toPath());
        api.route("/v1/play/open", request -> api.onGameThread(() -> open(request)));
        api.route("/v1/play/sort", request -> api.onGameThread(PlaygroundHands::sort));
        api.route("/v1/play/close", request -> api.onGameThread(() -> {
            Minecraft.getMinecraft().thePlayer.closeScreen();
            return Map.of();
        }));
        api.route("/v1/play/rules", request -> api.onGameThread(() -> rules(request)));
        FMLCommonHandler.instance().bus().register(new PlaygroundHands(api));
        api.start();
    }

    @SubscribeEvent
    public void tick(TickEvent.ClientTickEvent event) {
        if (event.phase == TickEvent.Phase.END) api.tick();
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
