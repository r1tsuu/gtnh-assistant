package dev.gtnhassistant.server;

import com.google.gson.JsonObject;
import cpw.mods.fml.common.FMLCommonHandler;
import cpw.mods.fml.common.Loader;
import cpw.mods.fml.common.eventhandler.SubscribeEvent;
import cpw.mods.fml.common.gameevent.TickEvent;
import dev.gtnhassistant.Api;
import dev.gtnhassistant.GtnhAssistant;
import dev.gtnhassistant.Machines;
import java.io.IOException;
import java.io.Reader;
import java.nio.file.Files;
import java.nio.file.Path;
import java.util.ArrayList;
import java.util.LinkedHashMap;
import java.util.Map;
import java.util.Properties;
import java.util.function.BooleanSupplier;
import net.minecraft.server.MinecraftServer;
import net.minecraftforge.common.DimensionManager;
import org.apache.logging.log4j.Level;

public final class ServerHalf {
    private final Api api;
    private volatile Recipes recipes;
    private volatile String indexFailure;

    /**
     * @param checkout this project's folder, for the program that answers the chat. Empty for the one in the jar.
     * @param inClient whether it's for a singleplayer world. A server on this computer can have the port then.
     */
    public ServerHalf(int port, Path token, String checkout, boolean inClient, BooleanSupplier isPaused)
            throws IOException {
        api = new Api(port, token, inClient, isPaused);
        // The token is in the config folder of the server, or of the client for a singleplayer world.
        Path folder = token.toAbsolutePath().normalize().getParent().getParent();
        var chat = new Chat(api, checkout, folder);
        api.route("/v1/health", request -> health());
        api.route("/v1/items", request -> index().items());
        api.route("/v1/recipes/maps", request -> index().maps());
        api.route("/v1/recipes/query", request -> index().query(request));
        api.route("/v1/recipes/try", request -> {
            var recipes = index();
            return api.onGameThread(() -> Trial.run(request, recipes));
        });
        api.route("/v1/machines", request -> Machines.describe(request));
        api.route("/v1/worldgen", request -> api.onGameThread(Worldgen::all));
        api.route("/v1/biomes", request -> api.onGameThread(Worldgen::biomes));
        api.route("/v1/player", request -> api.onGameThread(() -> World.player(request)));
        api.route("/v1/rules", request -> api.onGameThread(() -> Rules.read(request)));
        api.route("/v1/inspect", request -> api.onGameThread(() -> Inspect.answer(request)));
        api.route("/v1/mobs", request -> api.onGameThread(() -> Mobs.near(request)));
        api.route("/v1/live", request -> api.onGameThread(() -> Fields.live(request)));
        api.route("/v1/watch", request -> Watch.start(api, request));
        api.route("/v1/containers", request -> api.onGameThread(() -> World.containers(request)));
        api.route("/v1/storage", request -> api.onGameThread(() -> Storage.list(request)));
        api.route("/v1/flows", request -> api.onGameThread(() -> Flows.read(request)));
        api.route("/v1/storage/move", request -> api.onGameThread(() -> Storage.move(request)));
        api.route("/v1/storage/kinds", request -> api.onGameThread(() -> Storage.kinds(request)));
        api.route("/v1/storage/sort", request -> api.onGameThread(() -> Storage.sort(request)));
        api.route("/v1/explore", request -> Explore.chunks(api, request));
        api.routeForClient("/v1/chat", chat::answer);
        if (Loader.isModLoaded("betterquesting")) {
            api.route("/v1/quests", request -> api.onGameThread(Quests::all));
            api.route("/v1/quests/progress", request -> api.onGameThread(() -> Quests.progress(request)));
        }
        if (Loader.isModLoaded("serverutilities")) {
            api.route("/v1/claims", request -> api.onGameThread(() -> Claims.read(request)));
            api.route("/v1/claims/home", request -> api.onGameThread(() -> Claims.home(request)));
            api.route("/v1/claims/load", request -> api.onGameThread(() -> Claims.load(request)));
        } else
            api.route("/v1/claims", request -> {
                throw new Api.Refused(
                        501, "This server doesn't have ServerUtilities, which homes and claimed chunks come from");
            });
        if (Loader.isModLoaded("TConstruct") && Loader.isModLoaded("IguanaTweaksTConstruct")) {
            api.route("/v1/tinkers/kinds", request -> api.onGameThread(Tinkers::kinds));
            api.route("/v1/tinkers/parts", request -> api.onGameThread(() -> Tinkers.parts(request)));
            api.route("/v1/tinkers/held", request -> api.onGameThread(() -> Tinkers.held(request)));
            api.route("/v1/tinkers/try", request -> api.onGameThread(() -> Tinkers.attempt(request)));
        }
        FMLCommonHandler.instance().bus().register(this);
        var indexer = new Thread(
                () -> {
                    try {
                        recipes = new Recipes();
                    } catch (Throwable error) {
                        indexFailure = error.toString();
                        GtnhAssistant.log(Level.ERROR, "Reading the recipes failed", error);
                    }
                },
                "GTNH Assistant recipes");
        indexer.setDaemon(true);
        indexer.start();
        api.start();
        GtnhAssistant.LOG.info("The server half is on 127.0.0.1:" + port());
    }

    public int port() {
        return api.port();
    }

    public void stop() {
        FMLCommonHandler.instance().bus().unregister(this);
        // In singleplayer, another world can come after this one.
        Watch.clear();
        Claims.clear();
        Trial.clear();
        api.stop();
    }

    @SubscribeEvent
    public void tick(TickEvent.ServerTickEvent event) {
        if (event.phase != TickEvent.Phase.END) return;
        Watch.tick();
        api.tick();
    }

    private Recipes index() throws Api.Refused {
        if (indexFailure != null) throw new Api.Refused(500, "Reading the recipes failed: " + indexFailure);
        var ready = recipes;
        if (ready == null) throw new Api.Refused(503, "Still reading the recipes. Try again in a few seconds.");
        return ready;
    }

    private Map<String, Object> health() {
        var out = new LinkedHashMap<String, Object>();
        out.put("half", "server");
        out.put("pack", packVersion());
        out.put("world", world());
        if (api.isPaused()) out.put("paused", true);
        out.put(
                "players",
                new ArrayList<>(java.util.List.of(MinecraftServer.getServer().getAllUsernames())));
        var ready = recipes;
        out.put(
                "recipes",
                ready != null ? ready.summary() : indexFailure != null ? "failed: " + indexFailure : "loading");
        return out;
    }

    /** The folder of the world. */
    static String world() {
        return DimensionManager.getCurrentSaveRootDirectory()
                .getAbsoluteFile()
                .toPath()
                .normalize()
                .toString();
    }

    static String packVersion() {
        var properties = new Properties();
        try (Reader in = Files.newBufferedReader(
                Loader.instance().getConfigDir().toPath().resolve("DreamCoreMod.properties"))) {
            properties.load(in);
        } catch (IOException missing) {
            return null;
        }
        return properties.getProperty("displayedModpackVersion");
    }

    static String text(JsonObject request, String key) {
        return request.has(key) && !request.get(key).isJsonNull()
                ? request.get(key).getAsString()
                : null;
    }
}
