package dev.gtnhassistant.server;

import com.google.gson.JsonArray;
import com.google.gson.JsonElement;
import com.google.gson.JsonObject;
import cpw.mods.fml.common.eventhandler.Event;
import dev.gtnhassistant.Api;
import dev.gtnhassistant.Stacks;
import iguanaman.iguanatweakstconstruct.leveling.LevelingLogic;
import iguanaman.iguanatweakstconstruct.reference.Config;
import java.io.IOException;
import java.nio.file.Files;
import java.nio.file.Path;
import java.util.ArrayList;
import java.util.Arrays;
import java.util.HashSet;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.TreeMap;
import java.util.stream.Collectors;
import mantle.utils.ItemMetaWrapper;
import net.minecraft.init.Items;
import net.minecraft.inventory.IInventory;
import net.minecraft.item.Item;
import net.minecraft.item.ItemStack;
import net.minecraft.nbt.CompressedStreamTools;
import net.minecraft.nbt.NBTTagCompound;
import net.minecraft.world.WorldServer;
import net.minecraftforge.common.DimensionManager;
import net.minecraftforge.common.MinecraftForge;
import net.minecraftforge.fluids.FluidStack;
import net.minecraftforge.oredict.OreDictionary;
import tconstruct.library.TConstructRegistry;
import tconstruct.library.crafting.CastingRecipe;
import tconstruct.library.crafting.ModifyBuilder;
import tconstruct.library.crafting.PatternBuilder;
import tconstruct.library.crafting.Smeltery;
import tconstruct.library.crafting.ToolBuilder;
import tconstruct.library.crafting.ToolRecipe;
import tconstruct.library.event.SmelteryCastEvent;
import tconstruct.library.modifier.ItemModifier;
import tconstruct.library.tools.AOEHarvestTool;
import tconstruct.library.tools.AbilityHelper;
import tconstruct.library.tools.ToolCore;
import tconstruct.library.tools.ToolMaterial;
import tconstruct.library.util.HarvestLevels;
import tconstruct.library.util.IPattern;
import tconstruct.library.util.IToolPart;
import tconstruct.modifiers.tools.ItemModTypeFilter;
import tconstruct.modifiers.tools.ModCreativeToolModifier;

/**
 * Tinkers' Construct tools: what they're made of, and what the game's own code makes of other parts and modifiers.
 * Everything works on copies, so nothing in the world changes. Runs on the server thread.
 */
final class Tinkers {
    static final String TAGS = "InfiTool";
    static final String[] ROLES = {"head", "handle", "accessory", "extra"};
    private static final int MOST_TRIES = 300;
    /** More than any modifier takes for one slot. The game says how many it used. */
    private static final int PLENTY = 100_000;

    private Tinkers() {}

    // What there is

    static List<ToolCore> tools() {
        var out = new ArrayList<ToolCore>();
        for (ToolRecipe recipe : ToolBuilder.instance.combos)
            if (!out.contains(recipe.getType()) && key(recipe.getType()) != null) out.add(recipe.getType());
        return out;
    }

    /** TGregworks adds a recipe of its own for each tool, which takes both its parts and Tinkers'. */
    private static boolean fits(ToolCore tool, int role, Item part) {
        for (ToolRecipe recipe : ToolBuilder.instance.combos) {
            if (recipe.getType() == tool
                    && switch (role) {
                        case 0 -> recipe.validHead(part);
                        case 1 -> recipe.validHandle(part);
                        case 2 -> recipe.validAccessory(part);
                        default -> recipe.validExtra(part);
                    }) return true;
        }
        return false;
    }

    private static Item usual(ToolCore tool, int role) {
        return switch (role) {
            case 0 -> tool.getHeadItem();
            case 1 -> tool.getHandleItem();
            case 2 -> tool.getAccessoryItem();
            default -> tool.getExtraItem();
        };
    }

    /** "head" when the part counts for speed, damage and mining level, "handle" when it multiplies the durability. */
    private static String counts(ToolCore tool, int role) {
        int type = switch (role) {
            case 0 -> 2;
            case 1 -> tool.durabilityTypeHandle();
            case 2 -> tool.durabilityTypeAccessory();
            default -> tool.durabilityTypeExtra();
        };
        return type == 2 ? "head" : type == 1 ? "handle" : "none";
    }

