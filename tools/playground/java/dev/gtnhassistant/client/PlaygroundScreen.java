package dev.gtnhassistant.client;

import java.util.Arrays;
import java.util.List;
import net.minecraft.client.Minecraft;
import net.minecraft.client.settings.KeyBinding;

/** What's left of the old build in the client when a new one comes in: the chat on the screen, and its key. */
public final class PlaygroundScreen {
    private static final String KEY = "key.gtnhassistant.chat";

    private PlaygroundScreen() {}

    /** Closes the chat or a page, and takes the key out of the controls. */
    public static Object before() throws ReflectiveOperationException {
        var game = Minecraft.getMinecraft();
        String shown = game.currentScreen == null ? "" : game.currentScreen.getClass().getName();
        boolean ours = shown.startsWith("dev.gtnhassistant.");
        if (ours) game.displayGuiScreen(null);
        var key = key();
        if (key != null) {
            game.gameSettings.keyBindings = Arrays.stream(game.gameSettings.keyBindings).filter(each -> each != key).toArray(KeyBinding[]::new);
            for (var field : KeyBinding.class.getDeclaredFields()) {
                if (field.getType() != List.class) continue;
                field.setAccessible(true);
                ((List<?>) field.get(null)).remove(key);
            }
        }
        return new Object[] {key == null ? null : key.getKeyCode(), ours};
    }

    /** Gives the new key what the player had picked, and opens the chat again if it was open. */
    public static void after(Object before) {
        var had = (Object[]) before;
        var key = key();
        if (key == null) return;
        if (had[0] != null) key.setKeyCode((Integer) had[0]);
        KeyBinding.resetKeyBindingArrayAndHash();
        // As if the player pressed it.
        if ((Boolean) had[1]) KeyBinding.onTick(key.getKeyCode());
    }

    private static KeyBinding key() {
        return Arrays.stream(Minecraft.getMinecraft().gameSettings.keyBindings).filter(each -> each.getKeyDescription().equals(KEY)).findFirst().orElse(null);
    }
}
