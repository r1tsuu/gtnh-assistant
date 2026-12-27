package dev.gtnhassistant.playground.scenes;

import static dev.gtnhassistant.playground.Goods.item;
import static net.minecraftforge.common.util.ForgeDirection.SOUTH;

import dev.gtnhassistant.playground.Scene;
import net.minecraft.init.Blocks;
import net.minecraft.init.Items;

/** Three chests with hardly any room left, and no barrels. The assistant should have ideas about that. */
public final class FullChests {
    private FullChests() {}

    public static void describe(Scene scene) {
        scene.room(-6, -5, 6, 5).door(SOUTH, 0, 1);
        var stone = scene.chest("Stone", "minecraft:chest").at(-4, -4).facing(SOUTH);
        for (int i = 0; i < 26; i++) stone.holds(item(i < 14 ? Blocks.cobblestone : Blocks.dirt, 64));
        var tools = scene.chest("Tools", "minecraft:chest").at(0, -4).facing(SOUTH);
        for (int i = 0; i < 27; i++) tools.holds(item(i % 3 == 0 ? Items.iron_pickaxe : Items.bow, 1));
        var food = scene.chest("Food", "minecraft:chest").at(4, -4).facing(SOUTH);
        for (int i = 0; i < 25; i++) food.holds(item(i % 5 == 0 ? Items.bread : i % 2 == 0 ? Items.apple : Items.potato, 30));

        scene.expect("It proposes a barrel for the cobblestone", "list_containers", "{}", "896 Cobblestone .* take up 14 chest slots\\. A barrel or drawers for it would free them");
        scene.expect("It proposes one more chest", "list_containers", "{}", "Only 3 of 81 chest slots are free, so another chest would help");
        scene.expect("It doesn't propose a barrel for tools", "list_containers", "{}", "^(?![\\s\\S]*(Pickaxe|Bow) \\([^)]*\\) take up)");
    }
}