    private static List<Integer> area(ToolCore tool, NBTTagCompound tags) {
        if (!(tool instanceof AOEHarvestTool wide)) return List.of(1, 1, 1);
        int width = wide.breakRadius + (tags != null && tags.getBoolean("Width++") ? 1 : 0);
        int height = wide.breakRadius + (tags != null && tags.getBoolean("Height++") ? 1 : 0);
        return List.of(width * 2 + 1, height * 2 + 1, wide.breakDepth * 2 + 1);
    }

    private static String key(ToolCore tool) {
        return Item.itemRegistry.getNameForObject(tool);
    }

    /** "Binding" or "Large Plate", without the material. */
    private static String partName(Item part) {
        for (int id : TConstructRegistry.toolMaterials.keySet()) {
            ItemStack made = part(part, id);
            if (made == null) continue;
            String whole = Stacks.name(made), material = name(id) + " ";
            if (whole.startsWith(material)) return whole.substring(material.length());
        }
        // Bowstrings and fletchings go by other materials.
        return Stacks.name(new ItemStack(part));
    }

    static Object kinds() {
        var out = new ArrayList<Object>();
        for (ToolCore tool : tools()) {
            var row = new LinkedHashMap<String, Object>();
            row.put("key", key(tool));
            row.put("name", Stacks.plain(tool.getLocalizedToolName()));
            row.put("traits", tool.getTraits());
            var roles = new ArrayList<Object>();
            for (int role = 0; role < ROLES.length; role++) {
                Item part = usual(tool, role);
                if (part != null)
                    roles.add(Map.of("role", ROLES[role], "part", partName(part), "counts", counts(tool, role)));
            }
            row.put("roles", roles);
            row.put("area", area(tool, null));
            out.add(row);
        }
        return Map.of("kinds", out);
    }

    // Parts

    /** The part of a material, or null. TGregworks' parts keep their material's name in NBT. */
    static ItemStack part(Item item, int id) {
        ToolMaterial material = TConstructRegistry.toolMaterials.get(id);
        if (!(item instanceof IToolPart kind) || material == null) return null;
        var stack = new ItemStack(item, 1, id);
        if (kind.getMaterialID(stack) == id) return stack;
        var named = new NBTTagCompound();
        named.setString("material", material.materialName);
        stack.setTagCompound(named);
        // It answers 0 for what it doesn't know.
        return id != 0 && kind.getMaterialID(stack) == id ? stack : null;
    }

    private static ItemStack part(String key) throws Api.Refused {
        ItemStack stack = Stacks.stack(key);
        if (stack != null && (stack.getItem() == Items.stick || stack.getItem() == Items.bone)) return stack;
        ItemStack part = stack == null ? null : part(stack.getItem(), stack.getItemDamage());
        if (part == null) throw new Api.Refused(400, key + " isn't a part for Tinkers' tools");
        return part;
    }

    /** {@code {"tool"}}: every part that fits, what its material does, and how Tinkers' own blocks make it. */
    static Object parts(JsonObject request) throws Api.Refused {
        ToolCore tool = tool(ServerHalf.text(request, "tool"));
        var fitting = new LinkedHashMap<Item, List<String>>();
        for (Object each : Item.itemRegistry) {
            if (!(each instanceof Item item) || !(item instanceof IToolPart)) continue;
            for (int role = 0; role < ROLES.length; role++) {
                if (usual(tool, role) != null && fits(tool, role, item))
                    fitting.computeIfAbsent(item, none -> new ArrayList<>()).add(ROLES[role]);
            }
        }

        var ids = new ArrayList<>(TConstructRegistry.toolMaterials.keySet());
        ids.sort(null);
        var own = new HashSet<Integer>();
        for (Item item : fitting.keySet())
            for (int id : ids) {
                ItemStack part = part(item, id);
                if (part != null && part.hasTagCompound()) own.add(id);
            }
        Map<String, List<Object>> builder = builder(fitting.keySet());
        var fluids = new HashSet<String>();
        Map<String, List<Object>> casting = casting(fitting.keySet(), fluids);

        var parts = new ArrayList<Object>();
        var used = new HashSet<Integer>();
        fitting.forEach((item, roles) -> {
            for (int id : ids) {
                ItemStack part = part(item, id);
                // Tinkers' has its own part for every material, and those of TGregworks can't be made.
                if (part == null || !part.hasTagCompound() && own.contains(id)) continue;
                String key = Stacks.key(part);
                var row = new LinkedHashMap<String, Object>();
                row.put("key", key);
                row.put("name", Stacks.name(part));
                row.put("material", id);
                row.put("roles", roles);
                if (builder.containsKey(key)) row.put("builder", builder.get(key));
                if (casting.containsKey(key)) row.put("casting", casting.get(key));
                parts.add(row);
                used.add(id);
            }
        });

        var out = new LinkedHashMap<String, Object>();
        out.put("tool", key(tool));
        out.put("parts", parts);
        out.put("materials", materials(used));
        out.put("builds", buildsFrom(used));
        out.put("melts", melts(fluids));
        return out;
    }

