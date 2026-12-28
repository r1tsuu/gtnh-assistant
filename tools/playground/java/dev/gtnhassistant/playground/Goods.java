package dev.gtnhassistant.playground;

import dev.gtnhassistant.Stacks;
import gregtech.api.enums.ItemList;
import gregtech.api.enums.Materials;
import gregtech.api.enums.MetaTileEntityIDs;
import gregtech.api.enums.OrePrefixes;
import gregtech.api.util.GTModHandler;
import gregtech.api.util.GTOreDictUnificator;
import java.util.ArrayList;
import java.util.List;
import net.minecraft.block.Block;
import net.minecraft.enchantment.Enchantment;
import net.minecraft.enchantment.EnchantmentData;
import net.minecraft.init.Blocks;
import net.minecraft.init.Items;
import net.minecraft.item.Item;
import net.minecraft.item.ItemStack;
import net.minecraftforge.oredict.OreDictionary;
import tconstruct.library.crafting.ToolBuilder;

/** Items for a scene. */
public final class Goods {
    private Goods() {}

    /** By {@code modid:name} or {@code modid:name@damage}, as the assistant writes them. */
    public static ItemStack item(String key, int count) {
        ItemStack stack = Stacks.stack(key.contains("@") ? key : key + "@0");
        if (stack == null) throw new IllegalStateException("The pack has no " + key);
        stack.stackSize = count;
        return stack;
    }

    public static ItemStack item(Item item, int count) {
        return new ItemStack(item, count);
    }

    public static ItemStack item(Block block, int count) {
        return new ItemStack(block, count);
    }

    public static ItemStack item(ItemList item, int count) {
        return item.get(count);
    }

    /** An iron pickaxe with a wooden handle that has been used for a while: level 4, mining level 3, two free slots, and worn. */
    public static ItemStack usedPickaxe() {
        ItemStack tool = ToolBuilder.instance.buildTool(item("TConstruct:pickaxeHead@2", 1), item("TConstruct:toolRod@0", 1), item("TConstruct:binding@0", 1), null, "");
        var tags = tool.getTagCompound().getCompoundTag("InfiTool");
        tags.setInteger("ToolLevel", 4);
        tags.setLong("ToolEXP", 300);
        tags.setInteger("Modifiers", 2);
        tags.setInteger("HarvestLevel", tags.getInteger("HarvestLevel") + 1);
        tags.setBoolean("HarvestLevelModified", true);
        tags.setInteger("Damage", 40);
        return tool;
    }

    /** Of a machine, from GregTech's own list of numbers. */
    static String key(MetaTileEntityIDs machine) {
        return "gregtech:gt.blockmachines@" + machine.ID;
    }

    /** Of the first item with this name in the ore dictionary. */
    static String key(String oreName) {
        // Not with stream(): Forge's list is an ArrayList around another one, and its own is empty.
        List<ItemStack> all = OreDictionary.getOres(oreName, false);
        if (all.isEmpty()) throw new IllegalStateException("The pack has no " + oreName);
        return Stacks.key(all.get(0));
    }

    /** Such as an ingot of tin. */
    public static ItemStack gt(OrePrefixes shape, Materials material, int count) {
        ItemStack stack = GTOreDictUnificator.get(shape, material, count);
        if (stack == null) throw new IllegalStateException("No " + shape + " of " + material);
        return stack;
    }

    public static ItemStack charged(ItemList battery, int charge) {
        ItemStack stack = battery.get(1);
        GTModHandler.chargeElectricItem(stack, charge, Integer.MAX_VALUE, true, false);
        return stack;
    }

    /** Things that are easy to get wrong: worn, enchanted, named, filled, and copper from two mods. */
    public static List<ItemStack> oddments() {
        var out = new ArrayList<ItemStack>();
        for (String key : List.of("minecraft:stone", "minecraft:wool@4", "minecraft:wool@14", "minecraft:dye@4", "minecraft:potion@8193", "minecraft:potion@16389", "minecraft:water_bucket", "minecraft:lava_bucket", "minecraft:bucket",
            "minecraft:coal@1", "minecraft:ender_pearl", "minecraft:apple", "minecraft:book", "minecraft:wooden_pickaxe@20")) out.add(item(key, 1));
        for (Materials metal : List.of(Materials.Copper, Materials.Tin, Materials.Bronze, Materials.Steel)) for (OrePrefixes shape : List.of(OrePrefixes.dust, OrePrefixes.plate, OrePrefixes.ingot)) out.add(gt(shape, metal, 1));
        List<ItemStack> coppers = OreDictionary.getOres("ingotCopper");
        for (ItemStack copper : coppers) if (out.size() < 28 && copper.getItemDamage() != OreDictionary.WILDCARD_VALUE) out.add(copper.copy());
        out.add(ItemList.Cell_Empty.get(1));
        out.add(gt(OrePrefixes.cell, Materials.Water, 1));
        out.add(ItemList.Circuit_Integrated.getWithDamage(1, 3));
        out.add(ItemList.Circuit_Integrated.getWithDamage(1, 12));
        for (int level = 1; level <= 2; level++) {
            var pickaxe = new ItemStack(Items.iron_pickaxe, 1, level * 30);
            pickaxe.addEnchantment(Enchantment.efficiency, level);
            out.add(pickaxe);
            out.add(Items.enchanted_book.getEnchantedItemStack(new EnchantmentData(Enchantment.sharpness, level)));
        }
        out.add(new ItemStack(Blocks.cobblestone).setStackDisplayName("Pet rock"));
        return out;
    }
}
