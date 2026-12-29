package dev.gtnhassistant.client;

import com.google.gson.JsonArray;
import com.google.gson.JsonElement;
import com.google.gson.JsonObject;
import com.gtnewhorizon.gtnhlib.util.data.ImmutableBlockMeta;
import com.sinthoras.visualprospecting.database.ClientCache;
import com.sinthoras.visualprospecting.database.DimensionNameResolver;
import com.sinthoras.visualprospecting.database.OreVeinPosition;
import com.sinthoras.visualprospecting.database.WorldCache;
import com.sinthoras.visualprospecting.database.veintypes.VeinType;
import cpw.mods.fml.relauncher.ReflectionHelper;
import dev.gtnhassistant.Api;
import dev.gtnhassistant.Stacks;
import gregtech.api.enums.OreMixes;
import gregtech.api.enums.StoneType;
import gregtech.api.interfaces.IOreMaterial;
import gregtech.common.OreMixBuilder;
import gregtech.common.ores.OreInfo;
import gregtech.common.ores.OreManager;
import java.io.File;
import java.util.ArrayList;
import java.util.LinkedHashMap;
import java.util.LinkedHashSet;
import java.util.List;
import java.util.Map;
import java.util.Set;
import net.minecraft.block.Block;
import net.minecraft.block.BlockFalling;
import net.minecraft.block.material.Material;
import net.minecraft.client.Minecraft;
import net.minecraft.item.Item;
import net.minecraft.item.ItemStack;

/**
 * The ore veins on the player's own VisualProspecting map, and what the game knows about their ores. The server's list
 * isn't used: it has the veins nobody has found yet. Only loaded when the pack has VisualProspecting.
 */
final class Veins {
    private Veins() {}

    static Object found() throws Api.Refused {
        inWorld();
        var veins = new ArrayList<Object>();
        var types = new LinkedHashSet<String>();
        var dimensions = new LinkedHashMap<Integer, String>();
        for (OreVeinPosition vein : ClientCache.instance.getAllOreVeins()) {
            if (vein.veinType == VeinType.NO_VEIN) continue;
            veins.add(Map.of(
                    "dimension",
                    vein.dimensionId,
                    "chunk",
                    List.of(vein.chunkX, vein.chunkZ),
                    "type",
                    vein.veinType.name,
                    "depleted",
                    vein.isDepleted()));
            types.add(vein.veinType.name);
            dimensions.computeIfAbsent(vein.dimensionId, DimensionNameResolver::resolve);
        }
        var materials = new LinkedHashMap<String, Object>();
        var out = new LinkedHashMap<String, Object>();
        out.put("world", world());
        out.put("veins", veins);
        out.put("types", types(types, materials));
        out.put("materials", materials);
        out.put("dimensions", dimensions);
        return out;
    }

    /** VisualProspecting's ID for the world. It's the name of the folder it keeps this world's veins in. */
    private static String world() {
        File folder = ReflectionHelper.getPrivateValue(WorldCache.class, ClientCache.instance, "worldCache");
        return folder == null ? "" : folder.getName();
    }

    /** What the world generator goes by for each of these veins. Their ores go in {@code materials}. */
    private static Map<String, Object> types(Set<String> wanted, Map<String, Object> materials) {
        var out = new LinkedHashMap<String, Object>();
        for (OreMixes each : OreMixes.values()) {
            OreMixBuilder mix = each.oreMixBuilder;
            if (!wanted.contains(mix.oreMixName)) continue;
            var heights = new LinkedHashSet<List<Integer>>();
            heights.add(List.of(mix.minY, mix.maxY));
            for (var pair : mix.dimVeinHeights.values())
                heights.add(List.of((int) pair.leftShort(), (int) pair.rightShort()));
            var ores = new ArrayList<String>();
            // In the order that WorldgenGTOreLayer's arguments have.
            for (IOreMaterial ore : List.of(mix.primary, mix.secondary, mix.between, mix.sporadic)) {
                ores.add(ore.getInternalName());
                materials.computeIfAbsent(ore.getInternalName(), name -> material(ore));
            }
            var type = new LinkedHashMap<String, Object>();
            type.put("name", Stacks.plain(mix.getLocalizedName()));
            type.put("size", mix.size);
            type.put("density", mix.density);
            type.put("heights", heights);
            type.put("ores", ores);
            type.put("main", mix.representative.getInternalName());
            materials.computeIfAbsent(mix.representative.getInternalName(), name -> material(mix.representative));
            out.put(mix.oreMixName, type);
        }
        return out;
    }