    private static Object materials(Iterable<Integer> ids) {
        var out = new TreeMap<Integer, Object>();
        for (int id : ids) {
            ToolMaterial material = TConstructRegistry.toolMaterials.get(id);
            var row = new LinkedHashMap<String, Object>();
            row.put("name", name(id));
            row.put("durability", material.durability());
            row.put("speed", material.toolSpeed() / 100.0);
            row.put("attack", material.attack());
            row.put("level", material.harvestLevel());
            row.put("handle", material.handleDurability());
            row.put("reinforced", material.reinforced());
            row.put("stonebound", material.shoddy());
            String ability = Stacks.plain(material.ability()).strip();
            if (!ability.isEmpty()) row.put("ability", ability);
            out.put(id, row);
        }
        return out;
    }

    private static String name(int id) {
        ToolMaterial material = TConstructRegistry.toolMaterials.get(id);
        if (material == null) return "Unknown " + id;
        String name = Stacks.plain(material.prefixName()).strip();
        return name.isEmpty() ? material.materialName : name;
    }

    /** By part: the pattern, and how many half units of material it takes. Iguana Tweaks forbids some. */
    private static Map<String, List<Object>> builder(Iterable<Item> wanted) {
        var items = new HashSet<Item>();
        wanted.forEach(items::add);
        var out = new LinkedHashMap<String, List<Object>>();
        var sample = new LinkedHashMap<Integer, ItemStack>();
        for (PatternBuilder.ItemKey each : PatternBuilder.instance.materials) {
            PatternBuilder.MaterialSet set = PatternBuilder.instance.materialSets.get(each.key);
            if (set != null && each.item != null)
                sample.putIfAbsent(
                        set.materialID,
                        new ItemStack(each.item, 64, each.damage == OreDictionary.WILDCARD_VALUE ? 0 : each.damage));
        }
        for (Object each : TConstructRegistry.patternPartMapping.entrySet()) {
            var entry = (Map.Entry<?, ?>) each;
            var from = (List<?>) entry.getKey();
            var part = (ItemStack) entry.getValue();
            if (!Stacks.isReal(part) || !items.contains(part.getItem()) || !(from.get(0) instanceof IPattern kind))
                continue;
            ItemStack material = sample.get((Integer) from.get(2));
            var pattern = new ItemStack((Item) from.get(0), 1, (Integer) from.get(1));
            if (material == null) continue;
            try {
                if (PatternBuilder.instance.getToolPart(material.copy(), pattern, null) == null) continue;
            } catch (RuntimeException broken) {
                continue;
            }
            out.computeIfAbsent(Stacks.key(part), none -> new ArrayList<>())
                    .add(Map.of("pattern", Stacks.key(pattern), "cost", kind.getPatternCost(pattern)));
        }
        return out;
    }

