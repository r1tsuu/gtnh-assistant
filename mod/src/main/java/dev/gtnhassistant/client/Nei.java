package dev.gtnhassistant.client;

import codechicken.nei.BookmarkPanel;
import codechicken.nei.ItemList;
import codechicken.nei.ItemPanels;
import codechicken.nei.bookmark.BookmarkGroup;
import codechicken.nei.recipe.GuiCraftingRecipe;
import codechicken.nei.recipe.GuiUsageRecipe;
import codechicken.nei.recipe.IRecipeHandler;
import codechicken.nei.recipe.Recipe;
import codechicken.nei.recipe.Recipe.RecipeIngredient;
import codechicken.nei.recipe.StackInfo;
import com.google.gson.JsonArray;
import com.google.gson.JsonElement;
import com.google.gson.JsonObject;
import dev.gtnhassistant.Api;
import dev.gtnhassistant.Stacks;
import java.util.ArrayList;
import java.util.HashMap;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import net.minecraft.client.Minecraft;
import net.minecraft.item.ItemStack;
import net.minecraftforge.fluids.FluidRegistry;
import net.minecraftforge.fluids.FluidStack;

/** Recipe lookups and bookmarks through NEI. Everything here runs on the client thread. */
final class Nei {
    private Nei() {}

    /** One thing in a recipe: what fits, with how many of each. A cutter takes 4 L of water or 1 L of lubricant. */
    private record Part(Map<String, Integer> options) {
        /** For something a recipe keeps, such as a mold: NEI shows none or one of it. */
        static final int ANY = -1;

        boolean takes(Part wanted) {
            for (var option : wanted.options.entrySet()) {
                String key = option.getKey();
                int count = option.getValue();
                if (enough(options.get(key), count)) return true;
                // An input of any damage fits whatever NEI shows for it, and the other way round.
                String item = key.substring(0, Math.max(0, key.lastIndexOf('@')));
                if (item.isEmpty()) continue;
                if (enough(options.get(item + "@*"), count)) return true;
                if (!key.endsWith("@*")) continue;
                for (var each : options.entrySet())
                    if (each.getKey().startsWith(item + "@") && enough(each.getValue(), count)) return true;
            }
            return false;
        }

        private static boolean enough(Integer shown, int wanted) {
            return shown != null && (wanted == ANY || shown == wanted);
        }
    }

    static void inWorld() throws Api.Refused {
        if (Minecraft.getMinecraft().theWorld == null)
            throw new Api.Refused(409, "Join a world first: NEI loads with it");
    }

    /** The stack to ask NEI about. NEI takes a fluid as the item it's shown as. */
    static ItemStack asked(String key) throws Api.Refused {
        ItemStack stack = key.startsWith("fluid:") ? fluid(key.substring("fluid:".length())) : Stacks.stack(key);
        if (stack == null) throw new Api.Refused(404, "No item " + key);
        return stack;
    }

    private static ItemStack fluid(String name) {
        var fluid = FluidRegistry.getFluid(name);
        return fluid == null ? null : gregtech.api.util.GTUtility.getFluidDisplayStack(fluid);
    }

    private static String key(ItemStack stack) {
        FluidStack fluid = displayed(stack);
        return fluid != null ? "fluid:" + fluid.getFluid().getName() : Stacks.key(stack);
    }

    /** The fluid a display item stands for. A filled cell is an item, not this. */
    private static FluidStack displayed(ItemStack stack) {
        if (!Stacks.isReal(stack) || !StackInfo.isFluidDisplayItem(stack)) return null;
        FluidStack fluid = StackInfo.getFluid(stack);
        return fluid != null && fluid.getFluid() != null ? fluid : null;
    }

    private static List<Part> parts(List<RecipeIngredient> ingredients) {
        var out = new ArrayList<Part>();
        for (RecipeIngredient ingredient : ingredients) {
            var options = new HashMap<String, Integer>();
            for (ItemStack stack : ingredient.getPermutations())
                if (Stacks.isReal(stack)) options.putIfAbsent(key(stack), StackInfo.getAmount(stack));
            if (!options.isEmpty()) out.add(new Part(options));
        }
        return out;
    }

    private static List<? extends IRecipeHandler> handlers(ItemStack stack, boolean uses) {
        return uses
                ? GuiUsageRecipe.getUsageHandlers("item", stack)
                : GuiCraftingRecipe.getCraftingHandlers("item", stack);
    }

