package dev.gtnhassistant.server;

import appeng.api.recipes.IIngredient;
import com.google.gson.JsonElement;
import com.google.gson.JsonObject;
import dev.gtnhassistant.Api;
import dev.gtnhassistant.GtnhAssistant;
import dev.gtnhassistant.Stacks;
import gregtech.api.GregTechAPI;
import gregtech.api.interfaces.metatileentity.IMetaTileEntity;
import gregtech.api.recipe.RecipeMap;
import gregtech.api.recipe.maps.FuelFrontend;
import gregtech.api.util.GTOreDictUnificator;
import gregtech.api.util.GTRecipe;
import gregtech.api.util.GTRecipeConstants;
import gregtech.api.util.GTUtility;
import ic2.api.recipe.IRecipeInput;
import ic2.core.AdvRecipe;
import ic2.core.AdvShapelessRecipe;
import java.util.ArrayList;
import java.util.Arrays;
import java.util.Collection;
import java.util.HashMap;
import java.util.HashSet;
import java.util.IdentityHashMap;
import java.util.LinkedHashMap;
import java.util.LinkedHashSet;
import java.util.List;
import java.util.Map;
import java.util.Set;
import java.util.TreeMap;
import net.minecraft.block.Block;
import net.minecraft.item.Item;
import net.minecraft.item.ItemStack;
import net.minecraft.item.crafting.CraftingManager;
import net.minecraft.item.crafting.FurnaceRecipes;
import net.minecraft.item.crafting.IRecipe;
import net.minecraft.item.crafting.ShapedRecipes;
import net.minecraft.item.crafting.ShapelessRecipes;
import net.minecraft.util.StatCollector;
import net.minecraftforge.fluids.Fluid;
import net.minecraftforge.fluids.FluidRegistry;
import net.minecraftforge.fluids.FluidStack;
import net.minecraftforge.oredict.OreDictionary;
import net.minecraftforge.oredict.ShapedOreRecipe;
import net.minecraftforge.oredict.ShapelessOreRecipe;

/**
 * Every GregTech, crafting and smelting recipe, found by what it makes or uses. Reads the game's registries once, after
 * the server has started, and never changes afterwards, so any thread can ask it.
 */
final class Recipes {
    /** One input. Any of {@code options} will do. */
    record Input(List<String> options, String ore, int count, Integer chance, Boolean kept, String leaves) {}

    /** One output, with its chance out of 10000 when it isn't certain. */
    record Output(String item, int count, Integer chance) {}

    /** What burning it gives: for each item, or for each liter of {@code fluid}, which may come in a cell. */
    record Fuel(long eu, String fluid) {}

    /**
     * {@code ticks} and {@code eut} are only on machine recipes. {@code special} is, for one, a coil's heat, and
     * {@code start} what a fusion reactor needs stored before it starts.
     */
    record Recipe(
            String id,
            String map,
            List<Input> inputs,
            List<Output> outputs,
            Integer ticks,
            Integer eut,
            Integer special,
            Long start,
            Fuel fuel,
            List<String> flags) {}

    record Source(RecipeMap<?> map, GTRecipe recipe) {}

    private final long started = System.nanoTime();
    private final List<Recipe> all = new ArrayList<>();
    private final Map<String, int[]> makes = new HashMap<>(), uses = new HashMap<>();
    private final Map<String, String> names = new TreeMap<>();
    private final Map<String, Set<String>> ores = new HashMap<>();
    private final Map<Object, String> oreLists = new IdentityHashMap<>();
    /** Equal lists of options, shared: ore dictionary lists repeat thousands of times. */
    private final Map<List<String>, List<String>> shared = new HashMap<>();
    /** GregTech's own, by the ID each has here. */
    final Map<String, Source> sources = new HashMap<>();

    private final Map<String, Integer> perMap = new TreeMap<>();
    private final Map<String, Integer> unreadable = new TreeMap<>();
    private final long millis;

