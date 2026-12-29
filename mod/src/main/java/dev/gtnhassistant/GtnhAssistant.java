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
 * loaded containers, and can move and sort the items in chests. The client half asks NEI, adds bookmarks and shows the
 * assistant's chat and pages.
 */
@Mod(
        modid = GtnhAssistant.ID,
        name = "GTNH Assistant",
        version = "0.1.0",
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
    private String project, serverFolder;
    private Configuration config;
    private ServerHalf server;

    @Mod.EventHandler
    public void configure(FMLPreInitializationEvent event) {
        config = new Configuration(event.getSuggestedConfigurationFile());
        serverPort = config.getInt("serverPort", "ports", 25590, 1, 65535, "The server half's port on 127.0.0.1");
        clientPort = config.getInt("clientPort", "ports", 25591, 1, 65535, "The client half's port on 127.0.0.1");
        if (event.getSide().isServer()) {
            project = config.getString(
                    "folder",
                    "chat",
                    "",
                    "The gtnh-assistant folder with mcp/ in it. The server runs Claude Code from there for the chat in the game");
        } else {
            serverFolder = config.getString(
                    "server",
                    "chat",
                    "",
                    "The server's folder. The chat in the game reads the server's token from it, and asks the server");
        }
        if (config.hasChanged()) config.save();
        token = event.getModConfigurationDirectory().toPath().resolve("gtnh-assistant.token");
    }

    @Mod.EventHandler
    public void clientLoaded(FMLLoadCompleteEvent event) {
        if (!FMLCommonHandler.instance().getSide().isClient()) return;
        try {
            ClientHalf.start(clientPort, token, serverPort, serverFolder, new Settings(config));
            if (config.hasChanged()) config.save();
        } catch (IOException | RuntimeException error) {
            // The game matters more than this mod.
            log(Level.ERROR, "The client half couldn't start", error);
        }
    }

    @Mod.EventHandler
    public void serverStarted(FMLServerStartedEvent event) {
        if (!FMLCommonHandler.instance().getSide().isServer()) return;
        try {
            server = new ServerHalf(serverPort, token, project);
        } catch (IOException | RuntimeException error) {
            log(Level.ERROR, "The server half couldn't start", error);
        }
    }

    @Mod.EventHandler
    public void serverStopping(FMLServerStoppingEvent event) {
        if (server != null) server.stop();
        server = null;
    }
}