    /** {@code {"item": key, "direction": "make" | "use", "tab": optional, "limit": optional}}. */
    static Object query(JsonObject request) throws Api.Refused {
        inWorld();
        String item = request.get("item").getAsString();
        String tab = request.has("tab") ? request.get("tab").getAsString() : null;
        int limit = request.has("limit") ? request.get("limit").getAsInt() : 30;
        var tabs = new LinkedHashMap<String, Integer>();
        var recipes = new ArrayList<Object>();
        var handlers = handlers(
                asked(item),
                request.has("direction")
                        && "use".equals(request.get("direction").getAsString()));
        for (IRecipeHandler handler : handlers) {
            String name = Stacks.plain(handler.getRecipeName()).strip();
            tabs.merge(name, handler.numRecipes(), Integer::sum);
            if (tab != null && !tab.equalsIgnoreCase(name)) continue;
            // Without a tab, a few from each, so that a long one doesn't hide the rest.
            int most = tab == null
                    ? Math.min(Math.max(1, limit / handlers.size()), handler.numRecipes())
                    : handler.numRecipes();
            for (int at = 0; at < most && recipes.size() < limit; at++) {
                Recipe recipe = Recipe.of(handler, at);
                recipes.add(Map.of(
                        "tab", name, "inputs", shown(recipe.getIngredients()), "outputs", shown(recipe.getResults())));
            }
        }
        return Map.of("tabs", tabs, "recipes", recipes);
    }

    private static List<Object> shown(List<RecipeIngredient> ingredients) {
        var out = new ArrayList<Object>();
        for (RecipeIngredient ingredient : ingredients) {
            ItemStack stack = ingredient.getItemStack();
            if (!Stacks.isReal(stack)) continue;
            out.add(Map.of(
                    "item",
                    key(stack),
                    "name",
                    Stacks.name(stack),
                    "count",
                    ingredient.getAmount(),
                    "options",
                    ingredient.getPermutations().size()));
        }
        return out;
    }

    /**
     * {@code {"recipes": [{"name", "output": key, "times", "inputs": [{"options", "count", "kept"}], "outputs": [...]}]}}: adds
     * them as one crafting chain, the first recipe's product on top. Adds nothing unless NEI has every one.
     */
    static Object bookmark(JsonObject request) throws Api.Refused {
        inWorld();
        var found = new ArrayList<Recipe>();
        var times = new ArrayList<Integer>();
        var missing = new ArrayList<Object>();
        for (JsonElement element : request.getAsJsonArray("recipes")) {
            JsonObject wanted = element.getAsJsonObject();
            var tried = new ArrayList<String>();
            Recipe recipe = find(wanted, tried);
            if (recipe == null) {
                missing.add(Map.of("name", wanted.get("name").getAsString(), "tried", tried));
            } else {
                found.add(recipe);
                times.add(wanted.has("times") ? wanted.get("times").getAsInt() : 1);
            }
        }
        if (!missing.isEmpty() || found.isEmpty()) return Map.of("added", 0, "missing", missing);
        // Bookmarks load last, after the item list. Until then a save would go nowhere.
        if (!ItemList.loadFinished) throw new Api.Refused(503, "NEI is still loading its items. Try again in a moment");
        BookmarkPanel panel = ItemPanels.bookmarkPanel;
        // The panel only takes up the stored bookmarks when it's drawn. Before that, its grid is a blank one nobody
        // saves.
        panel.load();
        panel.update();
        var grid = panel.getGrid();
        int group = grid.addGroup(new BookmarkGroup(BookmarkPanel.BookmarkViewMode.TODO_LIST, true));
        for (int i = 0; i < found.size(); i++) grid.addRecipe(found.get(i), times.get(i), group);
        panel.save();
        return Map.of("added", found.size(), "missing", missing, "group", group);
    }

    private static Recipe find(JsonObject wanted, List<String> tried) throws Api.Refused {
        List<Part> inputs = wanted(wanted.getAsJsonArray("inputs")), outputs = wanted(wanted.getAsJsonArray("outputs"));
        for (IRecipeHandler handler : handlers(asked(wanted.get("output").getAsString()), false)) {
            tried.add(Stacks.plain(handler.getRecipeName()) + " x" + handler.numRecipes());
            for (int at = 0; at < handler.numRecipes(); at++) {
                Recipe recipe = Recipe.of(handler, at);
                if (same(inputs, parts(recipe.getIngredients())) && within(outputs, parts(recipe.getResults())))
                    return recipe;
            }
        }
        return null;
    }

    private static List<Part> wanted(JsonArray parts) {
        var out = new ArrayList<Part>();
        for (JsonElement element : parts) {
            var options = new HashMap<String, Integer>();
            boolean kept = element.getAsJsonObject().has("kept")
                    && element.getAsJsonObject().get("kept").getAsBoolean();
            int count = kept ? Part.ANY : element.getAsJsonObject().get("count").getAsInt();
            for (JsonElement option : element.getAsJsonObject().getAsJsonArray("options"))
                options.put(option.getAsString(), count);
            out.add(new Part(options));
        }
        return out;
    }

    private static boolean same(List<Part> wanted, List<Part> shown) {
        return wanted.size() == shown.size() && within(wanted, shown);
    }

    /** Whether each wanted part has a shown one of its own. */
    private static boolean within(List<Part> wanted, List<Part> shown) {
        var left = new ArrayList<>(shown);
        for (Part part : wanted) {
            int at = -1;
            for (int i = 0; i < left.size() && at < 0; i++) if (left.get(i).takes(part)) at = i;
            if (at < 0) return false;
            left.remove(at);
        }
        return true;
    }
}