    Recipes() {
        for (String ore : OreDictionary.getOreNames()) {
            var stacks = OreDictionary.getOres(ore);
            oreLists.put(stacks, ore);
            for (ItemStack stack : new ArrayList<>(stacks)) {
                if (Stacks.isReal(stack))
                    ores.computeIfAbsent(see(stack), key -> new LinkedHashSet<>())
                            .add(ore);
            }
        }
        for (Object key : Item.itemRegistry.getKeys()) {
            var item = (Item) Item.itemRegistry.getObject(key);
            if (item != null) see(new ItemStack(item, 1, 0));
        }
        for (var fluid : FluidRegistry.getRegisteredFluids().values()) see(fluid);
        crafting();
        smelting();
        new TreeMap<>(RecipeMap.ALL_RECIPE_MAPS).forEach((name, map) -> {
            boolean fuels = map.getFrontend() instanceof FuelFrontend;
            for (GTRecipe recipe : new ArrayList<>(map.getAllRecipes()))
                gregtech(map, "gregtech:" + name, recipe, fuels);
        });
        index();
        shared.clear();
        millis = (System.nanoTime() - started) / 1_000_000;
        GtnhAssistant.LOG.info("Read " + all.size() + " recipes and " + names.size() + " items in " + millis
                + " ms. Unreadable: " + unreadable);
    }

    // Reading

    private String see(ItemStack stack) {
        String key = Stacks.key(stack);
        names.computeIfAbsent(key, missing -> Stacks.name(stack));
        return key;
    }

    private String see(Fluid fluid) {
        String key = "fluid:" + fluid.getName();
        names.computeIfAbsent(key, missing -> {
            try {
                return Stacks.plain(fluid.getLocalizedName(new FluidStack(fluid, 1000)));
            } catch (Throwable broken) {
                return fluid.getName();
            }
        });
        return key;
    }

    private void add(
            String map,
            List<Input> inputs,
            List<Output> outputs,
            Integer ticks,
            Integer eut,
            Integer special,
            Long start,
            Fuel fuel,
            List<String> flags) {
        all.add(new Recipe(
                id(map, inputs, outputs, ticks, eut),
                map,
                inputs,
                outputs,
                ticks,
                eut,
                special,
                start,
                fuel,
                flags.isEmpty() ? null : flags));
        perMap.merge(map, 1, Integer::sum);
    }

    /** From what the recipe is, so it survives a restart. FNV-1a. */
    private static String id(String map, List<Input> inputs, List<Output> outputs, Integer ticks, Integer eut) {
        long hash = 0xcbf29ce484222325L;
        var text = new StringBuilder(map);
        for (Input input : inputs) {
            text.append('|')
                    .append(input.ore != null ? input.ore : input.options.isEmpty() ? "" : input.options.get(0))
                    .append('*')
                    .append(input.count);
        }
        for (Output output : outputs)
            text.append('>')
                    .append(output.item)
                    .append('*')
                    .append(output.count)
                    .append('%')
                    .append(output.chance);
        text.append('t').append(ticks).append('e').append(eut);
        for (int i = 0; i < text.length(); i++) hash = (hash ^ text.charAt(i)) * 0x100000001b3L;
        return Long.toHexString(hash);
    }

    private List<String> options(Collection<?> stacks) {
        var keys = new LinkedHashSet<String>();
        // Of the many mods' iron plates, the one GregTech turns the others into goes first.
        for (Object each : stacks) {
            if (stacks.size() < 2 || !(each instanceof ItemStack stack) || !Stacks.isReal(stack)) continue;
            ItemStack main = GTOreDictUnificator.get(false, stack);
            if (Stacks.isReal(main)) keys.add(see(main));
            break;
        }
        for (Object each : stacks) if (each instanceof ItemStack stack && Stacks.isReal(stack)) keys.add(see(stack));
        var list = List.copyOf(keys);
        return shared.computeIfAbsent(list, same -> same);
    }

    /** A crafting grid cell, or null when its class is one we don't know. */
    private Input cell(Object cell) throws Exception {
        if (cell instanceof ItemStack stack) return Stacks.isReal(stack) ? crafted(List.of(stack), null, 1) : null;
        if (cell instanceof Item item)
            return crafted(List.of(new ItemStack(item, 1, OreDictionary.WILDCARD_VALUE)), null, 1);
        if (cell instanceof Block block)
            return crafted(List.of(new ItemStack(block, 1, OreDictionary.WILDCARD_VALUE)), null, 1);
        if (cell instanceof Collection<?> list) return crafted(list, oreLists.get(cell), 1);
        if (cell instanceof String ore) return crafted(OreDictionary.getOres(ore), ore, 1);
        if (cell instanceof IIngredient input)
            return crafted(Arrays.asList(input.getItemStackSet()), null, input.getQty());
        if (cell instanceof IRecipeInput input) return crafted(input.getInputs(), null, input.getAmount());
        return null;
    }

