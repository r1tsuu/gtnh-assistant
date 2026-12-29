package dev.gtnhassistant.playground.scenes;

import static dev.gtnhassistant.playground.Goods.charged;
import static dev.gtnhassistant.playground.Goods.gt;
import static dev.gtnhassistant.playground.Goods.item;
import static gregtech.api.enums.MetaTileEntityIDs.Controller_SteamCentrifugeMulti;
import static gregtech.api.enums.MetaTileEntityIDs.Controller_SteamMaceratorMulti;
import static gregtech.api.enums.MetaTileEntityIDs.Controller_SteamWasherMulti;
import static gregtech.api.enums.MetaTileEntityIDs.HIGH_PRESSURE_SOLAR_BOILER;
import static gregtech.api.enums.MetaTileEntityIDs.Hatch_Input_Bus_Steam;
import static gregtech.api.enums.MetaTileEntityIDs.Hatch_Input_Steam;
import static gregtech.api.enums.MetaTileEntityIDs.Hatch_Output_Bus_Steam;
import static gregtech.api.enums.MetaTileEntityIDs.SMALL_COAL_BOILER;
import static net.minecraftforge.common.util.ForgeDirection.DOWN;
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
 * turbine, a bricked blast furnace, and an electric one that isn't finished. South of it are solar boilers, whose steam runs two
 * turbines in the hall and a line of steam multiblocks that washes copper ore.
 */
public final class LvBase {
    private static final String WATER_PIPE = "pipeMediumPotin", STEAM_PIPE = "pipeLargePotin", ITEM_PIPE = "pipeMediumTin", TIN_CABLE = "cableGt04Tin";

    private LvBase() {}

    public static void describe(Scene scene) {
        scene.room(-15, -10, 15, 10).door(SOUTH, -1, 1).door(EAST, 8, 9);
        scene.sign(3, 9, "Playground", "Mess it up,", "it's rebuilt", "on every run");
        scene.block("minecraft:crafting_table").at(-7, 9);
        scene.block("minecraft:furnace").at(-6, 9);
        storage(scene);
        machines(scene);
        steam(scene);
        ore(scene);
        // Its rooms differ a little each time the world is generated.
        scene.expect("It finds the dungeon next to the base", "find_in_world", "{\"structure\": \"roguelike_dungeon\"}", "\\n(8|9|10)\\d, [2-5]\\d: \\d+ spawners, y 9 to 50\\n");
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
        scene.digitalChest("Super chest", ItemList.Super_Chest_LV).at(8, -9).facing(SOUTH).holds(item(Blocks.netherrack, 1), 1_234_567);
        scene.digitalChest("Quantum chest", ItemList.Quantum_Chest_LV).at(10, -9).facing(SOUTH).holds(item(Blocks.end_stone, 1), 1_234_567);

        scene.chest("Chest of tools", "minecraft:chest").at(12, -9).facing(SOUTH).holds(0, Goods.usedPickaxe()).holds(1, item("TConstruct:metalPattern@2", 1)).holds(2, item(Items.flint, 20)).holds(3, item(Items.lava_bucket, 1));
        scene.block("TConstruct:Smeltery").at(-13, 9);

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
        scene.expect("It reads a Tinkers' tool in a chest", "tinker_tools", "{}", "Iron Pickaxe \\(Iron Pickaxe Head, Wooden Tool Rod, Wooden Binding\\), in the chest at [^]*148 of 188 durability left[^]*2 free modifier slots[^]*Tool level 4, 300 of ");
        scene.expect("It says what to change on it, and that it's worn", "tinker_tools", "{\"tool\": \"pickaxe\"}", "Repair it before[^]*Steel Pickaxe Head as the head: [^\\n]*mining level 3 -> 4, 5 \\(Obsidian\\) once boosted[^]*tool XP 300 -> [^]*50 Redstone( Dust)?: [^]*## Or a new one");
        scene.expect("It builds the best pickaxe from what's there", "tinker_tools", "{\"make\": \"pickaxe\"}", "\\n1\\. Steel Pickaxe Head, [^]*Fastest: ");
        lists(scene);
        scene.breaks(cobble, chest, spare, diamondChest, barrel, ironChest, drawer, woodBarrel);
    }

