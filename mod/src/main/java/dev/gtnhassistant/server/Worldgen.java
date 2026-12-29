package dev.gtnhassistant.server;

import com.sinthoras.visualprospecting.database.DimensionNameResolver;
import cpw.mods.fml.common.Loader;
import dev.gtnhassistant.Stacks;
import galacticgreg.api.ModDimensionDef;
import galacticgreg.api.enums.DimensionDef;
import gregtech.api.enums.OreMixes;
import gregtech.api.enums.StoneType;
import gregtech.api.interfaces.IOreMaterial;
import gregtech.common.WorldgenGTOreLayer;
import gregtech.common.WorldgenGTOreSmallPieces;
import gregtech.common.ores.OreInfo;
import gregtech.common.ores.OreManager;
import gtneioreplugin.util.DimensionHelper;
import gtneioreplugin.util.GT5UndergroundFluidHelper;
import java.util.ArrayList;
import java.util.Arrays;
import java.util.HashMap;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Locale;
import java.util.Map;
import java.util.Set;
import java.util.TreeMap;
import net.minecraft.entity.EntityList;
import net.minecraft.entity.EnumCreatureType;
import net.minecraft.item.Item;
import net.minecraft.item.ItemStack;
import net.minecraft.util.StatCollector;
import net.minecraft.world.biome.BiomeGenBase;
import net.minecraftforge.common.BiomeDictionary;
import net.minecraftforge.common.DimensionManager;
import net.minecraftforge.fluids.FluidRegistry;
import net.minecraftforge.fluids.FluidStack;

/**
 * What can generate on each planet: ore veins, small ores and underground fluids. It's what the generator picks from, so
 * it says nothing about where any of it is in this world. Planets go by the name their world has, such as {@code moon}.
 * The biomes are here too.
 */
final class Worldgen {
    private Worldgen() {}

    static Object all() {
        var planets = new LinkedHashMap<String, Object>();
        var ids = ids();
        for (var each : DimensionHelper.getAllDim()) {
            var planet = new LinkedHashMap<String, Object>();
            planet.put("name", planetName(each));
            planet.put("short", each.abbr());
            planet.put(
                    "tier",
                    Integer.parseInt(each.tierKey().substring(each.tierKey().lastIndexOf('.') + 1)));
            // The outer islands of the End have a list of their own.
            boolean outer = each.internalName().equals(DimensionDef.DimNames.ENDASTEROID);
            planet.put("ids", ids.getOrDefault(outer ? DimensionDef.DimNames.THE_END : each.internalName(), List.of()));
            ModDimensionDef def = DimensionDef.getDefByName(each.internalName());
            if (def != null) {
                planet.put("veinChance", def.getOreVeinChance());
                if (def.generatesAsteroids()) planet.put("asteroids", true);
                if (!def.respectsOreVeinHeights()) planet.put("anyHeight", true);
            }
            planets.put(each.internalName(), planet);
        }
        var materials = new TreeMap<String, Object>();
        var out = new LinkedHashMap<String, Object>();
        out.put("planets", planets);
        out.put("veins", veins(planets.keySet(), materials));
        out.put("small", small(planets.keySet(), materials));
        out.put("materials", materials);
        out.put("fluids", fluids());
        return out;
    }

    private static String planetName(DimensionHelper.Dimension planet) {
        String key = DimensionHelper.getDimUnlocalizedName(planet.internalName());
        String name = Stacks.plain(StatCollector.translateToLocal(key));
        return name.equals(key) ? planet.trimmedName() : name;
    }

    /** The dimension IDs with each name. A planet can have none, when its mod is there but turned off. */
    private static Map<String, List<Integer>> ids() {
        var out = new HashMap<String, List<Integer>>();
        if (!Loader.isModLoaded("visualprospecting")) return out;
        for (int id : DimensionManager.getStaticDimensionIDs())
            out.computeIfAbsent(DimensionNameResolver.resolve(id), name -> new ArrayList<>())
                    .add(id);
        return out;
    }

    private static List<Object> veins(Set<String> planets, Map<String, Object> materials) {
        var names = new HashMap<String, String>();
        for (OreMixes mix : OreMixes.values())
            names.put(mix.oreMixBuilder.oreMixName, Stacks.plain(mix.oreMixBuilder.getLocalizedName()));
        var out = new ArrayList<Object>();
        // Only the ones the config leaves on.
        for (WorldgenGTOreLayer vein : WorldgenGTOreLayer.sList) {
            var heights = new TreeMap<String, List<Integer>>();
            for (String planet : vein.getAllowedDimensions())
                if (planets.contains(planet)) heights.put(planet, List.of(vein.getMinY(planet), vein.getMaxY(planet)));
            var each = new LinkedHashMap<String, Object>();
            each.put("id", vein.mWorldGenName);
            each.put("name", names.getOrDefault(vein.mWorldGenName, vein.mWorldGenName));
            // Primary, secondary, in-between, sporadic.
            each.put(
                    "ores",
                    List.of(
                            ore(vein.mPrimary, materials),
                            ore(vein.mSecondary, materials),
                            ore(vein.mBetween, materials),
                            ore(vein.mSporadic, materials)));
            each.put("weight", vein.mWeight);
            each.put("size", vein.mSize);
            each.put("density", vein.mDensity);
            each.put("planets", heights);
            out.add(each);
        }
        return out;
    }

