package dev.gtnhassistant.playground.scenes;

import static dev.gtnhassistant.playground.Goods.charged;
import static dev.gtnhassistant.playground.Goods.gt;
import static dev.gtnhassistant.playground.Goods.item;
import static net.minecraftforge.common.util.ForgeDirection.EAST;
import static net.minecraftforge.common.util.ForgeDirection.NORTH;
import static net.minecraftforge.common.util.ForgeDirection.SOUTH;
import static net.minecraftforge.common.util.ForgeDirection.WEST;

import dev.gtnhassistant.playground.Goods;
import dev.gtnhassistant.playground.Scene;
import gregtech.api.enums.ItemList;
import gregtech.api.enums.Materials;
import gregtech.api.enums.OrePrefixes;
import java.util.UUID;
import net.minecraft.init.Blocks;
import net.minecraft.init.Items;
import net.minecraft.item.ItemStack;

/**
 * A small LV base: a hall with one of every kind of storage, a row of machines on a battery buffer, a boiler and a
 * turbine, a bricked blast furnace, and an electric one that isn't finished.
 */
public final class LvBase {
    private LvBase() {}

    public static void describe(Scene scene) {
        scene.room(-15, -10, 15, 10).door(SOUTH, -1, 1).door(EAST, 8, 9);
        scene.sign(3, 9, "Playground", "Mess it up,", "it's rebuilt", "on every run");
        scene.block("minecraft:crafting_table").at(-7, 9);
        scene.block("minecraft:furnace").at(-6, 9);
        storage(scene);
        machines(scene);
    }

    private static void storage(Scene scene) {
        ItemStack cobble = item(Blocks.cobblestone, 64), iron = item(Items.iron_ingot, 64), copper = gt(OrePrefixes.ingot, Materials.Copper, 64);

        var spare = scene.chest("Double chest", "minecraft:chest").at(-13, -9).facing(SOUTH).twoWide();
        int slot = 0;
        for (ItemStack each : Goods.oddments()) {
            each.stackSize = Math.min(each.getMaxStackSize(), 7);
            spare.holds(slot, each);
            // Over the seam between the two chests, with a gap.
            slot += slot == 30 ? 2 : 1;
        }
        // Ten stacks of cobblestone, which want a barrel.
        var chest = scene.chest("Chest", "minecraft:chest").at(-10, -9).facing(SOUTH).holds(25, item(Items.clay_ball, 48));
        for (int i = 0; i < 10; i++) chest.holds(i * 2, cobble);
        scene.chest("Trapped chest", "minecraft:trapped_chest").at(-8, -9).facing(SOUTH).holds(5, item(Items.redstone, 40));
        var ironChest = scene.chest("Iron chest", "IronChest:BlockIronChest").at(-6, -9).facing(SOUTH).holds(0, iron).holds(7, iron).holds(53, gt(OrePrefixes.ingot, Materials.Steel, 50))
            .holds(20, copper).holds(21, gt(OrePrefixes.ingot, Materials.Tin, 64)).holds(22, gt(OrePrefixes.ingot, Materials.Bronze, 64));
        var diamondChest = scene.chest("Diamond chest", "IronChest:BlockIronChest@2").at(-4, -9).facing(SOUTH).holds(0, gt(OrePrefixes.plate, Materials.Steel, 32))
            .holds(9, item(ItemList.Circuit_Basic, 6)).holds(11, item(ItemList.Electric_Motor_LV, 4)).holds(12, item(ItemList.Hull_LV, 2)).holds(13, item(ItemList.Casing_BronzePlatedBricks, 12));
        scene.chest("Crystal chest", "IronChest:BlockIronChest@5").at(-2, -9).facing(SOUTH).holds(50, item(Items.diamond, 9));
        var woodBarrel = scene.chest("Et Futurum barrel", "etfuturum:barrel").at(0, -9).facing(SOUTH).holds(26, item(Items.wheat, 64));
        scene.chest("Shulker box", "etfuturum:shulker_box").at(2, -9).facing(SOUTH).holds(3, item(Items.ender_pearl, 16));
        scene.chest("Compressed chest", "avaritiaddons:CompressedChest").at(4, -9).facing(SOUTH).holds(242, item(Items.gold_ingot, 64));
        scene.chest("Infinity chest", "avaritiaddons:InfinityChest").at(6, -9).facing(SOUTH).holds(100, item(Items.quartz, 100_000)).countOnly();
        scene.digitalChest("Super chest", "gregtech:gt.blockmachines@135").at(8, -9).facing(SOUTH).holds(item(Blocks.netherrack, 1), 1_234_567);
        scene.digitalChest("Quantum chest", "gregtech:gt.blockmachines@125").at(10, -9).facing(SOUTH).holds(item(Blocks.end_stone, 1), 1_234_567);

        // Next to each other, so that the controller above reaches them all.
        var drawer = scene.drawers("Drawer", 1).at(-14, -6).facing(EAST).holds(0, cobble, 1000);
        scene.drawers("Drawers 1x2", 2).at(-14, -5).facing(EAST).holds(0, iron, 777).upgrade("StorageDrawers:upgrade@4");
        scene.drawers("Drawers 2x2", 4).at(-14, -4).facing(EAST).holds(0, item(Items.redstone, 1), 500).holds(2, copper, 64);
        scene.drawers("Locked drawer", 1).at(-14, -3).facing(EAST).holds(0, item(Items.gold_ingot, 1), 30).locked();
        scene.drawers("Locked empty drawer", 1).at(-14, -2).facing(EAST).locked();
        scene.drawers("Void drawer", 1).at(-14, -1).facing(EAST).isFullOf(0, item(Blocks.gravel, 1)).voids();
        scene.drawers("Creative drawer", 1).at(-14, 0).facing(EAST).holds(0, item(Blocks.obsidian, 1), 1).creative();
        scene.drawers("Another player's drawer", 1).at(-14, 1).facing(EAST).holds(0, item(Blocks.sponge, 1), 5).ownedBy(new UUID(1, 2));
        scene.block("StorageDrawers:controller").at(-14, 1, -6).facing(EAST);
        scene.block("StorageDrawers:controllerSlave").at(-14, 1, -5).facing(EAST);

        var barrel = scene.barrel("Barrel").at(14, -7).facing(WEST).holds(cobble, 640);
        scene.barrel("Big barrel").at(14, -5).facing(WEST).holds(iron, 9000).bigger(1);
        scene.barrel("Full barrel").at(14, -3).facing(WEST).holds(item(Blocks.sand, 1), 4090);
        // Once this one is empty, it still only takes coal.
        scene.barrel("Locked barrel").at(14, -1).facing(WEST).holds(item(Items.coal, 1), 1).locked();
        scene.barrel("Void barrel").at(14, 1).facing(WEST).holds(copper, 4096).voids();
        scene.barrel("Creative barrel").at(14, 3).facing(WEST).holds(item(Blocks.bedrock, 1), 100).creative();
        var linked = scene.barrel("Linked barrel").at(14, 5).facing(WEST).holds(item(Items.clay_ball, 1), 2000);
        scene.barrel("Linked barrel, the other one").at(14, 7).facing(WEST).linkedTo(linked);

        var ender = scene.chest("Ender chest", "EnderStorage:enderChest").at(-12, 9).holds(4, item(Items.emerald, 33)).countOnly();
        scene.chest("Ender chest, the other one", "EnderStorage:enderChest").at(-10, 9).twinOf(ender).countOnly();

        scene.expect("It proposes a barrel for ten stacks of cobblestone", "list_containers", "{}", "640 Cobblestone .* take up 10 chest slots\\. The .* has it already");
        scene.expect("Sorting everything skips barrels and drawers, whoever they belong to", "sort_containers", "{}", "^Sorted \\d+ containers");
        scene.breaks(cobble, chest, spare, diamondChest, barrel, ironChest, drawer, woodBarrel);
    }

