package dev.gtnhassistant.server;

import com.cleanroommc.bogosorter.BogoSortAPI;
import com.cleanroommc.bogosorter.api.SortRule;
import com.cleanroommc.bogosorter.common.config.BogoSorterConfig;
import com.cleanroommc.bogosorter.common.sort.ClientItemSortRule;
import com.cleanroommc.bogosorter.common.sort.ClientSortData;
import com.cleanroommc.bogosorter.common.sort.ItemCompareHelper;
import com.cleanroommc.bogosorter.common.sort.ItemSortContainer;
import com.cleanroommc.bogosorter.common.sort.NbtSortRule;
import com.cleanroommc.bogosorter.common.sort.SortHandler;
import com.google.gson.JsonArray;
import com.google.gson.JsonElement;
import com.google.gson.JsonObject;
import dev.gtnhassistant.Api;
import dev.gtnhassistant.Looks;
import java.util.ArrayList;
import java.util.Comparator;
import java.util.List;
import net.minecraft.item.ItemStack;

/**
 * The order InventoryBogoSorter gives when a player middle-clicks, from its own rules. It mirrors its SortHandler, which
 * writes straight to the slots and drops what doesn't fit. Only loaded when the pack has the mod.
 */
final class Bogo implements Order {
    private static final String[] ITEM_RULES = {"mod", "material", "ore_prefix", "id", "meta", "nbt_has", "nbt_rules"};
    private static final String[] NBT_RULES = {
        "enchantment", "enchantment_book", "potion", "gt_circ_config", "gt_item_damage"
    };

    private record Rule<T>(T rule, boolean inverted) {}

    private final List<Rule<SortRule<ItemStack>>> items = new ArrayList<>();
    private final List<Rule<NbtSortRule>> nbt = new ArrayList<>();
    private final JsonObject looks;

    /**
     * @param rules the player's: {@code {"items": [{"name", "inverted"}], "nbt": [...], "looks": {item: {"color", "name"}}}},
     *     where the looks are only there when a rule goes by them. Null for the mod's defaults.
     */
    Bogo(JsonObject rules) throws Api.Refused {
        looks = rules != null && rules.has("looks") ? rules.getAsJsonObject("looks") : new JsonObject();
        for (JsonElement each : rules != null ? rules.getAsJsonArray("items") : named(ITEM_RULES)) {
            SortRule<ItemStack> rule = BogoSortAPI.INSTANCE.getItemSortRule(name(each));
            // The mod skips the ones it doesn't know too.
            if (!rule.isEmpty()) items.add(new Rule<>(rule, inverted(each)));
        }
        for (JsonElement each : rules != null ? rules.getAsJsonArray("nbt") : named(NBT_RULES)) {
            NbtSortRule rule = BogoSortAPI.INSTANCE.getNbtSortRule(name(each));
            if (!rule.isEmpty()) nbt.add(new Rule<>(rule, inverted(each)));
        }
    }

    private static JsonArray named(String[] names) {
        var out = new JsonArray();
        for (String name : names) {
            var rule = new JsonObject();
            rule.addProperty("name", name);
            out.add(rule);
        }
        return out;
    }

    private static String name(JsonElement rule) {
        return rule.getAsJsonObject().get("name").getAsString();
    }

    private static boolean inverted(JsonElement rule) {
        return rule.getAsJsonObject().has("inverted")
                && rule.getAsJsonObject().get("inverted").getAsBoolean();
    }

    @Override
    public String name() {
        return "bogosorter";
    }

    @Override
    public boolean keepsWhole(ItemStack stack) {
        return BogoSorterConfig.preventSplit && stack.getMaxStackSize() == 1;
    }

    @Override
    public void sort(List<ItemStack> kinds) throws Api.Refused {
        boolean byLooks = items.stream().anyMatch(each -> each.rule instanceof ClientItemSortRule);
        var sorted = new ArrayList<ItemSortContainer>();
        for (ItemStack kind : kinds) {
            ClientSortData look = null;
            if (byLooks) {
                var known = looks.getAsJsonObject(Looks.write(kind));
                if (known == null)
                    throw new Api.Refused(
                            409,
                            "The player's sorting goes by color or name, and the client hasn't said how "
                                    + kind.getDisplayName() + " looks. Nothing was changed.");
                look = new ClientSortData(
                        known.get("color").getAsInt(), known.get("name").getAsString());
            }
            sorted.add(new ItemSortContainer(kind, look));
        }
        // The rules are the mod's own objects, and it sets these before each of its sorts as well.
        for (var each : items) each.rule.setInverted(each.inverted);
        for (var each : nbt) each.rule.setInverted(each.inverted);
        SortHandler.currentNbtSortRules.set(nbt.stream().map(Rule::rule).toList());
        try {
            sorted.sort(comparator());
        } finally {
            SortHandler.currentNbtSortRules.set(List.of());
        }
        kinds.clear();
        for (ItemSortContainer each : sorted) kinds.add(each.getItemStack());
    }

    private Comparator<ItemSortContainer> comparator() {
        return (a, b) -> {
            for (var each : items) {
                int result = each.rule instanceof ClientItemSortRule byLook
                        ? byLook.compareServer(a, b)
                        : each.rule.compare(a.getItemStack(), b.getItemStack());
                if (result != 0) return result;
            }
            int result = ItemCompareHelper.compareRegistryOrder(a.getItemStack(), b.getItemStack());
            return result != 0 ? result : ItemCompareHelper.compareMeta(a.getItemStack(), b.getItemStack());
        };
    }
}
