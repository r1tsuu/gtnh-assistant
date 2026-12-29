package dev.gtnhassistant.client;

import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import net.minecraft.client.Minecraft;
import net.minecraft.client.gui.ScaledResolution;
import net.minecraftforge.common.config.Configuration;

/** What the player can change about the chat, kept in the mod's config file. */
public final class Settings {
    private static final int LARGEST = 10;
    /** How long Claude thinks: what Claude Code calls it, and what the chat does. */
    static final Map<String, String> REASONING = new LinkedHashMap<>();

    static {
        REASONING.put("low", "Low");
        REASONING.put("medium", "Medium");
        REASONING.put("high", "High");
        REASONING.put("xhigh", "Extra High");
        REASONING.put("max", "Max");
    }

    private static final String[] MODELS = {
        "claude-opus-5-6",
        "claude-sonnet-5-6",
        "claude-opus-5-5",
        "claude-sonnet-5-5",
        "claude-fable-5-2",
        "claude-haiku-5-5"
    };

    private final Configuration config;
    /** Like the game's GUI scale, but only for the chat. 0 fits it to the screen. */
    private int textSize;

    private boolean sounds, suggestions;
    private final List<String> models;
    /** Empty for Claude Code's own default. */
    private String model, reasoning;

    public Settings(Configuration config) {
        this.config = config;
        textSize = config.getInt(
                "textSize",
                "chat",
                0,
                0,
                LARGEST,
                "How large the chat is, like the game's GUI Scale. 0 picks one for the screen. The chat's - and + buttons change it too");
        sounds = config.getBoolean(
                "sounds",
                "chat",
                true,
                "Whether the chat plays sounds, such as a ding when an answer is ready. Buttons always click");
        suggestions = config.getBoolean(
                "suggestions",
                "chat",
                true,
                "Whether a new chat has questions about what you're up to, and an answer comes with a guess at what you type next, which Tab puts in. Claude's small model writes both, which uses a little of your Claude plan");
        models = List.of(config.getStringList(
                "models",
                "chat",
                MODELS,
                "The models to choose from in the chat, by the names Claude Code knows them by"));
        model = config.getString("model", "chat", "", "The model picked in the chat. Empty for the default");
        reasoning = config.getString(
                "reasoning",
                "chat",
                "",
                "How long Claude thinks, as picked in the chat: " + String.join(", ", REASONING.keySet())
                        + ". Empty for the default");
        if (!REASONING.containsKey(reasoning)) reasoning = "";
    }

    boolean sounds() {
        return sounds;
    }

    boolean suggestions() {
        return suggestions;
    }

    void useSounds(boolean on) {
        sounds = on;
        config.get("chat", "sounds", true).set(on);
        config.save();
    }

    void useSuggestions(boolean on) {
        suggestions = on;
        config.get("chat", "suggestions", true).set(on);
        config.save();
    }

    List<String> models() {
        return models;
    }

    String model() {
        return model;
    }

    String reasoning() {
        return reasoning;
    }

    void useModel(String next) {
        model = next;
        config.get("chat", "model", "").set(next);
        config.save();
    }

    void useReasoning(String next) {
        reasoning = next;
        config.get("chat", "reasoning", "").set(next);
        config.save();
    }

    /** What the game's GUI scale has to be while the chat is drawn. */
    int scale() {
        var game = Minecraft.getMinecraft();
        if (textSize > 0) return fits(textSize) ? textSize : factor(textSize);
        return Math.min(factor(game.gameSettings.guiScale), Math.max(2, game.displayHeight / 400));
    }

    /** @param by 1 for larger and -1 for smaller, or 0 to go back to the one that fits the screen */
    void resize(int by) {
        int next = by == 0 ? 0 : scale() + by;
        if (next != 0 && !fits(next)) return;
        textSize = next;
        config.get("chat", "textSize", 0).set(next);
        config.save();
    }

    boolean fits(int scale) {
        return scale >= 1 && scale <= LARGEST && factor(scale) == scale;
    }

    /** What the game makes of a GUI scale. It has to leave room for 320 by 240, and 0 is as large as that allows. */
    private static int factor(int scale) {
        var game = Minecraft.getMinecraft();
        int before = game.gameSettings.guiScale;
        game.gameSettings.guiScale = scale;
        try {
            return new ScaledResolution(game, game.displayWidth, game.displayHeight).getScaleFactor();
        } finally {
            game.gameSettings.guiScale = before;
        }
    }
}