    /** What's the same in every world of the pack. */
    private static void lists(Scene scene) {
        scene.expect("It knows where an ore can be", "worldgen", "{\"ore\": \"ruby\"}", "^Ores: Ruby Ore \\(gregtech:[^]*\\nRedstone: top Redstone Ore, [^]*size 24, density 2, weight 60[^]*\\nOverworld \\(T0\\): \\d[^\\n]*Redstone [\\d.]+% y 5 to 40[^]*From the running server");
        scene.expect("It knows which fluids are under a planet", "worldgen", "{\"planet\": \"moon\"}", "^Moon \\(T1, dimension 28\\)[^]*Helium-3: 83% of the fields, 0 to 425 L");
        scene.expect("Every planet has its dimension", "worldgen", "{}", "^Overworld \\(T0, dimension 0\\): \\d\\d kinds of veins, \\d+ small ores, \\d+ fluids\\n(?:.*, dimension [-\\d, ]+\\): .*\\n)*Deep Dark");
        scene.expect("It knows what a biome is like", "biome_info", "{\"search\": \"mesa\"}", "Mesa");
        scene.expect("It says what a fuel gives, also for the fluid itself", "get_recipes", "{\"item\": \"fluid:gas_natural_gas\", \"direction\": \"use\", \"map\": \"gasturbinefuel\"}", "burns for 20 EU per L of Natural Gas");
        scene.expect("It says what fusion needs to start", "get_recipes", "{\"item\": \"fluid:plasma.helium\", \"map\": \"fusion\"}", "needs \\d{8,} EU stored to start");
    }

    private static void machines(Scene scene) {
        ItemList[] row = {ItemList.Machine_LV_Macerator, ItemList.Machine_LV_Compressor, ItemList.Machine_LV_E_Furnace, ItemList.Machine_LV_AlloySmelter, ItemList.Machine_LV_Wiremill, ItemList.Machine_LV_Bender, ItemList.Machine_LV_Lathe, ItemList.Machine_LV_Assembler, ItemList.Machine_LV_Extruder};
        for (int i = 0; i < row.length; i++) {
            var machine = scene.machine(row[i]).at(-4 + i, 4);
            // These two have work for a while.
            if (row[i] == ItemList.Machine_LV_Macerator) machine.input(item(Items.bone, 64));
            if (row[i] == ItemList.Machine_LV_E_Furnace) machine.input(item(Blocks.cactus, 64));
        }
        // 4x tin cable, since four batteries give 4 A. A thinner one burns.
        scene.cable(TIN_CABLE).from(-4, 5).to(4, 5);
        var buffer = scene.machine(ItemList.Battery_Buffer_2by2_LV).at(5, 5).facing(WEST);
        // Nearly empty, so that the turbines have something to do for the first minutes.
        for (int i = 0; i < 4; i++) buffer.input(charged(ItemList.Battery_RE_LV_Lithium, 10_000));
        scene.machine(SMALL_COAL_BOILER).at(9, 4);
        scene.machine(ItemList.Generator_Steam_Turbine_LV).at(11, 4);

        scene.machine(ItemList.Machine_Bricked_BlastFurnace).at(22, 1, -2).multiblock();
        // Its hatches are missing.
        scene.machine(ItemList.Machine_Multi_BlastFurnace).at(22, 7).multiblock();
        scene.expect("It watches a machine work", "watch", "{\"position\": [-4, 69, 4], \"dimension\": 0, \"seconds\": 3}", "## Basic Macerator at -4, 69, 4\\n[^]*mProgresstime: goes up 20 a second");
        scene.expect("It tries out a machine that's built", "plan_rate", "{\"item\": \"Crushed Iron Ore\", \"choose\": {\"Crushed Iron Ore\": \"macerator\"}, \"setups\": {\"Crushed Iron Ore\": [{\"position\": [-4, 69, 4]}]}}", "1 x Basic Macerator at -4, 69, 4, busy 100% [^]*\\nPower: ");
        scene.expect("It counts hatches, coils and a mix of machines", "plan_rate",
            "{\"item\": \"Steel Ingot\", \"per_hour\": 4000, \"choose\": {\"Steel Ingot\": \"blastfurnace\"}, \"setups\": {\"Steel Ingot\": [{\"machine\": \"Electric Blast Furnace\", \"hatches\": [{\"item\": \"HV Energy Hatch\", \"count\": 2}], \"blocks\": [\"HSS-G Coil Block\"], \"count\": 1}, {\"machine\": \"Electric Blast Furnace\", \"hatches\": [{\"item\": \"MV Energy Hatch\"}]}]}}",
            "^Steel Ingot \\([^)]*\\): 4000/h\\n  1 x Electric Blast Furnace, busy [^]*HSS-G Coil Block[^]*Power: ");
        scene.expect("It says what a machine is missing", "plan_rate", "{\"item\": \"Steel Ingot\", \"setups\": {\"Steel Ingot\": [{\"machine\": \"Electric Blast Furnace\"}]}}", "Electric Blast Furnace doesn't form: Missing Energy Hatch");
        scene.expect("It reads a machine's own fields", "live_values", "{\"position\": [22, 69, 7], \"dimension\": 0, \"find\": \"structureErrors\"}", "machine/structureErrors");
        scene.expect("It reads the settings a mod runs with", "live_values", "{\"of\": \"class\", \"class\": \"gregtech.common.config.Gregtech\", \"find\": \"machineExplosions\"}", "machines/machineExplosions: (true|false)");
        scene.expect("The server's own classes stay closed", "live_values", "{\"of\": \"class\", \"class\": \"net.minecraft.server.MinecraftServer\"}", "^Nothing in .* can be read$");
        scene.expect("It reads the server's log without the noise from its start", "logs", "{\"of\": \"server\"}", "^(Server, logs/fml-server|Client, logs/fml-client)-latest\\.log[^]*from while it was starting aren't shown");
    }

