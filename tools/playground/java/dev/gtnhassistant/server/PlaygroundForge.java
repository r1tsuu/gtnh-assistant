package dev.gtnhassistant.server;

import com.google.gson.Gson;
import com.google.gson.JsonArray;
import com.google.gson.JsonElement;
import com.google.gson.JsonObject;
import com.google.gson.JsonParser;
import dev.gtnhassistant.Api;
import dev.gtnhassistant.Stacks;
import iguanaman.iguanatweakstconstruct.leveling.LevelingLogic;
import java.util.ArrayList;
import java.util.HashMap;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.Random;
import java.util.TreeMap;
import net.minecraft.entity.player.EntityPlayer;
import net.minecraft.inventory.Container;
import net.minecraft.item.ItemStack;
import net.minecraft.nbt.NBTTagCompound;
import net.minecraft.world.WorldServer;
import net.minecraftforge.common.util.FakePlayerFactory;
import tconstruct.library.tools.ToolCore;
import tconstruct.tools.logic.ToolForgeLogic;

/** Makes and changes random tools in a real Tool Forge, by clicking, and compares each with what {@link Tinkers} said. */
final class PlaygroundForge {
    private static final Gson GSON = new Gson();

    private final Random random;
    private final WorldServer world;
    private final EntityPlayer player;
    private final Map<ToolCore, JsonArray> parts = new HashMap<>();
    private final Map<String, Integer> counts = new TreeMap<>();
    private final List<String> wrong = new ArrayList<>();
    private final List<Tinkers.Option> options = Tinkers.options();

    private PlaygroundForge(WorldServer world, long seed) {
        this.world = world;
        random = new Random(seed);
        player = FakePlayerFactory.getMinecraft(world);
    }

    /** {@code {"seed", "count"}} */
    static Object run(JsonObject request, WorldServer world) throws Api.Refused {
        var forge = new PlaygroundForge(world, request.get("seed").getAsLong());
        for (int i = 0; i < request.get("count").getAsInt(); i++) forge.life();
        var out = new LinkedHashMap<String, Object>();
        out.put("counts", forge.counts);
        out.put("wrong", forge.wrong);
        return out;
    }

    private void count(String what) {
        counts.merge(what, 1, Integer::sum);
    }

    /** What's in the forge's output slot, and what a click on it leaves in the other slots. */
    private record Made(ItemStack tool, int[] used) {}

    private Made forge(ItemStack... in) {
        var forge = new ToolForgeLogic();
        forge.setWorldObj(world);
        for (int i = 0; i < in.length; i++) if (in[i] != null) forge.setInventorySlotContents(i + 1, in[i].copy());
        if (forge.getStackInSlot(0) == null) return null;
        player.inventory.setItemStack(null);
        Container screen = forge.getGuiContainer(player.inventory, world, 0, 0, 0);
        screen.slotClick(0, 0, 0, player);
        ItemStack tool = player.inventory.getItemStack();
        player.inventory.setItemStack(null);
        var used = new int[in.length];
        for (int i = 0; i < in.length; i++) used[i] = in[i] == null ? 0 : in[i].stackSize - (forge.getStackInSlot(i + 1) == null ? 0 : forge.getStackInSlot(i + 1).stackSize);
        return new Made(tool, used);
    }

    /** Everything the game keeps about a tool, but the note on what to take away, which one click clears and another doesn't. */
    private static NBTTagCompound tags(ItemStack tool) {
        var tags = (NBTTagCompound) tool.getTagCompound().getCompoundTag(Tinkers.TAGS).copy();
        tags.removeTag("ToRemove");
        return tags;
    }

    private static List<Integer> materials(ItemStack tool) {
        var tags = tags(tool);
        return List.of(tags.getInteger("Head"), tags.getInteger("Handle"), tags.getInteger("Accessory"), tags.getInteger("Extra"));
    }

    private void compare(String what, Object how, ItemStack said, ItemStack real) {
        count(what);
        if (said == null ? real == null : real != null && said.getItem() == real.getItem() && tags(said).equals(tags(real))) return;
        if (wrong.size() < 10) wrong.add(what + " " + how + ": said " + (said == null ? "no" : tags(said)) + ", the forge made " + (real == null ? "nothing" : tags(real)));
    }

