package dev.gtnhassistant.playground;

import dev.gtnhassistant.playground.scenes.FullChests;
import dev.gtnhassistant.playground.scenes.LvBase;
import java.util.Map;
import java.util.TreeMap;
import java.util.function.Consumer;
import net.minecraft.world.WorldServer;

/** Every scene by its name. To make one, write a class like those in {@code scenes} and add it here. */
public final class Scenes {
    private static final Map<String, Consumer<Scene>> ALL = new TreeMap<>(Map.of(
        "lv-base", LvBase::describe,
        "full-chests", FullChests::describe));

    private Scenes() {}

    public static Scene make(String name, WorldServer world) {
        var describe = ALL.get(name);
        if (describe == null) throw new IllegalArgumentException("There's no scene " + name + ". There are " + String.join(" and ", ALL.keySet()));
        var scene = new Scene(world);
        describe.accept(scene);
        return scene;
    }
}