    /**
     * Water comes in at the back of a solar boiler, and steam goes out at the front. The turbines and the ore line have
     * their own boilers: on one long pipe, the far end gets nothing. What's short of steam switches itself off.
     */
    private static void steam(Scene scene) {
        scene.well().at(-14, -2, 14);
        scene.cable(WATER_PIPE).at(-14, -1, 14);
        scene.cable(WATER_PIPE).from(-14, 12).to(-14, 16);
        scene.cable(WATER_PIPE).from(-13, 12).to(5, 12);
        scene.cable(WATER_PIPE).from(-13, 16).to(-6, 16);

        // 15 make 5400 L a second for the ore line in the south, which takes up to 4800.
        for (int x = -12; x <= -5; x++) boiler(scene, x, 13);
        for (int x = -12; x <= -6; x++) boiler(scene, x, 15);
        scene.cable(STEAM_PIPE).from(-12, 14).to(-5, 14);
        scene.cable(STEAM_PIPE).from(-5, 15).to(-5, 17);
        scene.cable(STEAM_PIPE).from(-10, 18).to(9, 18);
        for (int x : new int[] {-10, -6, 4}) scene.cable(STEAM_PIPE).at(x, 19);

        // 9 make 3240 L a second for two turbines, which take 2990. Through the wall, and on to the battery buffer.
        for (int x = -3; x <= 5; x++) boiler(scene, x, 13);
        scene.cable(STEAM_PIPE).from(-3, 14).to(6, 14);
        scene.cable(STEAM_PIPE).from(6, 9).to(6, 13);
        for (int x : new int[] {5, 7}) {
            scene.cable(STEAM_PIPE).at(x, 9);
            scene.machine(ItemList.Generator_Steam_Turbine_LV).at(x, 8).facing(NORTH);
        }
        scene.cable(TIN_CABLE).from(5, 7).to(7, 7);
        scene.cable(TIN_CABLE).at(5, 6);
        scene.expect("It follows the steam from the boilers to the turbines", "machines", "{\"text\": \"turbine\"}", "9 Advanced Solar Boiler #\\d+ -> 17 Large Potin Fluid Pipe -> 2 Basic Steam Turbine");
    }