    /** By material: what the Part Builder takes for it, and how many half units each is worth. */
    private static Object buildsFrom(HashSet<Integer> ids) {
        var out = new TreeMap<Integer, List<Object>>();
        for (PatternBuilder.ItemKey each : PatternBuilder.instance.materials) {
            PatternBuilder.MaterialSet set = PatternBuilder.instance.materialSets.get(each.key);
            // Old parts can go back in. Nobody plans a tool around that.
            if (set == null || each.item == null || !ids.contains(set.materialID) || each.item instanceof IToolPart)
                continue;
            out.computeIfAbsent(set.materialID, none -> new ArrayList<>())
                    .add(Map.of("item", Stacks.key(new ItemStack(each.item, 1, each.damage)), "value", each.value));
        }
        return out;
    }

    private static Map<String, List<Object>> casting(Iterable<Item> wanted, HashSet<String> fluids) {
        var items = new HashSet<Item>();
        wanted.forEach(items::add);
        var out = new LinkedHashMap<String, List<Object>>();
        for (CastingRecipe recipe : TConstructRegistry.getTableCasting().getCastingRecipes()) {
            if (!Stacks.isReal(recipe.output)
                    || !items.contains(recipe.output.getItem())
                    || recipe.castingMetal == null) continue;
            var event = new SmelteryCastEvent.CastingTable(recipe, recipe.castingMetal);
            MinecraftForge.EVENT_BUS.post(event);
            if (event.getResult() == Event.Result.DENY) continue;
            String fluid = recipe.castingMetal.getFluid().getName();
            fluids.add(fluid);
            var row = new LinkedHashMap<String, Object>();
            row.put("fluid", fluid);
            row.put("amount", recipe.castingMetal.amount);
            if (Stacks.isReal(recipe.cast)) row.put("cast", Stacks.key(recipe.cast));
            if (recipe.consumeCast) row.put("consumed", true);
            out.computeIfAbsent(Stacks.key(recipe.output), none -> new ArrayList<>())
                    .add(row);
        }
        return out;
    }

    private static Object melts(HashSet<String> fluids) {
        var out = new TreeMap<String, List<Object>>();
        for (Map.Entry<ItemMetaWrapper, FluidStack> each :
                Smeltery.getSmeltingList().entrySet()) {
            FluidStack made = each.getValue();
            Item item = each.getKey().item;
            if (item == null
                    || made == null
                    || made.getFluid() == null
                    || !fluids.contains(made.getFluid().getName())
                    || item instanceof IToolPart) continue;
            out.computeIfAbsent(made.getFluid().getName(), none -> new ArrayList<>())
                    .add(Map.of("item", Stacks.key(new ItemStack(item, 1, each.getKey().meta)), "amount", made.amount));
        }
        return out;
    }

    // The player's tools

    private static ToolCore tool(String key) throws Api.Refused {
        for (ToolCore tool : tools()) if (key(tool).equals(key)) return tool;
        throw new Api.Refused(400, key + " isn't a tool the Tool Forge makes");
    }

    private static boolean isTool(ItemStack stack) {
        return Stacks.isReal(stack)
                && stack.getItem() instanceof ToolCore
                && stack.hasTagCompound()
                && stack.getTagCompound().hasKey(TAGS);
    }

    /** The tools a player carries, by slot. From the save when they're offline. */
    private static Map<Integer, ItemStack> carried(JsonObject request) throws Api.Refused {
        var out = new TreeMap<Integer, ItemStack>();
        String name = ServerHalf.text(request, "player"), uuid = ServerHalf.text(request, "uuid");
        try {
            var inventory = World.online(name).inventory;
            for (int slot = 0; slot < inventory.getSizeInventory(); slot++)
                if (isTool(inventory.getStackInSlot(slot))) out.put(slot, inventory.getStackInSlot(slot));
            return out;
        } catch (Api.Refused offline) {
            if (uuid == null || !uuid.matches("[0-9a-fA-F-]{36}")) throw offline;
            Path file = DimensionManager.getCurrentSaveRootDirectory()
                    .toPath()
                    .resolve("playerdata")
                    .resolve(uuid + ".dat");
            if (!Files.exists(file)) throw offline;
            try (var in = Files.newInputStream(file)) {
                var held = CompressedStreamTools.readCompressed(in).getTagList("Inventory", 10);
                for (int i = 0; i < held.tagCount(); i++) {
                    ItemStack stack = ItemStack.loadItemStackFromNBT(held.getCompoundTagAt(i));
                    if (isTool(stack)) out.put(held.getCompoundTagAt(i).getByte("Slot") & 255, stack);
                }
            } catch (IOException broken) {
                throw new Api.Refused(409, "Reading " + file.getFileName() + " failed: " + broken.getMessage());
            }
            return out;
        }
    }

