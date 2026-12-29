package dev.gtnhassistant.client;

import dev.gtnhassistant.GtnhAssistant;
import java.awt.Desktop;
import java.io.IOException;
import java.net.URI;
import java.util.concurrent.TimeUnit;
import net.minecraft.client.Minecraft;
import net.minecraft.client.gui.GuiScreen;
import net.minecraft.util.Util;

/** Opens pages in the player's own browser. */
final class Browser {
    private Browser() {}

    /** @param failed runs on the game's thread when it didn't open. The link is on the clipboard then. */
    static void open(URI link, Runnable failed) {
        Thread.ofVirtual().start(() -> {
            if (browse(link)) return;
            var _ = Minecraft.getMinecraft().func_152344_a(() -> {
                GuiScreen.setClipboardString(link.toString());
                failed.run();
            });
        });
    }

    /** Can take a moment, so not on the game's thread. */
    private static boolean browse(URI link) {
        try {
            if (Util.getOSType() != Util.EnumOS.LINUX) {
                Desktop.getDesktop().browse(link);
                return true;
            }
            // Java only knows GNOME's way there.
            var opening = new ProcessBuilder("xdg-open", link.toString())
                    .redirectErrorStream(true)
                    .redirectOutput(ProcessBuilder.Redirect.DISCARD)
                    .start();
            // On some desktops it stays around as long as the browser.
            return !opening.waitFor(8, TimeUnit.SECONDS) || opening.exitValue() == 0;
        } catch (IOException | InterruptedException | RuntimeException | LinkageError broken) {
            GtnhAssistant.LOG.warn("Opening a page on " + link.getHost() + " in the browser failed", broken);
            return false;
        }
    }
}
