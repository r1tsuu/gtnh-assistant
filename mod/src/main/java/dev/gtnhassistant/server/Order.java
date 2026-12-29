package dev.gtnhassistant.server;

import com.google.gson.JsonObject;
import cpw.mods.fml.common.Loader;
import dev.gtnhassistant.Api;
import java.util.Comparator;
import java.util.List;
import net.minecraft.item.Item;
import net.minecraft.item.ItemStack;

/** The order items go in when a chest is sorted. */
interface Order {
    /** Says which order it is: {@code bogosorter} or {@code id}. */
    String name();

    void sort(List<ItemStack> kinds) throws Api.Refused;

    /** Whether a stack stays as it is, however big. */
    boolean keepsWhole(ItemStack stack);

    /** The one a middle click gives, when the pack has the mod for that. Otherwise by ID, which keeps a mod's items together. */
    static Order of(JsonObject rules) throws Api.Refused {
        return Loader.isModLoaded("bogosorter") ? new Bogo(rules) : new ById();
    }

    final class ById implements Order {
        @Override
        public String name() {
            return "id";
        }

        @Override
        public void sort(List<ItemStack> kinds) {
            kinds.sort(Comparator.<ItemStack>comparingInt(kind -> Item.getIdFromItem(kind.getItem()))
                    .thenComparingInt(ItemStack::getItemDamage));
        }

        @Override
        public boolean keepsWhole(ItemStack stack) {
            return false;
        }
    }
}