    private static IInventory chest(int dimension, int x, int y, int z) {
        WorldServer world = DimensionManager.getWorld(dimension);
        if (world == null || !world.getChunkProvider().chunkExists(x >> 4, z >> 4)) return null;
        return world.getTileEntity(x, y, z) instanceof IInventory inventory ? inventory : null;
    }

    private static ItemStack in(IInventory inventory, int slot) {
        try {
            return slot < inventory.getSizeInventory() ? inventory.getStackInSlot(slot) : null;
        } catch (IndexOutOfBoundsException end) {
            // An Infinity Chest says it has one more slot than it does.
            return null;
        }
    }

    /** {@code {"player", "uuid", "places": [[dimension, x, y, z]]}}. A tool goes by its ref after this. */
    static Object held(JsonObject request) throws Api.Refused {
        var out = new ArrayList<Object>();
        var unread = new ArrayList<JsonElement>();
        String missing = null;
        try {
            carried(request).forEach((slot, stack) -> out.add(described("slot:" + slot, stack)));
        } catch (Api.Refused offline) {
            missing = offline.getMessage();
        }
        if (request.has("places"))
            for (JsonElement each : request.getAsJsonArray("places")) {
                var at = each.getAsJsonArray();
                int dimension = at.get(0).getAsInt(),
                        x = at.get(1).getAsInt(),
                        y = at.get(2).getAsInt(),
                        z = at.get(3).getAsInt();
                IInventory inventory = chest(dimension, x, y, z);
                if (inventory == null) {
                    unread.add(each);
                    continue;
                }
                for (int slot = 0; slot < inventory.getSizeInventory(); slot++) {
                    ItemStack stack = in(inventory, slot);
                    if (isTool(stack))
                        out.add(described("chest:" + dimension + "," + x + "," + y + "," + z + "," + slot, stack));
                }
            }
        var answer = new LinkedHashMap<String, Object>();
        answer.put("tools", out);
        if (!unread.isEmpty()) answer.put("unread", unread);
        if (missing != null) answer.put("missing", missing);
        return answer;
    }

    private static Object described(String ref, ItemStack stack) {
        var out = new LinkedHashMap<String, Object>();
        out.put("ref", ref);
        try {
            out.putAll(stats(stack));
        } catch (RuntimeException broken) {
            out.put("error", broken.toString());
        }
        return out;
    }

    private static ItemStack find(String ref, Map<Integer, ItemStack> carried) throws Api.Refused {
        ItemStack stack = null;
        if (ref.startsWith("slot:")) stack = carried.get(Integer.parseInt(ref.substring(5)));
        else if (ref.startsWith("chest:")) {
            int[] at = Arrays.stream(ref.substring(6).split(","))
                    .mapToInt(Integer::parseInt)
                    .toArray();
            IInventory inventory = at.length == 5 ? chest(at[0], at[1], at[2], at[3]) : null;
            if (inventory != null) stack = in(inventory, at[4]);
        }
        if (!isTool(stack)) throw new Api.Refused(409, "There's no Tinkers' tool at " + ref + " any more");
        return stack;
    }

    // Trying things