    /** A steel one. */
    private static void boiler(Scene scene, int x, int z) {
        scene.machine(HIGH_PRESSURE_SOLAR_BOILER).at(x, z).facing(z == 13 ? SOUTH : NORTH).hot();
    }

    /** Copper ore, crushed, washed, ground to pure dust, and to dust. Each machine starts with something to do. */
    private static void ore(Scene scene) {
        scene.supply("minecraft:chest").at(-12, 1, 21).facing(SOUTH).holds(gt(OrePrefixes.ore, Materials.Copper, 64), 27);
        scene.hopper().at(-12, 21).facing(EAST);
        grinder(scene, -10, gt(OrePrefixes.ore, Materials.Copper, 64));
        // Its water comes from right under it.
        scene.well().at(-6, -1, 21);
        scene.machine(Controller_SteamWasherMulti).at(-6, 1, 22).facing(SOUTH).multiblock()
            .hatch(Hatch_Input_Bus_Steam, -1, -1, -1, WEST, gt(OrePrefixes.crushed, Materials.Copper, 64))
            .hatch(ItemList.Hatch_Input_LV, 0, -1, -1, DOWN)
            .hatch(Hatch_Input_Steam, 0, -1, -2, NORTH)
            .hatch(Hatch_Output_Bus_Steam, 7, -1, -1, EAST);
        // A roof over its pool, which would freeze under the open sky here.
        for (int x = -2; x <= 0; x++) for (int z = 20; z <= 22; z++) if (x != -1 || z != 21) scene.block("minecraft:glass").at(x, 3, z);
        grinder(scene, 4, gt(OrePrefixes.crushedPurified, Materials.Copper, 64));
        scene.machine(Controller_SteamCentrifugeMulti).at(9, 1, 23).facing(SOUTH).multiblock()
            .hatch(Hatch_Input_Bus_Steam, -2, -1, -2, WEST, gt(OrePrefixes.dustPure, Materials.Copper, 64))
            .hatch(Hatch_Input_Steam, 0, -1, -4, NORTH)
            .hatch(Hatch_Output_Bus_Steam, 2, -1, -2, EAST);
        scene.supply("minecraft:chest").at(12, 21).facing(SOUTH);
        // What the next machine can't use goes past it, to a chest.
        for (int x : new int[] {-8, 2, 6}) {
            scene.cable(ITEM_PIPE).from(x, 21).to(x, 22);
            scene.supply("minecraft:chest").at(x, 23).facing(SOUTH);
        }
        scene.expect("It follows the ore through the line, in order", "machines", "{\"text\": \"steam purifier\"}",
            "\\nChest .*-> Hopper .*\\nHopper .*-> Steam Grinder .*\\nSteam Grinder .*-> Steam Purifier .*\\nSteam Purifier .*-> Steam Grinder .*\\nSteam Grinder .*-> Steam Separator .*\\nSteam Separator .*-> Chest ");
        scene.expect("It leaves the ore in the chest that feeds the line", "list_containers", "{}", "^(?![^]*Copper Ore [^\\n]* take up)[^]*It FEEDS Hopper");
        scene.expect("The whole ore line runs", "machines", "{\"text\": \"steam purifier\"}", "4 working on a recipe, 0 with a problem");
    }

    private static void grinder(Scene scene, int x, ItemStack ore) {
        scene.machine(Controller_SteamMaceratorMulti).at(x, 1, 22).facing(SOUTH).multiblock()
            .hatch(Hatch_Input_Bus_Steam, -1, -1, -1, WEST, ore)
            .hatch(Hatch_Input_Steam, 0, -1, -2, NORTH)
            .hatch(Hatch_Output_Bus_Steam, 1, -1, -1, EAST);
    }
}
