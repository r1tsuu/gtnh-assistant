package dev.gtnhassistant.client;

import net.minecraft.client.Minecraft;
import net.minecraft.client.audio.ISound;
import net.minecraft.client.audio.PositionedSound;
import net.minecraft.util.ResourceLocation;

/** The game's own sounds, so resource packs change these too. */
final class Sounds {
    private final Settings settings;

    Sounds(Settings settings) {
        this.settings = settings;
    }

    /** The same everywhere, unlike a sound from a place in the world. */
    private static final class Everywhere extends PositionedSound {
        Everywhere(String name, float volume, float pitch) {
            super(new ResourceLocation(name));
            this.volume = volume;
            field_147663_c = pitch;
            field_147666_i = ISound.AttenuationType.NONE;
        }
    }

    private static void play(String name, float volume, float pitch) {
        Minecraft.getMinecraft().getSoundHandler().playSound(new Everywhere(name, volume, pitch));
    }

    /** As every button in the game does, so it has no switch of its own. */
    void click() {
        play("gui.button.press", 0.25f, 1);
    }

    void sent() {
        if (settings.sounds()) play("random.pop", 0.35f, 1.3f);
    }

    /** @param watched when the player saw the answer come in anyway */
    void answered(boolean watched) {
        if (settings.sounds()) play("random.orb", watched ? 0.15f : 0.6f, 1);
    }

    void failed() {
        if (settings.sounds()) play("note.bass", 0.35f, 0.7f);
    }

    void pinned() {
        if (settings.sounds()) play("note.pling", 0.6f, 1.5f);
    }
}
