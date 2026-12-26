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
import net.minecraft.client.Minecraft;

/** NEI's view of the game, from the player's own client. */
public final class ClientHalf {
    private final Api api;

    private ClientHalf(Api api) {
        this.api = api;
    }

    public static void start(int port, Path token) throws IOException {
        var api = new Api(port, token);
        api.route("/v1/health", request -> api.onGameThread(() -> {
            var out = new LinkedHashMap<String, Object>();
            var game = Minecraft.getMinecraft();
            out.put("half", "client");
            out.put("player", game.getSession().getUsername());
            out.put("inWorld", game.theWorld != null);
            out.put("nei", Loader.isModLoaded("NotEnoughItems"));
            return out;
        }));
        api.route("/v1/machines", request -> api.onGameThread(() -> Machines.describe(request)));
        if (Loader.isModLoaded("NotEnoughItems")) {
            api.route("/v1/nei/query", request -> api.onGameThread(() -> Nei.query(request)));
            api.route("/v1/nei/bookmarks", request -> api.onGameThread(() -> Nei.bookmark(request)));
            if (Loader.isModLoaded("guidenh")) {
                api.route("/v1/icons", request -> Pictures.icons(api, request));
                api.route("/v1/multiblock", request -> Pictures.multiblock(api, request));
            }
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