    private JsonArray parts(ToolCore tool) throws Api.Refused {
        if (!parts.containsKey(tool)) {
            var asked = new JsonObject();
            asked.addProperty("tool", net.minecraft.item.Item.itemRegistry.getNameForObject(tool));
            parts.put(tool, new JsonParser().parse(GSON.toJson(Tinkers.parts(asked))).getAsJsonObject().getAsJsonArray("parts"));
        }
        return parts.get(tool);
    }

    private String part(ToolCore tool, String role) throws Api.Refused {
        var fitting = new ArrayList<String>();
        for (JsonElement each : parts(tool)) if (GSON.toJson(each.getAsJsonObject().get("roles")).contains('"' + role + '"')) fitting.add(each.getAsJsonObject().get("key").getAsString());
        return fitting.get(random.nextInt(fitting.size()));
    }

    private static ItemStack stack(String key) {
        ItemStack plain = Stacks.stack(key);
        return Tinkers.part(plain.getItem(), plain.getItemDamage());
    }

    /** The assistant's answer, or null when it says the game refuses. */
    private ItemStack said(JsonObject wanted, ItemStack tool) {
        try {
            return Tinkers.made(wanted, tool == null ? Map.of() : Map.of(0, tool), options, new ArrayList<>());
        } catch (Api.Refused refused) {
            return null;
        }
    }

    /** One tool, from its parts through some levels, new parts and modifiers. */
    private void life() throws Api.Refused {
        var kinds = Tinkers.tools().stream().filter(each -> {
            var traits = List.of(each.getTraits());
            return !traits.contains("ammo") && !traits.contains("bow") && !traits.contains("windup");
        }).toList();
        ToolCore kind = kinds.get(random.nextInt(kinds.size()));
        var roles = new ArrayList<String>();
        for (String role : Tinkers.ROLES) if (GSON.toJson(parts(kind)).contains('"' + role + '"')) roles.add(role);

        var build = new JsonArray();
        var in = new ItemStack[roles.size()];
        for (int i = 0; i < in.length; i++) {
            String key = part(kind, roles.get(i));
            build.add(new com.google.gson.JsonPrimitive(key));
            in[i] = stack(key);
        }
        var wanted = new JsonObject();
        wanted.add("build", build);
        Made made = forge(in);
        compare("builds", build, said(wanted, null), made == null ? null : made.tool);
        if (made == null) return;

        ItemStack tool = made.tool;
        for (int turn = 0; turn < 6 && tool.getItem() == kind; turn++) {
            if (random.nextInt(3) == 0) tool = swap(kind, roles, tool);
            else tool = modify(tool);
            level(tool);
        }
    }

    /** Through the game's own code for it, for as many levels as it takes. The numbers up to the next slot have to match. */
    private void level(ItemStack tool) {
        NBTTagCompound tags = tool.getTagCompound().getCompoundTag(Tinkers.TAGS);
        if (!LevelingLogic.hasXp(tags)) return;
        Map<String, Object> before = Tinkers.stats(tool);
        if (before.containsKey("slotXp") && random.nextInt(3) == 0) {
            int slots = tags.getInteger("Modifiers");
            // Boosting changes the mining level, and with it what the next levels need, so this is without it.
            boolean waits = before.containsKey("boostXp");
            long needs = (Long) before.get("slotXp");
            for (long given = 0, step; !waits && given < needs; given += step) {
                if (tags.getInteger("Modifiers") != slots) wrong.add("The slot came after " + given + " XP, not " + needs);
                step = Math.max(1, Math.min(needs - given, LevelingLogic.getRequiredXp(tool, tags) - LevelingLogic.getXp(tags)));
                LevelingLogic.addXP(tool, player, step);
            }
            if (!waits) {
                count("levels up to a slot");
                if (tags.getInteger("Modifiers") != slots + 1 && wrong.size() < 10) wrong.add("No slot after " + needs + " XP: " + before + " -> " + Tinkers.stats(tool));
            }
        }
        LevelingLogic.addXP(tool, player, random.nextInt(LevelingLogic.getRequiredXp(tool, tags) + 1));
        if (random.nextInt(4) == 0) tags.setInteger("Modifiers", tags.getInteger("Modifiers") + 1);
        if (random.nextInt(4) == 0) tags.setInteger("Damage", random.nextInt(Math.max(1, tags.getInteger("TotalDurability") - 1)));
    }

