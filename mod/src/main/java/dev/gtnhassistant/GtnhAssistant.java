package dev.gtnhassistant;

import cpw.mods.fml.common.FMLCommonHandler;
import cpw.mods.fml.common.Mod;
import cpw.mods.fml.common.event.FMLLoadCompleteEvent;
import cpw.mods.fml.common.event.FMLPreInitializationEvent;
import cpw.mods.fml.common.event.FMLServerStartedEvent;
import cpw.mods.fml.common.event.FMLServerStoppingEvent;
import dev.gtnhassistant.client.ClientHalf;
import dev.gtnhassistant.server.ServerHalf;
import java.io.IOException;
import java.nio.file.Path;
import net.minecraftforge.common.config.Configuration;
import org.apache.logging.log4j.LogManager;
import org.apache.logging.log4j.Logger;

/**
 * Serves what the game knows to a program on the same computer. The server half has recipes, quests, players and
 * loaded containers. The client half asks NEI and adds bookmarks. Neither changes the world.
 */
@Mod(modid = GtnhAssistant.ID, name = "GTNH Assistant", version = "0.1.0",
    dependencies = "required-after:gregtech;after:NotEnoughItems;after:betterquesting;after:IC2", acceptableRemoteVersions = "*")
public final class GtnhAssistant {
    public static final String ID = "gtnhassistant";
    public static final Logger LOG = LogManager.getLogger("GTNH Assistant");

    private Path token;
    private int serverPort, clientPort;
    private ServerHalf server;

    @Mod.EventHandler
    public void configure(FMLPreInitializationEvent event) {
        var config = new Configuration(event.getSuggestedConfigurationFile());
        serverPort = config.getInt("serverPort", "ports", 25590, 1, 65535, "The server half's port on 127.0.0.1");
        clientPort = config.getInt("clientPort", "ports", 25591, 1, 65535, "The client half's port on 127.0.0.1");
        if (config.hasChanged()) config.save();
        token = event.getModConfigurationDirectory().toPath().resolve("gtnh-assistant.token");
    }

    @Mod.EventHandler
    public void clientLoaded(FMLLoadCompleteEvent event) {
        if (!FMLCommonHandler.instance().getSide().isClient()) return;
        try {
            ClientHalf.start(clientPort, token);
        } catch (IOException | RuntimeException error) {
            // The game matters more than this mod.
            LOG.error("The client half couldn't start", error);
        }
    }

    @Mod.EventHandler
    public void serverStarted(FMLServerStartedEvent event) {
        if (!FMLCommonHandler.instance().getSide().isServer()) return;
        try {
            server = new ServerHalf(serverPort, token);
        } catch (IOException | RuntimeException error) {
            LOG.error("The server half couldn't start", error);
        }
    }

    @Mod.EventHandler
    public void serverStopping(FMLServerStoppingEvent event) {
        if (server != null) server.stop();
        server = null;
    }
}