    private Input crafted(Collection<?> stacks, String ore, int count) {
        Boolean kept = ore != null && ore.startsWith("craftingTool") ? true : null;
        String leaves = null;
        for (Object each : stacks) {
            if (!(each instanceof ItemStack stack) || !Stacks.isReal(stack) || kept != null) break;
            try {
                // "Any damage" reads as worn out to a tool. Ask about a new one.
                if (stack.getItemDamage() == OreDictionary.WILDCARD_VALUE) stack = new ItemStack(stack.getItem(), 1, 0);
                if (!stack.getItem().hasContainerItem(stack)) break;
                ItemStack left = stack.getItem().getContainerItem(stack.copy());
                if (!Stacks.isReal(left)) break;
                // A tool comes back worn. A bucket comes back as something else.
                if (left.getItem() == stack.getItem()) kept = true;
                else leaves = see(left);
            } catch (Throwable broken) {
                // An item whose own code fails leaves nothing we can name.
            }
            break;
        }
        return new Input(options(stacks), ore, count, null, kept, leaves);
    }

    private void crafting() {
        for (Object raw : new ArrayList<>(CraftingManager.getInstance().getRecipeList())) {
            if (!(raw instanceof IRecipe recipe)) continue;
            try {
                ItemStack output = recipe.getRecipeOutput();
                Collection<?> cells = switch (recipe) {
                    case ShapedOreRecipe shaped -> Arrays.asList(shaped.getInput());
                    case ShapelessOreRecipe shapeless -> shapeless.getInput();
                    case ShapedRecipes shaped -> Arrays.asList(shaped.recipeItems);
                    case ShapelessRecipes shapeless -> shapeless.recipeItems;
                    case AdvRecipe shaped -> Arrays.asList(shaped.input);
                    case AdvShapelessRecipe shapeless -> Arrays.asList(shapeless.input);
                    case appeng.recipes.game.ShapedRecipe shaped -> Arrays.asList(shaped.getInput());
                    case appeng.recipes.game.ShapelessRecipe shapeless -> shapeless.getInput();
                    default -> null;
                };
                if (cells == null || !Stacks.isReal(output)) {
                    unreadable.merge(recipe.getClass().getName(), 1, Integer::sum);
                    continue;
                }
                var inputs = new ArrayList<Input>();
                boolean known = true;
                for (Object cell : cells) {
                    if (cell == null || cell instanceof IIngredient empty && empty.isAir()) continue;
                    Input input = cell(cell);
                    if (input == null) known = false;
                    else inputs.add(input);
                }
                // An empty option list is an ore nothing provides, so the recipe can't be made.
                var flags = new ArrayList<String>();
                if (!known) flags.add("unreadable-input");
                if (inputs.stream().anyMatch(input -> input.options.isEmpty())) flags.add("impossible");
                if (recipe instanceof AdvRecipe shaped && shaped.hidden) flags.add("hidden");
                add(
                        "crafting",
                        merge(inputs),
                        List.of(new Output(see(output), output.stackSize, null)),
                        null,
                        null,
                        null,
                        null,
                        null,
                        flags);
            } catch (Throwable broken) {
                unreadable.merge(recipe.getClass().getName(), 1, Integer::sum);
            }
        }
    }

    /** Adds up cells that take the same thing. */
    private static List<Input> merge(List<Input> cells) {
        var merged = new LinkedHashMap<Input, Integer>();
        for (Input cell : cells)
            merged.merge(new Input(cell.options, cell.ore, 0, null, cell.kept, cell.leaves), cell.count, Integer::sum);
        var out = new ArrayList<Input>();
        merged.forEach(
                (cell, count) -> out.add(new Input(cell.options, cell.ore, count, null, cell.kept, cell.leaves)));
        return out;
    }

    private void smelting() {
        for (Object raw :
                new ArrayList<>(FurnaceRecipes.smelting().getSmeltingList().entrySet())) {
            var entry = (Map.Entry<?, ?>) raw;
            if (!(entry.getKey() instanceof ItemStack from) || !(entry.getValue() instanceof ItemStack to)) continue;
            if (!Stacks.isReal(from) || !Stacks.isReal(to)) continue;
            add(
                    "smelting",
                    List.of(new Input(options(List.of(from)), null, 1, null, null, null)),
                    List.of(new Output(see(to), to.stackSize, null)),
                    200,
                    null,
                    null,
                    null,
                    null,
                    List.of());
        }
    }