    private ItemStack swap(ToolCore kind, List<String> roles, ItemStack tool) throws Api.Refused {
        String role = roles.get(random.nextInt(roles.size())), key = part(kind, role);
        var swap = new JsonObject();
        swap.addProperty(role, key);
        var wanted = new JsonObject();
        wanted.addProperty("tool", "slot:0");
        wanted.add("swap", swap);
        ItemStack said = said(wanted, tool);

        ItemStack part = stack(key);
        if (tool.getTagCompound().getCompoundTag(Tinkers.TAGS).getInteger("Damage") > 0) {
            count("worn ones refused");
            Made refused = forge(tool, part);
            // A part of its own material repairs it, which is something else.
            if (refused != null && !materials(refused.tool).equals(materials(tool)) && wrong.size() < 10) wrong.add("The forge swapped a part of a worn tool: " + key);
            tool = tool.copy();
            tool.getTagCompound().getCompoundTag(Tinkers.TAGS).setInteger("Damage", 0);
        }
        // Whichever slot of the forge changes this role.
        String tag = Character.toUpperCase(role.charAt(0)) + role.substring(1);
        int id = part.getItemDamage();
        ItemStack real = null;
        for (int slot = 0; slot < 3; slot++) {
            var in = new ItemStack[4];
            in[0] = tool;
            in[slot + 1] = part;
            Made made = forge(in);
            if (made == null) continue;
            NBTTagCompound now = tags(made.tool), before = tags(tool);
            if (now.getInteger(tag) == id && before.getInteger(tag) != id) {
                real = made.tool;
                break;
            }
        }
        compare(real == null ? "swaps refused" : "swaps", role + " " + key + " on " + tags(tool), said, real);
        return real == null ? tool : real;
    }

    /** With stacks of 64 at most, as in the game, until the slot is full. */
    private ItemStack modify(ItemStack tool) throws Api.Refused {
        Tinkers.Option option = options.get(random.nextInt(options.size()));
        var add = new JsonArray();
        add.add(new com.google.gson.JsonPrimitive(option.id()));
        var wanted = new JsonObject();
        wanted.addProperty("tool", "slot:0");
        wanted.add("add", add);
        var added = new ArrayList<Object>();
        ItemStack said = null;
        try {
            said = Tinkers.made(wanted, Map.of(0, tool), options, added);
        } catch (Api.Refused refused) {
            // The forge has to refuse it as well.
        }
        if (option.items().length > 3) return tool;
        var in = new ItemStack[4];
        in[0] = tool;
        if (said == null) {
            for (int i = 0; i < option.items().length; i++) (in[i + 1] = option.items()[i].copy()).stackSize = 1;
            Made real = forge(in);
            // A block of redstone with room for less: the forge takes nothing, and gives back the same tool.
            boolean same = real != null && real.used[1] == 0 && tags(real.tool).equals(tags(tool));
            compare("modifiers refused", option.id(), null, real == null || same ? null : real.tool);
            return tool;
        }
        var items = new JsonParser().parse(GSON.toJson(added.get(0))).getAsJsonObject().getAsJsonArray("items");
        int left = items.get(0).getAsJsonObject().get("count").getAsInt();
        ItemStack real = tool;
        for (int round = 0; left > 0 && round < 20; round++) {
            in = new ItemStack[4];
            in[0] = real;
            for (int i = 0; i < option.items().length; i++) (in[i + 1] = option.items()[i].copy()).stackSize = Math.min(64, left);
            Made made = forge(in);
            if (made == null) break;
            real = made.tool;
            left -= made.used[1];
        }
        if (left != 0 && wrong.size() < 10) wrong.add("It took " + left + " less than said of " + option.id());
        // Quartz also repairs a tool of quartz, a bit more in two goes than in one.
        for (String repair : new String[] {"Damage", "RepairCount"}) for (ItemStack each : new ItemStack[] {said, real}) each.getTagCompound().getCompoundTag(Tinkers.TAGS).removeTag(repair);
        compare("modifiers", option.id() + " on " + tags(tool), said, real);
        real.getTagCompound().getCompoundTag(Tinkers.TAGS).setInteger("Damage", 0);
        return real;
    }
}