    static Map<String, Object> stats(ItemStack stack) {
        var tool = (ToolCore) stack.getItem();
        NBTTagCompound tags = stack.getTagCompound().getCompoundTag(TAGS);
        var out = new LinkedHashMap<String, Object>();
        out.put("tool", key(tool));
        out.put("name", Stacks.name(stack));
        var materials = new LinkedHashMap<String, Object>();
        for (int role = 0; role < ROLES.length; role++) {
            if (usual(tool, role) == null) continue;
            String tag = Character.toUpperCase(ROLES[role].charAt(0)) + ROLES[role].substring(1);
            materials.put(ROLES[role], Map.of("id", tags.getInteger(tag), "name", name(tags.getInteger(tag))));
        }
        out.put("materials", materials);
        out.put("durability", tags.getInteger("TotalDurability"));
        out.put("damage", tags.getInteger("Damage"));
        if (tags.getBoolean("Broken")) out.put("broken", true);
        out.put("reinforced", tags.getInteger("Unbreaking"));
        out.put("stonebound", tags.getFloat("Shoddy"));
        out.put("speed", AbilityHelper.calcToolSpeed(tool, tags));
        out.put("attack", (int) (tags.getInteger("Attack") * tool.getDamageModifier()));
        out.put("area", area(tool, tags));
        out.put("slots", tags.getInteger("Modifiers"));

        int level = tags.getInteger("HarvestLevel");
        for (String other : new String[] {"HarvestLevel2", "HarvestLevelHandle", "HarvestLevelExtra"}) {
            // A hammer's plates don't count here: the game goes by the head.
            if (tags.hasKey(other))
                out.merge("otherLevel", tags.getInteger(other), (a, b) -> Math.max((Integer) a, (Integer) b));
        }
        boolean waits = LevelingLogic.canBoostMiningLevel(tags);
        int boosted = waits ? level + 1 : level;
        out.put("level", level);
        out.put("levelName", Stacks.plain(HarvestLevels.getHarvestLevelName(level)));
        out.put("boosted", boosted);
        out.put("boostedName", Stacks.plain(HarvestLevels.getHarvestLevelName(boosted)));
        if (waits) {
            out.put("boostXp", LevelingLogic.getBoostXp(tags));
            out.put("boostNeeds", LevelingLogic.getRequiredBoostXp(stack));
        }
        if (LevelingLogic.hasLevel(tags) && LevelingLogic.hasXp(tags)) {
            out.put("toolLevel", LevelingLogic.getLevel(tags));
            out.put("xp", LevelingLogic.getXp(tags));
            out.put("xpNeeds", LevelingLogic.getRequiredXp(stack, tags));
            next(stack, tags, out);
        }
        out.put("effects", effects(tags));
        return out;
    }

    /** The next level that brings a modifier slot, and the XP from here to there. */
    private static void next(ItemStack stack, NBTTagCompound tags, Map<String, Object> out) {
        int level = LevelingLogic.getLevel(tags);
        int next = Arrays.stream(Config.toolModifiersAtLevels)
                .filter(each -> each > level && each <= Config.maxToolLevel)
                .min()
                .orElse(0);
        if (next == 0) return;
        var ahead = (NBTTagCompound) tags.copy();
        // Every level starts at none, so what a tool has over is lost. It can have more than it needs after a change,
        // and
        // then the next bit of XP is enough.
        long needs = Math.max(1, LevelingLogic.getRequiredXp(stack, tags) - LevelingLogic.getXp(tags));
        for (int each = level + 1; each < next; each++) {
            ahead.setInteger(LevelingLogic.TAG_LEVEL, each);
            needs += LevelingLogic.getRequiredXp(stack, ahead);
        }
        out.put("slotLevel", next);
        out.put("slotXp", needs);
    }

    /** What the modifiers did, as the tooltip has it: the effect, and how far it's filled. */
    private static List<String> effects(NBTTagCompound tags) {
        var out = new ArrayList<String>();
        for (int i = 1; tags.hasKey("Tooltip" + i) || tags.hasKey("ModifierTip" + i); i++) {
            String tip = Stacks.plain(tags.getString("Tooltip" + i)).strip(),
                    more = Stacks.plain(tags.getString("ModifierTip" + i)).strip();
            String line = tip.isEmpty() ? more : more.isEmpty() || more.equals(tip) ? tip : tip + " [" + more + "]";
            if (!line.isEmpty()) out.add(line);
        }
        return out;
    }

    private static String id(List<ItemStack> items) {
        return items.stream().map(Stacks::key).collect(Collectors.joining("+"));
    }

    record Option(String id, ItemModifier modifier, ItemStack[] items) {}

