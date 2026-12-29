package dev.gtnhassistant.client;

import betterquesting.api.utils.UuidConverter;
import betterquesting.client.gui2.GuiQuest;
import betterquesting.questing.QuestDatabase;
import cpw.mods.fml.common.Loader;
import java.net.URI;
import java.util.UUID;
import net.minecraft.client.Minecraft;
import net.minecraft.client.gui.GuiScreen;

/** The chat's links to quests, which look like {@code https://at.invalid/quest/<its ID>}. */
final class QuestBook {
    private static final String PATH = "/quest/";

    private QuestBook() {}

    static boolean isQuest(URI link) {
        return link != null
                && Pins.HOST.equals(link.getHost())
                && link.getPath().startsWith(PATH);
    }

    /** Opens it in the quest book, where going back leads to {@code from}. @return false when the book doesn't have it */
    static boolean open(URI link, GuiScreen from) {
        return Loader.isModLoaded("betterquesting") && Book.open(link.getPath().substring(PATH.length()), from);
    }

    /** Only loaded when the pack has Better Questing. */
    private static final class Book {
        static boolean open(String text, GuiScreen from) {
            UUID id;
            try {
                id = UuidConverter.decodeUuid(text);
            } catch (RuntimeException broken) {
                return false;
            }
            if (!QuestDatabase.INSTANCE.containsKey(id)) return false;
            Minecraft.getMinecraft().displayGuiScreen(new GuiQuest(from, id));
            return true;
        }
    }
}