    private static void machines(Scene scene) {
        ItemList[] row = {ItemList.Machine_LV_Macerator, ItemList.Machine_LV_Compressor, ItemList.Machine_LV_E_Furnace, ItemList.Machine_LV_AlloySmelter, ItemList.Machine_LV_Wiremill, ItemList.Machine_LV_Bender, ItemList.Machine_LV_Lathe, ItemList.Machine_LV_Assembler};
        for (int i = 0; i < row.length; i++) {
            var machine = scene.machine(row[i]).at(-4 + i, 4);
            // These two have work for a while.
            if (row[i] == ItemList.Machine_LV_Macerator) machine.input(item(Items.bone, 64));
            if (row[i] == ItemList.Machine_LV_E_Furnace) machine.input(item(Blocks.cactus, 64));
        }
        // 4x tin cable, since four batteries give 4 A. A thinner one burns.
        scene.cable("gregtech:gt.blockmachines@1248").from(-4, 5).to(4, 5);
        var buffer = scene.machine(ItemList.Battery_Buffer_2by2_LV).at(5, 5).facing(WEST);
        for (int i = 0; i < 4; i++) buffer.input(charged(ItemList.Battery_RE_LV_Lithium));
        scene.machine("gregtech:gt.blockmachines@100").at(9, 4);
        scene.machine(ItemList.Generator_Steam_Turbine_LV).at(11, 4);

        scene.machine(ItemList.Machine_Bricked_BlastFurnace).at(22, 1, -2).multiblock();
        // Its hatches are missing.
        scene.machine(ItemList.Machine_Multi_BlastFurnace).at(22, 7).multiblock();
    }
}