    private static List<Object> small(Set<String> planets, Map<String, Object> materials) {
        var out = new ArrayList<Object>();
        for (WorldgenGTOreSmallPieces small : WorldgenGTOreSmallPieces.sList) {
            out.add(Map.of(
                    "ore", ore(small.getMaterial(), materials),
                    "height", List.of((int) small.mMinY, (int) small.mMaxY),
                    "perChunk", (int) small.mAmount,
                    "planets",
                            small.getAllowedDimensions().stream()
                                    .filter(planets::contains)
                                    .sorted()
                                    .toList()));
        }
        return out;
    }

    /** The ore's own name. What it's called as an item goes in {@code materials}. */
    private static String ore(IOreMaterial ore, Map<String, Object> materials) {
        materials.computeIfAbsent(ore.getInternalName(), missing -> {
            try (OreInfo<IOreMaterial> info = OreInfo.getNewInfo()) {
                info.material = ore;
                for (StoneType stone : StoneType.STONE_TYPES) {
                    info.stoneType = stone;
                    ItemStack stack = OreManager.getStack(info, 1);
                    if (Stacks.isReal(stack)) return Map.of("name", Stacks.name(stack), "item", Stacks.key(stack));
                }
            }
            return Map.of("name", Stacks.plain(ore.getLocalizedName()));
        });
        return ore.getInternalName();
    }

    /** {@code chance} is out of 10000, and the amounts are what a field starts with. */
    private static Map<String, Object> fluids() {
        var out = new TreeMap<String, Object>();
        GT5UndergroundFluidHelper.getAllEntries().forEach((name, places) -> {
            var planets = new LinkedHashMap<String, Object>();
            for (var place : places)
                planets.put(
                        DimensionHelper.getFullName(place.dimension),
                        Map.of("chance", place.chance, "amount", List.of(place.minAmount, place.maxAmount)));
            var fluid = FluidRegistry.getFluid(name);
            out.put(
                    name,
                    Map.of(
                            "name",
                            fluid == null ? name : Stacks.plain(fluid.getLocalizedName(new FluidStack(fluid, 1000))),
                            "planets",
                            planets));
        });
        return out;
    }

    /** Every biome, by the number the save has for it. */
    static Object biomes() {
        var out = new TreeMap<Integer, Object>();
        // Slots nobody took hold another slot's biome, so a biome's own number counts and not the slot's.
        for (BiomeGenBase biome : BiomeGenBase.getBiomeGenArray())
            if (biome != null) out.computeIfAbsent(biome.biomeID, id -> biome(biome));
        return Map.of("biomes", out);
    }

    private static Object biome(BiomeGenBase biome) {
        var out = new LinkedHashMap<String, Object>();
        out.put(
                "name",
                biome.biomeName == null
                        ? "Biome " + biome.biomeID
                        : Stacks.plain(biome.biomeName).strip());
        out.put("temperature", biome.temperature);
        out.put("rainfall", biome.rainfall);
        out.put("weather", biome.getEnableSnow() ? "snow" : biome.canSpawnLightningBolt() ? "rain" : "none");
        out.put(
                "types",
                Arrays.stream(BiomeDictionary.getTypesForBiome(biome))
                        .map(type -> type.name().toLowerCase(Locale.ROOT))
                        .sorted()
                        .toList());
        if (biome.topBlock != null) {
            var item = Item.getItemFromBlock(biome.topBlock);
            out.put(
                    "ground",
                    item == null
                            ? Stacks.plain(biome.topBlock.getLocalizedName())
                            : Stacks.name(new ItemStack(item, 1, biome.topBlock.damageDropped(biome.field_150604_aj))));
        }
        var mobs = new LinkedHashMap<String, Object>();
        for (EnumCreatureType kind : EnumCreatureType.values()) {
            // Several mods can add the same one.
            var weights = new LinkedHashMap<String, Integer>();
            List<?> list = biome.getSpawnableList(kind);
            if (list != null)
                for (Object each : list)
                    if (each instanceof BiomeGenBase.SpawnListEntry entry && entry.itemWeight > 0)
                        weights.merge(mob(entry.entityClass), entry.itemWeight, Integer::sum);
            if (!weights.isEmpty()) mobs.put(kind.name(), weights);
        }
        out.put("mobs", mobs);
        return out;
    }

    private static String mob(Class<?> kind) {
        var id = (String) EntityList.classToStringMapping.get(kind);
        if (id == null) return kind.getSimpleName();
        String key = "entity." + id + ".name";
        String name = Stacks.plain(StatCollector.translateToLocal(key));
        return name.equals(key) ? id : name;
    }
}
