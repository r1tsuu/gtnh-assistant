package dev.gtnhassistant.client;

import cpw.mods.fml.common.FMLCommonHandler;
import cpw.mods.fml.common.Loader;
import cpw.mods.fml.common.eventhandler.SubscribeEvent;
import cpw.mods.fml.common.gameevent.TickEvent;
import dev.gtnhassistant.Api;
import dev.gtnhassistant.GtnhAssistant;
import dev.gtnhassistant.Machines;
import java.io.IOException;
import java.nio.file.Path;
import java.util.LinkedHashMap;
import java.util.Map;
import java.util.function.IntSupplier;
import net.minecraft.client.Minecraft;
import net.minecraftforge.common.MinecraftForge;

/** NEI's view of the game from the player's own client, and the assistant's chat and pages in it. */
public final class ClientHalf {
    private final Api api;

    private ClientHalf(Api api) {
        this.api = api;
    }

    /** Whether the world that's open runs in this client. */
    public static boolean isSingleplayer() {
        return Minecraft.getMinecraft().isIntegratedServerRunning();
    }

    /** Whether it stands still. That never happens on a server, or once a world is open to others. */
    public static boolean isPaused() {
        return isSingleplayer() && Minecraft.getMinecraft().isGamePaused();
    }

    /** @param serverPort where the server half is, asked for every time, since it can be a singleplayer world's */
    public static void start(int port, Path token, IntSupplier serverPort, Settings settings) throws IOException {
        var api = new Api(port, token);
        api.route(
                "/v1/health",
                request -> api.onGameThread(() -> {
                    var out = new LinkedHashMap<String, Object>();
                    var game = Minecraft.getMinecraft();
                    out.put("half", "client");
                    out.put("player", game.getSession().getUsername());
                    out.put("inWorld", game.theWorld != null);
                    out.put("nei", Loader.isModLoaded("NotEnoughItems"));
                    return out;
                }));
        api.route("/v1/machines", request -> api.onGameThread(() -> Machines.describe(request)));
        if (Loader.isModLoaded("bogosorter"))
            api.route("/v1/looks", request -> api.onGameThread(() -> Appearance.of(request)));
        if (Loader.isModLoaded("visualprospecting")) {
            api.route("/v1/veins", request -> api.onGameThread(Veins::found));
            api.route("/v1/veins/mark", request -> api.onGameThread(() -> Veins.mark(request)));
            api.route("/v1/blocks", request -> api.onGameThread(() -> Veins.blocks(request)));
        }
        if (Loader.isModLoaded("journeymap")) {
            api.route("/v1/waypoints/change", request -> api.onGameThread(() -> Waypoints.change(request)));
            api.route("/v1/waypoints/undo", request -> api.onGameThread(() -> Waypoints.undo(request)));
            api.route("/v1/map/draw", request -> Mapper.draw(api, request));
            api.route("/v1/map/mobs", request -> api.onGameThread(() -> MobIcons.find(request)));
        }
        if (Loader.isModLoaded("NotEnoughItems")) {
            api.route("/v1/nei/query", request -> api.onGameThread(() -> Nei.query(request)));
            api.route("/v1/nei/bookmarks", request -> api.onGameThread(() -> Nei.bookmark(request)));
            if (Loader.isModLoaded("guidenh")) {
                api.route("/v1/icons", request -> Pictures.icons(api, request));
                api.route("/v1/multiblock", request -> Pictures.multiblock(api, request));
            }
        }
        if (Loader.isModLoaded("guidenh")) {
            var sounds = new Sounds(settings);
            var toasts = new Toasts();
            var threads = new Threads(
                    token.resolveSibling("gtnh-assistant-threads"), token, port, serverPort, settings, sounds, toasts);
            var pages = new Pages(token.resolveSibling("gtnh-assistant-pages"), threads, settings, sounds, toasts);
            api.route("/v1/page", request -> pages.show(api, request));
            api.route("/v1/view", request -> pages.view(api, request));
            if (Loader.isModLoaded("angelica")) {
                api.route("/v1/graphics", request -> api.onGameThread(() -> Graphics.describe(request, threads.tuner)));
                api.route(
                        "/v1/graphics/check",
                        request -> api.onGameThread(
                                () -> Map.of("changes", Graphics.check(request.getAsJsonArray("changes")))));
                FMLCommonHandler.instance().bus().register(threads.tuner);
                if (Loader.isModLoaded("InGameInfoXML")) {
                    api.route("/v1/hud", request -> api.onGameThread(() -> Hud.describe(request)));
                    api.route(
                            "/v1/hud/check", request -> api.onGameThread(() -> Map.of("changes", Hud.check(request))));
                }
            }
            FMLCommonHandler.instance().bus().register(pages);
            FMLCommonHandler.instance().bus().register(pages.pins);
            MinecraftForge.EVENT_BUS.register(pages.pins);
            FMLCommonHandler.instance().bus().register(threads);
            FMLCommonHandler.instance().bus().register(toasts);
        }
        FMLCommonHandler.instance().bus().register(new ClientHalf(api));
        api.start();
        GtnhAssistant.LOG.info("The client half is on 127.0.0.1:" + port);
    }

    @SubscribeEvent
    public void tick(TickEvent.ClientTickEvent event) {
        if (event.phase == TickEvent.Phase.END) api.tick();
    }
}