    /** An ore, with the blocks it can be in the ground: one for each kind of stone around it. */
    private static Object material(IOreMaterial ore) {
        var blocks = new LinkedHashSet<String>();
        ItemStack shown = null;
        try (OreInfo<IOreMaterial> info = OreInfo.getNewInfo()) {
            info.material = ore;
            for (StoneType stone : StoneType.STONE_TYPES) {
                info.stoneType = stone;
                info.isSmall = false;
                info.isNatural = false;
                ItemStack stack = OreManager.getStack(info, 1);
                if (shown == null && Stacks.isReal(stack)) shown = stack;
                info.isNatural = true;
                var adapter = OreManager.getAdapter(info);
                ImmutableBlockMeta block = adapter == null ? null : adapter.getBlock(info);
                if (block != null) blocks.add(key(block));
            }
        }
        var out = new LinkedHashMap<String, Object>();
        out.put("id", ore.getId());
        out.put("name", shown == null ? Stacks.plain(ore.getLocalizedName()) : Stacks.name(shown));
        if (shown != null) out.put("item", Stacks.key(shown));
        out.put("blocks", blocks);
        return out;
    }

    private static String key(ImmutableBlockMeta block) {
        return Block.blockRegistry.getNameForObject(block.getBlock()) + "@" + block.getBlockMeta();
    }

    /**
     * {@code {"veins": [[dimension, chunkX, chunkZ]], "depleted"}}: does what the key on VisualProspecting's own map
     * does, which also tells the server and the player's team. Either all of them are on the map, or nothing changes.
     */
    static Object mark(JsonObject request) throws Api.Refused {
        inWorld();
        boolean depleted = request.get("depleted").getAsBoolean();
        var veins = new ArrayList<OreVeinPosition>();
        for (JsonElement each : request.getAsJsonArray("veins")) {
            JsonArray at = each.getAsJsonArray();
            OreVeinPosition vein = ClientCache.instance.getOreVein(
                    at.get(0).getAsInt(), at.get(1).getAsInt(), at.get(2).getAsInt());
            if (vein.veinType == VeinType.NO_VEIN)
                throw new Api.Refused(
                        404,
                        "There's no vein on the map at chunk " + at.get(1) + ", " + at.get(2) + " in dimension "
                                + at.get(0) + ". Nothing was marked");
            if (!veins.contains(vein)) veins.add(vein);
        }
        int changed = 0;
        for (OreVeinPosition vein : veins) {
            if (vein.isDepleted() == depleted) continue;
            ClientCache.instance.toggleOreVein(vein.dimensionId, vein.chunkX, vein.chunkZ);
            changed++;
        }
        // VisualProspecting only does this when the player leaves, so a crash would lose the marks.
        if (changed > 0) ClientCache.instance.saveVeinCache();
        return Map.of("changed", changed);
    }

    /**
     * {@code {"blocks": [name@meta]}}: what each is called and what it's like to dig through. Ores only generate in
     * {@code stone}, and {@code cobble} is what GregTech's miners leave where an ore was.
     */
    static Object blocks(JsonObject request) {
        var out = new LinkedHashMap<String, Object>();
        for (JsonElement each : request.getAsJsonArray("blocks")) {
            String key = each.getAsString();
            int at = key.lastIndexOf('@');
            var block = (Block) Block.blockRegistry.getObject(key.substring(0, at));
            if (block != null) out.put(key, block(block, Integer.parseInt(key.substring(at + 1))));
        }
        return Map.of("blocks", out);
    }

    private static Object block(Block block, int meta) {
        var out = new LinkedHashMap<String, Object>();
        Item item = Item.getItemFromBlock(block);
        if (item == null) out.put("name", Stacks.plain(block.getLocalizedName()));
        else {
            // The meta of a block without subtypes is something like the way it's turned.
            var stack = new ItemStack(item, 1, item.getHasSubtypes() ? meta : 0);
            out.put("name", Stacks.name(stack));
            out.put("item", Stacks.key(stack));
        }
        // The field, since the method wants a block that's really in the world.
        float hardness = ReflectionHelper.getPrivateValue(Block.class, block, "blockHardness", "field_149782_v");
        out.put("hardness", hardness);
        Material material = block.getMaterial();
        if (material == Material.air) out.put("kind", "air");
        else if (material == Material.lava) out.put("kind", "lava");
        else if (material == Material.water) out.put("kind", "water");
        else if (material.isLiquid()) out.put("kind", "fluid");
        else if (StoneType.findStoneType(block, meta) != null) out.put("kind", "stone");
        else if (isCobble(block, meta)) out.put("kind", "cobble");
        else if (block instanceof BlockFalling) out.put("kind", "falling");
        return out;
    }

    private static boolean isCobble(Block block, int meta) {
        for (StoneType stone : StoneType.STONE_TYPES) {
            ImmutableBlockMeta cobble = stone.getCobblestone();
            if (cobble != null && cobble.getBlock() == block && cobble.getBlockMeta() == meta) return true;
        }
        return false;
    }

    private static void inWorld() throws Api.Refused {
        if (Minecraft.getMinecraft().theWorld == null)
            throw new Api.Refused(
                    409, "The player isn't in a world, and their ore veins are only there while they play");
    }
}