    private void gregtech(RecipeMap<?> from, String map, GTRecipe recipe, boolean isFuel) {
        var inputs = new ArrayList<Input>();
        var outputs = new ArrayList<Output>();
        ItemStack[][] others =
                recipe instanceof GTRecipe.GTRecipe_WithAlt alternatives ? alternatives.mOreDictAlt : null;
        for (int i = 0; recipe.mInputs != null && i < recipe.mInputs.length; i++) {
            ItemStack stack = recipe.mInputs[i];
            if (!Stacks.isReal(stack)) continue;
            var takes = new ArrayList<ItemStack>(List.of(stack));
            if (others != null && i < others.length && others[i] != null) takes.addAll(Arrays.asList(others[i]));
            int chance = recipe.getInputChance(i);
            // Molds and circuits have a size of zero: they must be there, and stay.
            boolean kept = stack.stackSize == 0 || chance == 0;
            inputs.add(new Input(
                    options(takes),
                    null,
                    Math.max(1, stack.stackSize),
                    kept || chance == 10000 ? null : chance,
                    kept ? true : null,
                    null));
        }
        for (int i = 0; recipe.mFluidInputs != null && i < recipe.mFluidInputs.length; i++) {
            FluidStack fluid = recipe.mFluidInputs[i];
            if (fluid == null || fluid.getFluid() == null) continue;
            var keys = new LinkedHashSet<String>(List.of(see(fluid.getFluid())));
            if (recipe.mAltFluidInputs != null
                    && i < recipe.mAltFluidInputs.length
                    && recipe.mAltFluidInputs[i] != null) {
                for (FluidStack other : recipe.mAltFluidInputs[i])
                    if (other != null && other.getFluid() != null) keys.add(see(other.getFluid()));
            }
            int chance = recipe.getFluidInputChance(i);
            inputs.add(new Input(List.copyOf(keys), null, fluid.amount, chance == 10000 ? null : chance, null, null));
        }
        for (int i = 0; recipe.mOutputs != null && i < recipe.mOutputs.length; i++) {
            ItemStack stack = recipe.mOutputs[i];
            if (!Stacks.isReal(stack)) continue;
            int chance = recipe.getOutputChance(i);
            outputs.add(new Output(see(stack), stack.stackSize, chance == 10000 ? null : chance));
        }
        for (int i = 0; recipe.mFluidOutputs != null && i < recipe.mFluidOutputs.length; i++) {
            FluidStack fluid = recipe.mFluidOutputs[i];
            if (fluid == null || fluid.getFluid() == null) continue;
            int chance = recipe.getFluidOutputChance(i);
            outputs.add(new Output(see(fluid.getFluid()), fluid.amount, chance == 10000 ? null : chance));
        }
        var flags = new ArrayList<String>();
        if (!recipe.mEnabled) flags.add("disabled");
        if (recipe.mHidden) flags.add("hidden");
        if (recipe.mFakeRecipe) flags.add("fake");
        Long start = recipe.getMetadata(GTRecipeConstants.FUSION_THRESHOLD);
        // The special value is what a fuel gives, and that has its own field.
        Integer special = recipe.mSpecialValue == 0 || isFuel ? null : recipe.mSpecialValue;
        add(map, inputs, outputs, recipe.mDuration, recipe.mEUt, special, start, isFuel ? fuel(recipe) : null, flags);
        sources.put(all.getLast().id, new Source(from, recipe));
    }

    /** Null when it isn't one of GregTech's. */
    Source source(String id) {
        return sources.get(id);
    }

    /** As NEI shows it: a cell counts as the fluid in it, and an item gives a thousand times the number it has. */
    private Fuel fuel(GTRecipe recipe) {
        FluidStack fluid = null;
        for (int i = 0; recipe.mFluidInputs != null && fluid == null && i < recipe.mFluidInputs.length; i++)
            fluid = recipe.mFluidInputs[i];
        for (int i = 0; recipe.mInputs != null && fluid == null && i < recipe.mInputs.length; i++)
            fluid = GTUtility.getFluidForFilledItem(recipe.mInputs[i], true);
        if (fluid == null || fluid.getFluid() == null) return new Fuel(recipe.mSpecialValue * 1000L, null);
        return new Fuel(recipe.mSpecialValue, see(fluid.getFluid()));
    }

    // Finding

    private void index() {
        var making = new HashMap<String, List<Integer>>();
        var using = new HashMap<String, List<Integer>>();
        for (int i = 0; i < all.size(); i++) {
            int at = i;
            var out = new HashSet<String>();
            for (Output output : all.get(i).outputs) out.add(output.item);
            out.forEach(key ->
                    making.computeIfAbsent(key, missing -> new ArrayList<>()).add(at));
            var in = new HashSet<String>();
            for (Input input : all.get(i).inputs) in.addAll(input.options);
            // Most fuels only have a recipe with a cell, and the question is about the fluid.
            if (all.get(i).fuel != null && all.get(i).fuel.fluid != null) in.add(all.get(i).fuel.fluid);
            in.forEach(key ->
                    using.computeIfAbsent(key, missing -> new ArrayList<>()).add(at));
        }
        making.forEach((key, list) ->
                makes.put(key, list.stream().mapToInt(Integer::intValue).toArray()));
        using.forEach((key, list) ->
                uses.put(key, list.stream().mapToInt(Integer::intValue).toArray()));
    }

