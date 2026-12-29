package dev.gtnhassistant;

import cpw.mods.fml.common.FMLCommonHandler;
import cpw.mods.fml.common.Mod;
import cpw.mods.fml.common.event.FMLLoadCompleteEvent;
import cpw.mods.fml.common.event.FMLPreInitializationEvent;
import cpw.mods.fml.common.event.FMLServerStartedEvent;
import cpw.mods.fml.common.event.FMLServerStoppingEvent;
import dev.gtnhassistant.client.ClientHalf;
import dev.gtnhassistant.client.Settings;
import dev.gtnhassistant.server.ServerHalf;
import java.io.IOException;
import java.io.PrintWriter;
import java.io.StringWriter;
import java.nio.file.Path;
import net.minecraftforge.common.config.Configuration;
import org.apache.logging.log4j.Level;
import org.apache.logging.log4j.LogManager;
import org.apache.logging.log4j.Logger;

/**
 * Serves what the game knows to a program on the same computer. The server half has recipes, quests, players and
 * loaded containers, and can move and sort the items in chests. In singleplayer it runs in the client, while a world is
 * open. The client half asks NEI, adds bookmarks and shows the
 * assistant's chat and pages.
 */
@Mod(
        modid = GtnhAssistant.ID,
        name = "GTNH Assistant",
        version = Tags.VERSION,
        dependencies = "required-after:gregtech;after:NotEnoughItems;after:betterquesting;after:IC2",
        acceptableRemoteVersions = "*")
public final class GtnhAssistant {
    public static final String ID = "gtnhassistant";
    public static final Logger LOG = LogManager.getLogger("GTNH Assistant");

    /** The pack's log4j can throw while it looks up the classes in a stack trace, so it only gets text. */
    public static void log(Level level, String what, Throwable error) {
        var trace = new StringWriter();
        error.printStackTrace(new PrintWriter(trace));
        LOG.log(level, what + "\n" + trace);
    }

    private Path token;
    private int serverPort, clientPort;
    private String checkout;
    private Configuration config;
    /** Null in a client without a world of its own open. */
    private volatile ServerHalf server;

    @Mod.EventHandler
    public void configure(FMLPreInitializationEvent event) {
        config = new Configuration(event.getSuggestedConfigurationFile());
        serverPort = config.getInt("serverPort", "ports", 25590, 1, 65535, "The server half's port on 127.0.0.1");
        clientPort = config.getInt("clientPort", "ports", 25591, 1, 65535, "The client half's port on 127.0.0.1");
        checkout = config.getString(
                "folder",
                "chat",
                "",
                "A checkout of gtnh-assistant, to answer the chat with that and not with what's in this mod. A client only uses it for singleplayer worlds");
        if (config.hasChanged()) config.save();
        token = event.getModConfigurationDirectory().toPath().resolve("gtnh-assistant.token");
    }

    @Mod.EventHandler
    public void clientLoaded(FMLLoadCompleteEvent event) {
        if (!FMLCommonHandler.instance().getSide().isClient()) return;
        try {
            ClientHalf.start(clientPort, token, this::port, new Settings(config));
            if (config.hasChanged()) config.save();
        } catch (IOException | RuntimeException error) {
            // The game matters more than this mod.
            log(Level.ERROR, "The client half couldn't start", error);
        }
    }

    @Mod.EventHandler
    public void serverStarted(FMLServerStartedEvent event) {
        boolean inClient = FMLCommonHandler.instance().getSide().isClient();
        try {
            server = new ServerHalf(
                    serverPort, token, checkout, inClient, inClient ? ClientHalf::isPaused : () -> false);
        } catch (IOException | RuntimeException error) {
            log(Level.ERROR, "The server half couldn't start", error);
        }
    }

    @Mod.EventHandler
    public void serverStopping(FMLServerStoppingEvent event) {
        if (server != null) server.stop();
        server = null;
    }

    /** Where the client finds the server half, or 0 when the world is its own and the half didn't start. */
    private int port() {
        var own = server;
        if (own != null) return own.port();
        return ClientHalf.isSingleplayer() ? 0 : serverPort;
    }
}
