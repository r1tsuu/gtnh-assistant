package dev.gtnhassistant.server;

import com.google.gson.JsonObject;
import cpw.mods.fml.common.FMLCommonHandler;
import cpw.mods.fml.common.Mod;
import cpw.mods.fml.common.event.FMLLoadCompleteEvent;
import cpw.mods.fml.common.event.FMLServerStartedEvent;
import cpw.mods.fml.common.event.FMLServerStoppingEvent;
import cpw.mods.fml.common.eventhandler.SubscribeEvent;
import cpw.mods.fml.common.gameevent.PlayerEvent;
import cpw.mods.fml.common.gameevent.TickEvent;
import dev.gtnhassistant.Api;
import dev.gtnhassistant.PlaygroundReload;
import dev.gtnhassistant.client.PlaygroundHands;
import dev.gtnhassistant.playground.Scene;
import dev.gtnhassistant.playground.Scenes;
import dev.gtnhassistant.playground.Terrain;
import java.io.File;
import java.util.Map;
import net.minecraft.entity.player.EntityPlayerMP;
import net.minecraft.server.MinecraftServer;
import net.minecraft.world.WorldServer;
import net.minecraftforge.common.DimensionManager;

/**
 * Builds a {@link Scene} to try the assistant in. It's a mod of its own, which only {@code tools/playground/run.ts}
 * installs, and it does nothing in any world but the playground.
 */
@Mod(modid = "gtnhassistantplayground", name = "GTNH Assistant playground", version = "1", dependencies = "required-after:gtnhassistant", acceptableRemoteVersions = "*")
public final class Playground {
    private static final String WORLD = "GTNHAssistantPlayground";
    private Api api;

    @Mod.EventHandler
    public void clientLoaded(FMLLoadCompleteEvent event) throws Exception {
        if (FMLCommonHandler.instance().getSide().isClient()) PlaygroundHands.start();
    }

    @Mod.EventHandler
    public void started(FMLServerStartedEvent event) throws Exception {
        File world = DimensionManager.getCurrentSaveRootDirectory();
        if (!world.getName().equals(WORLD)) return;
        api = new Api(Integer.getInteger("gtnhassistant.playground", 25592), new File("config/gtnh-assistant.token").toPath());
        api.route("/v1/play/ready", request -> Map.of());
        api.route("/v1/play/generate", request -> api.onGameThread(() -> Terrain.generate(overworld(), request.get("radius").getAsInt(), request.get("from").getAsInt())));
        api.route("/v1/play/build", request -> api.onGameThread(() -> {
            Object built = pick(request).build();
            // In singleplayer they're there before the base is.
            for (Object each : MinecraftServer.getServer().getConfigurationManager().playerEntityList) toSpawn((EntityPlayerMP) each);
            return built;
        }));
        api.route("/v1/play/find", request -> api.onGameThread(() -> pick(request).describe()));
        api.route("/v1/play/visit", request -> api.onGameThread(() -> visit(request)));
        api.route("/v1/play/reload", request -> PlaygroundReload.take(request.get("jar").getAsString(), request.get("folder").getAsString()));
        api.route("/v1/play/reloaded", request -> PlaygroundReload.state());
        FMLCommonHandler.instance().bus().register(this);
        api.start();
    }

    private static Scene pick(JsonObject request) {
        return Scenes.make(request.get("scene").getAsString(), overworld());
    }

    @Mod.EventHandler
    public void stopping(FMLServerStoppingEvent event) throws Exception {
        // Also a build that came in later, which the game doesn't know about. In singleplayer the client goes on.
        if (FMLCommonHandler.instance().getSide().isServer()) PlaygroundReload.stop();
        else if (api != null) {
            FMLCommonHandler.instance().bus().unregister(this);
            api.stop();
            api = null;
        }
    }

    @SubscribeEvent
    public void tick(TickEvent.ServerTickEvent event) {
        if (event.phase != TickEvent.Phase.END) return;
        api.tick();
    }

    /** The first time, in the middle of the base and looking at the chests. The game would put them somewhere near, such as on the roof. */
    @SubscribeEvent
    public void joined(PlayerEvent.PlayerLoggedInEvent event) {
        var player = (EntityPlayerMP) event.player;
        if (player.getEntityData().getBoolean(WORLD)) return;
        player.getEntityData().setBoolean(WORLD, true);
        toSpawn(player);
    }

    private static void toSpawn(EntityPlayerMP player) {
        var spawn = overworld().getSpawnPoint();
        player.playerNetServerHandler.setPlayerLocation(spawn.posX + 0.5, spawn.posY, spawn.posZ + 0.5, 180, 10);
    }

    /** {@code {"to": [x, y, z, yaw, pitch]}}: puts the player there. */
    private static Object visit(JsonObject request) throws Api.Refused {
        EntityPlayerMP player = World.online(null);
        player.closeScreen();
        var to = request.getAsJsonArray("to");
        player.playerNetServerHandler.setPlayerLocation(to.get(0).getAsDouble(), to.get(1).getAsDouble(), to.get(2).getAsDouble(), to.get(3).getAsFloat(), to.get(4).getAsFloat());
        return Map.of();
    }

    private static WorldServer overworld() {
        return DimensionManager.getWorld(0);
    }
}