    /** Every modifier there is. One that takes either of some items is there once for each. */
    static List<Option> options() {
        var out = new ArrayList<Option>();
        for (ItemModifier each : ModifyBuilder.instance.itemModifiers) {
            // Repairing, replacing a part and charging have no items here.
            if (each instanceof ModCreativeToolModifier || each.stacks == null || each.stacks.isEmpty()) continue;
            if (each.stacks.stream().anyMatch(stack -> !Stacks.isReal(stack))) continue;
            if (each instanceof ItemModTypeFilter)
                for (ItemStack stack : each.stacks) out.add(option(each, List.of(stack), PLENTY));
            else out.add(option(each, each.stacks, 1));
        }
        return out;
    }

    private static Option option(ItemModifier modifier, List<ItemStack> stacks, int count) {
        var items = new ItemStack[stacks.size()];
        for (int i = 0; i < items.length; i++) {
            items[i] = stacks.get(i).copy();
            items[i].stackSize = count;
            if (items[i].getItemDamage() == OreDictionary.WILDCARD_VALUE) items[i].setItemDamage(0);
        }
        return new Option(id(stacks), modifier, items);
    }

    private record Applied(ItemStack tool, List<Object> items) {}

    /** What the Tool Forge would give for the tool with these items next to it, or null when it refuses. */
    private static Applied apply(ItemStack tool, Option option) {
        var items = new ItemStack[option.items.length];
        for (int i = 0; i < items.length; i++) items[i] = option.items[i].copy();
        ItemStack made = ModifyBuilder.instance.modifyItem(tool, items);
        if (made == null) return null;
        int[] used = made.getTagCompound().getCompoundTag(TAGS).getIntArray("ToRemove");
        var out = new ArrayList<Object>();
        for (int i = 0; i < items.length; i++) {
            int count = option.items[i].stackSize == PLENTY && i < used.length ? used[i] : 1;
            // It takes nothing when one item is worth more than what's left to fill.
            if (count == 0) return null;
            out.add(Map.of(
                    "item",
                    Stacks.key(
                            option.modifier.stacks.size() == items.length
                                    ? option.modifier.stacks.get(i)
                                    : option.items[i]),
                    "name",
                    Stacks.name(option.items[i]),
                    "count",
                    count));
        }
        return new Applied(made, out);
    }

    private static List<Object> tryAll(ItemStack tool) {
        var out = new ArrayList<Object>();
        var seen = new HashSet<String>();
        for (Option option : options()) {
            // The game applies every modifier that fits the items, so two for the same ones are one option.
            if (seen.contains(option.id)) continue;
            try {
                Applied applied = apply(tool, option);
                boolean full = false;
                int slots = slots(tool);
                if (applied == null && slots <= 0) {
                    // Would it work with a free slot?
                    var roomy = tool.copy();
                    roomy.getTagCompound().getCompoundTag(TAGS).setInteger("Modifiers", 1);
                    applied = apply(roomy, option);
                    full = applied != null;
                    slots = 1;
                }
                if (applied == null) continue;
                seen.add(option.id);
                var row = new LinkedHashMap<String, Object>();
                row.put("id", option.id);
                row.put("key", option.modifier.key);
                row.put("items", applied.items);
                row.put("slots", slots - slots(applied.tool));
                if (full) row.put("full", true);
                row.put("stats", stats(applied.tool));
                out.add(row);
            } catch (Throwable broken) {
                // One mod's modifier that needs a player or a world doesn't stop the others.
            }
        }
        return out;
    }

    private static int slots(ItemStack tool) {
        return tool.getTagCompound().getCompoundTag(TAGS).getInteger("Modifiers");
    }

    private static int role(String name) throws Api.Refused {
        int role = List.of(ROLES).indexOf(name);
        if (role < 0) throw new Api.Refused(400, name + " isn't one of " + String.join(", ", ROLES));
        return role;
    }

    /** With the same part twice, like a hammer's plates, the slot it's put in says which one it replaces. */
    private static ItemStack swapped(ItemStack tool, int role, ItemStack part) throws Api.Refused {
        var kind = (ToolCore) tool.getItem();
        if (usual(kind, role) == null || !fits(kind, role, part.getItem()))
            throw new Api.Refused(400, Stacks.name(part) + " doesn't fit there");
        int index = 0;
        for (int each = 0; each < role; each++)
            if (usual(kind, each) != null && fits(kind, each, part.getItem())) index++;
        var items = new ItemStack[3];
        items[index] = part;
        ItemStack made = ModifyBuilder.instance.modifyItem(tool, items);
        if (made == null)
            throw new Api.Refused(409, "The Tool Forge refuses " + Stacks.name(part) + " as the " + ROLES[role]);
        return made;
    }