    /** The recipes for a key, and for its item at any damage. */
    private static List<Integer> find(Map<String, int[]> index, String key) {
        var found = new LinkedHashSet<Integer>();
        for (int at : index.getOrDefault(key, new int[0])) found.add(at);
        int damage = key.lastIndexOf('@');
        if (damage > 0) for (int at : index.getOrDefault(key.substring(0, damage) + "@*", new int[0])) found.add(at);
        return new ArrayList<>(found);
    }

    /**
     * {@code {"items": [keys], "direction": "make" | "use", "map": optional, "ids": optional, "limit": per item}}. The
     * answer has each item's recipes and how many there were, and the names of every item in them.
     */
    Object query(JsonObject request) throws Api.Refused {
        if (!request.has("items")) throw new Api.Refused(400, "Needs items");
        var index = "use".equals(ServerHalf.text(request, "direction")) ? uses : makes;
        String map = ServerHalf.text(request, "map");
        int limit = request.has("limit") ? request.get("limit").getAsInt() : 50;
        Set<String> ids = null;
        if (request.has("ids")) {
            ids = new HashSet<>();
            for (JsonElement id : request.getAsJsonArray("ids")) ids.add(id.getAsString());
        }
        var found = new LinkedHashMap<String, Object>();
        var named = new TreeMap<String, String>();
        for (JsonElement element : request.getAsJsonArray("items")) {
            String key = element.getAsString();
            var recipes = new ArrayList<Recipe>();
            int total = 0;
            for (int at : find(index, key)) {
                Recipe recipe = all.get(at);
                if (map != null && !recipe.map.equals(map)) continue;
                total++;
                // A recipe asked for by ID always comes, however many there are.
                if (recipes.size() < limit || ids != null && ids.contains(recipe.id)) recipes.add(recipe);
            }
            for (Recipe recipe : recipes) {
                for (Output output : recipe.outputs) name(named, output.item);
                if (recipe.fuel != null && recipe.fuel.fluid != null) name(named, recipe.fuel.fluid);
                for (Input input : recipe.inputs) {
                    // The first few say what an ore is. All of a wide one would swamp the answer.
                    for (String option : input.options.subList(0, Math.min(8, input.options.size())))
                        name(named, option);
                    if (input.leaves != null) name(named, input.leaves);
                }
            }
            name(named, key);
            found.put(key, Map.of("total", total, "recipes", recipes));
        }
        return Map.of("found", found, "names", named);
    }

    private void name(Map<String, String> into, String key) {
        String name = names.get(key);
        if (name != null) into.put(key, name);
    }

    /**
     * Every item and fluid known, as {@code [key, name, ore names...]}. {@code old} has the machines that a newer one
     * of the same name took over from. Those only still exist for where they're built already.
     */
    Object items() {
        var out = new ArrayList<List<String>>(names.size());
        names.forEach((key, name) -> {
            var row = new ArrayList<String>(List.of(key, name));
            row.addAll(ores.getOrDefault(key, Set.of()));
            out.add(row);
        });
        var old = new ArrayList<String>();
        for (IMetaTileEntity machine : GregTechAPI.METATILEENTITIES)
            if (machine != null && machine.getClass().getSimpleName().endsWith("Legacy"))
                old.add(Stacks.key(machine.getStackForm(1)));
        return Map.of("items", out, "old", old);
    }

    Object maps() {
        var out = new TreeMap<String, Object>();
        perMap.forEach((map, count) -> out.put(map, Map.of("name", mapName(map), "recipes", count)));
        return Map.of("maps", out, "unreadable", unreadable);
    }

    private static String mapName(String map) {
        return switch (map) {
            case "crafting" -> "Crafting";
            case "smelting" -> "Furnace";
            default -> Stacks.plain(StatCollector.translateToLocal(map.substring("gregtech:".length())));
        };
    }

    Map<String, Object> summary() {
        int skipped = unreadable.values().stream().mapToInt(Integer::intValue).sum();
        return Map.of("count", all.size(), "items", names.size(), "unreadable", skipped, "millis", millis);
    }
}
