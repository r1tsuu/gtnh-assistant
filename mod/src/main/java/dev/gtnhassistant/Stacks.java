package dev.gtnhassistant;

import java.util.regex.Pattern;
import net.minecraft.item.Item;
import net.minecraft.item.ItemStack;
import net.minecraftforge.oredict.OreDictionary;

/**
 * Items as text: {@code modid:name@damage}, with {@code @*} for any damage, and {@code fluid:name} for a fluid. NBT
 * isn't part of a key.
 */
public final class Stacks {
    /** The game's own color codes, and the ones a client gets for a machine's messages. */
    private static final Pattern FORMATTING = Pattern.compile("§.|&#[0-9A-Fa-f]{6}");

    private Stacks() {}

    public static boolean isReal(ItemStack stack) {
        return stack != null && stack.getItem() != null;
    }

    public static String key(ItemStack stack) {
        // The field, not getItemDamage(): tools and some mods answer from NBT.
        int damage = stack.getItemDamage();
        return Item.itemRegistry.getNameForObject(stack.getItem())
                + (damage == OreDictionary.WILDCARD_VALUE ? "@*" : "@" + damage);
    }

    /** The item a key names, with a count of one, or null. */
    public static ItemStack stack(String key) {
        int at = key.lastIndexOf('@');
        if (at < 0) return null;
        var item = (Item) Item.itemRegistry.getObject(key.substring(0, at));
        if (item == null) return null;
        String damage = key.substring(at + 1);
        return new ItemStack(item, 1, damage.equals("*") ? OreDictionary.WILDCARD_VALUE : Integer.parseInt(damage));
    }

    public static String plain(String text) {
        return text == null ? "" : FORMATTING.matcher(text).replaceAll("");
    }

    /** What the game calls it, or its key when the item's own code fails. */
    public static String name(ItemStack stack) {
        try {
            var shown = stack;
            if (stack.getItemDamage() == OreDictionary.WILDCARD_VALUE) {
                shown = stack.copy();
                shown.setItemDamage(0);
            }
            String name = plain(shown.getDisplayName()).strip();
            return name.isEmpty() ? key(stack) : name;
        } catch (Throwable broken) {
            return key(stack);
        }
    }
}