    /**
     * {@code {"player", "uuid", "tries": [{"tool": ref | "build": [part keys], "swap": {role: part key}, "add": [modifier
     * IDs], "options": true}]}}: the stats after each, or why the game refuses. A worn tool counts as repaired when a part
     * is swapped, since the game asks for that first.
     */
    static Object attempt(JsonObject request) throws Api.Refused {
        JsonArray tries = request.getAsJsonArray("tries");
        if (tries.size() > MOST_TRIES) throw new Api.Refused(400, "At most " + MOST_TRIES + " at once");
        Map<Integer, ItemStack> carried = Map.of();
        for (JsonElement each : tries)
            if (each.getAsJsonObject().has("tool")
                    && each.getAsJsonObject().get("tool").getAsString().startsWith("slot:")) {
                carried = carried(request);
                break;
            }
        List<Option> options = options();
        var out = new ArrayList<Object>();
        for (JsonElement each : tries) {
            try {
                out.add(attempt(each.getAsJsonObject(), carried, options));
            } catch (Api.Refused refused) {
                out.add(Map.of("error", refused.getMessage()));
            } catch (Throwable broken) {
                out.add(Map.of("error", "The game's own code failed: " + broken));
            }
        }
        return Map.of("results", out);
    }

    /** The tool after the parts and modifiers of one try. Leaves the original alone. */
    static ItemStack made(JsonObject wanted, Map<Integer, ItemStack> carried, List<Option> options, List<Object> added)
            throws Api.Refused {
        ItemStack tool;
        if (wanted.has("build")) {
            var parts = new ItemStack[4];
            var keys = wanted.getAsJsonArray("build");
            for (int i = 0; i < Math.min(keys.size(), 4); i++)
                parts[i] = part(keys.get(i).getAsString());
            tool = ToolBuilder.instance.buildTool(parts[0], parts[1], parts[2], parts[3], "");
            if (tool == null) throw new Api.Refused(409, "The Tool Forge makes nothing from these parts");
        } else {
            tool = find(wanted.get("tool").getAsString(), carried).copy();
        }
        if (wanted.has("swap")) {
            NBTTagCompound tags = tool.getTagCompound().getCompoundTag(TAGS);
            tags.setInteger("Damage", 0);
            tags.setBoolean("Broken", false);
            for (Map.Entry<String, JsonElement> each :
                    wanted.getAsJsonObject("swap").entrySet())
                tool = swapped(tool, role(each.getKey()), part(each.getValue().getAsString()));
        }
        if (wanted.has("add"))
            for (JsonElement each : wanted.getAsJsonArray("add")) {
                String id = each.getAsString();
                Applied applied = null;
                boolean known = false;
                for (Option option : options)
                    if (applied == null && option.id.equals(id)) {
                        known = true;
                        applied = apply(tool, option);
                    }
                if (!known) throw new Api.Refused(400, id + " isn't a modifier");
                if (applied == null)
                    throw new Api.Refused(
                            409,
                            slots(tool) <= 0 ? "No slot is left for " + id : "The Tool Forge refuses " + id + " here");
                added.add(Map.of("id", id, "items", applied.items, "slots", slots(tool) - slots(applied.tool)));
                tool = applied.tool;
            }
        return tool;
    }

    private static Object attempt(JsonObject wanted, Map<Integer, ItemStack> carried, List<Option> options)
            throws Api.Refused {
        var added = new ArrayList<Object>();
        ItemStack tool = made(wanted, carried, options, added);
        var out = new LinkedHashMap<String, Object>();
        out.put("stats", stats(tool));
        if (!added.isEmpty()) out.put("added", added);
        if (wanted.has("options") && wanted.get("options").getAsBoolean()) out.put("options", tryAll(tool));
        return out;
    }
}
