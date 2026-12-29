package dev.gtnhassistant.server;

import com.google.gson.JsonObject;
import com.gtnewhorizon.structurelib.ChannelDescription;
import com.gtnewhorizon.structurelib.alignment.constructable.ChannelDataAccessor;
import com.gtnewhorizon.structurelib.alignment.constructable.IConstructable;
import dev.gtnhassistant.Api;
import dev.gtnhassistant.Stacks;
import gregtech.api.GregTechAPI;
import gregtech.api.enums.ItemList;
import gregtech.api.enums.Materials;
import gregtech.api.enums.VoidingMode;
import gregtech.api.interfaces.ICleanroom;
import gregtech.api.interfaces.ICleanroomReceiver;
import gregtech.api.interfaces.metatileentity.IMetaTileEntity;
import gregtech.api.interfaces.tileentity.IGregTechTileEntity;
import gregtech.api.metatileentity.implementations.MTEBasicGenerator;
import gregtech.api.metatileentity.implementations.MTEBasicMachine;
import gregtech.api.metatileentity.implementations.MTEHatch;
import gregtech.api.metatileentity.implementations.MTEHatchDynamo;
import gregtech.api.metatileentity.implementations.MTEHatchEnergy;
import gregtech.api.metatileentity.implementations.MTEHatchInput;
import gregtech.api.metatileentity.implementations.MTEHatchInputBus;
import gregtech.api.metatileentity.implementations.MTEHatchOutput;
import gregtech.api.metatileentity.implementations.MTEHatchOutputBus;
import gregtech.api.metatileentity.implementations.MTEHatchVoid;
import gregtech.api.metatileentity.implementations.MTEMultiBlockBase;
import gregtech.api.recipe.RecipeMap;
import gregtech.api.recipe.check.CheckRecipeResult;
import gregtech.api.recipe.maps.FuelFrontend;
import gregtech.api.structure.error.PositionedStructureError;
import gregtech.api.structure.error.StructureError;
import gregtech.api.util.ExoticEnergyInputHelper;
import gregtech.api.util.GTRecipe;
import gregtech.api.util.GTRecipeConstants;
import gregtech.api.util.GlassTier;
import gregtech.common.GTMockWorld;
import gregtech.common.tileentities.machines.MTEHatchInputME;
import gregtech.common.tileentities.machines.outputme.MTEHatchOutputME;
import gtPlusPlus.xmod.gregtech.api.metatileentity.implementations.MTEHatchSteamBusInput;
import gtPlusPlus.xmod.gregtech.api.metatileentity.implementations.base.MTEHatchCustomFluidBase;
import gtPlusPlus.xmod.gregtech.api.metatileentity.implementations.base.MTESteamMultiBlockBase;
import java.lang.reflect.Field;
import java.lang.reflect.Method;
import java.util.ArrayList;
import java.util.Arrays;
import java.util.Collection;
import java.util.Comparator;
import java.util.EnumMap;
import java.util.HashMap;
import java.util.HashSet;
import java.util.LinkedHashMap;
import java.util.LinkedHashSet;
import java.util.List;
import java.util.Locale;
import java.util.Map;
import java.util.Objects;
import java.util.Set;
import java.util.TreeMap;
import java.util.TreeSet;
import java.util.UUID;
import java.util.function.IntSupplier;
import net.minecraft.block.Block;
import net.minecraft.init.Items;
import net.minecraft.item.Item;
import net.minecraft.item.ItemStack;
import net.minecraft.nbt.NBTBase;
import net.minecraft.nbt.NBTTagCompound;
import net.minecraft.nbt.NBTTagList;
import net.minecraft.tileentity.TileEntity;
import net.minecraft.world.WorldServer;
import net.minecraftforge.common.DimensionManager;
import net.minecraftforge.common.util.ForgeDirection;
import net.minecraftforge.fluids.FluidStack;

/**
 * How fast a GregTech machine really runs a recipe, and on how much power. It puts a copy of the machine on a {@link
 * Bench}, gives it the recipe's inputs, and has the machine's own code start on them. So overclocks, parallels, coils and
 * whatever else a machine does are GregTech's own, and nothing in here knows about any one of them.
 *
 * <p>The machine is one in the world, or one that's described: its hatches, and the tiers of its blocks. Where those
 * hatches go is found by trying: a structure check says how far it got, and that's further with the right hatch.
 */
final class Trial {
    /** More of each input than any machine takes at once. */
    private static final int PLENTY = 1_000_000, MOST = 1_000_000_000;
    /** How often a recipe with chances runs at least, to see what it gives on average, and for how long it goes on. */
    private static final int ROLLS = 200, MOST_ROLLS = 5000;

    private static final long ROLLING = 40_000_000;
    /** The game stands still while this looks for places, in nanoseconds. */
    private static final long LONGEST = 1_500_000_000L;

    private static final List<ItemStack> HELPERS = new ArrayList<>();
    private static final UUID NOBODY = new UUID(0, 0);
    private static final List<ForgeDirection> OUT = List.of(
            ForgeDirection.NORTH,
            ForgeDirection.EAST,
            ForgeDirection.SOUTH,
            ForgeDirection.WEST,
            ForgeDirection.UP,
            ForgeDirection.DOWN);
    static final Bench.Spot MIDDLE = new Bench.Spot(0, 100, 0);
    /** MTEBasicMachine's own answers, which only its subclasses can name. */
    private static final int NO_RECIPE = 0, STARTED = 2;

    private static final Method USAGE = usage();
    private static final Hidden<List<StructureError>> ERRORS = new Hidden<>(MTEMultiBlockBase.class, "structureErrors");
    /** The limit from the machine's power panel, and whether there's none. */
    private static final Hidden<Integer> LIMIT = new Hidden<>(MTEMultiBlockBase.class, "powerPanelMaxParallel");

    private static final Hidden<Boolean> UNLIMITED = new Hidden<>(MTEMultiBlockBase.class, "alwaysMaxParallel");
    /** What a described machine did. The same ones get asked about again while a line is worked out. */
    private static final Map<String, Object> KNOWN = new LinkedHashMap<>(16, 0.75f, true) {
        @Override
        protected boolean removeEldestEntry(Map.Entry<String, Object> eldest) {
            return size() > 300;
        }
    };

    private final Recipes.Source source;
    private final GTRecipe recipe;
    private final Bench bench;
    private final Map<String, Object> out = new LinkedHashMap<>();
    /** Hatches that nobody asked for. */
    private final Map<String, Integer> added = new TreeMap<>();

    private final long started = System.nanoTime();
    private int checks;
    /** For a {@link Generator}: the most EU it made in a tick, the fluids it asked for, and whether it blew up. */
    private long peak;

    private Set<String> wanted = Set.of();
    private boolean exploded;

    /** @param source null for a generator, which gets a fuel */
    private Trial(Recipes.Source source, Bench bench) {
        this.source = source;
        this.recipe = source == null ? null : source.recipe();
        this.bench = bench;
    }

    /**
     * {@code {"recipe"}} with {@code "position"} and {@code "dimension"} for a machine in the world, or {@code
     * "machine"} with {@code "hatches": [{"item", "count"}]}, {@code "blocks": [item]} for its coils, glass and other
     * tiered blocks, {@code "size"} for one that can be longer or taller, {@code "holds"} for what's in the controller,
     * and {@code "parallel"} for its limit. With {@code "model"}, the answer has its blocks as a structure GuideNH reads.
     *
     * <p>A generator or a boiler has {@code "burns": {"item", "perSecond"}} instead of a recipe, {@code "with"} for a
     * list of what else it gets, and {@code "rotor": {"size", "material"}} for a turbine.
     */
    static Object run(JsonObject request, Recipes recipes) throws Exception {
        if (request.has("position") || request.has("model")) return of(request, recipes).out;
        Object known = KNOWN.get(request.toString());
        if (known == null) KNOWN.put(request.toString(), known = of(request, recipes).out);
        return known;
    }

    static void clear() {
        KNOWN.clear();
    }

    static Trial of(JsonObject request, Recipes recipes) throws Exception {
        if (request.has("burns")) return Generator.trial(request);
        String id = ServerHalf.text(request, "recipe");
        var source = recipes.source(id);
        if (source == null) throw new Api.Refused(404, "There's no GregTech recipe " + id);
        if (source.map().getFrontend() instanceof FuelFrontend)
            throw new Api.Refused(422, "That recipe is a fuel. Give the fuel in burns instead of a recipe");
        return once(request, source);
    }

    /** A generator, just as it's asked for. */
    static Trial once(JsonObject request) throws Exception {
        return once(request, null);
    }

    private static Trial once(JsonObject request, Recipes.Source source) throws Exception {
        Trial trial;
        IGregTechTileEntity base;
        if (request.has("position")) {
            var at = request.getAsJsonArray("position");
            int[] spot = {at.get(0).getAsInt(), at.get(1).getAsInt(), at.get(2).getAsInt()};
            int dimension = request.has("dimension") ? request.get("dimension").getAsInt() : 0;
            WorldServer real = DimensionManager.getWorld(dimension);
            if (real == null || !real.getChunkProvider().chunkExists(spot[0] >> 4, spot[2] >> 4))
                throw new Api.Refused(
                        409, "That place isn't loaded, so there's nothing to copy. Somebody has to be near it");
            trial = new Trial(source, new Bench(real));
            if (!(trial.bench.getTileEntity(spot[0], spot[1], spot[2]) instanceof IGregTechTileEntity tile)
                    || tile.getMetaTileEntity() == null)
                throw new Api.Refused(404, "There's no GregTech machine at " + at);
            base = tile;
        } else {
            trial = new Trial(source, new Bench(null));
            base = trial.build(request);
        }
        var kind = base.getMetaTileEntity();
        trial.out.put("machine", Stacks.key(kind.getStackForm(1)));
        trial.out.put("name", Stacks.name(kind.getStackForm(1)));
        if (kind instanceof MTEMultiBlockBase multi) trial.multi(multi, base, request);
        else if (source == null) {
            if (!(kind instanceof MTEBasicGenerator))
                throw new Api.Refused(
                        422,
                        Stacks.name(kind.getStackForm(1)) + " isn't one of GregTech's generators or large boilers");
            if (request.has("model")) trial.model(Set.of(), base);
            Generator.run(trial, base, request);
        } else if (kind instanceof MTEBasicMachine single) {
            if (request.has("model")) trial.model(Set.of(), base);
            trial.single(single);
        } else
            throw new Api.Refused(
                    422,
                    Stacks.name(kind.getStackForm(1))
                            + " isn't a machine that this can try. It does single-block machines and multiblocks that run recipes"
                            + (kind instanceof MTEBasicGenerator
                                    ? ". For a generator, give what it burns instead of a recipe"
                                    : ""));
        trial.out.put("checks", trial.checks);
        trial.out.put("millis", (System.nanoTime() - trial.started) / 1_000_000);
        return trial;
    }

    Bench bench() {
        return bench;
    }

    Map<String, Object> out() {
        return out;
    }

    void generated(long peak, Set<String> wanted, boolean exploded) {
        this.peak = peak;
        this.wanted = wanted;
        this.exploded = exploded;
    }

    long peak() {
        return peak;
    }

    Set<String> wanted() {
        return wanted;
    }

    boolean exploded() {
        return exploded;
    }

    // Building

    static ItemStack machine(String key) throws Api.Refused {
        ItemStack stack = Stacks.stack(key);
        if (stack == null || stack.getItem() != ItemList.Hatch_Input_LV.get(1).getItem() || kind(stack) == null)
            throw new Api.Refused(422, key + " isn't a GregTech machine or hatch");
        return stack;
    }

    static IMetaTileEntity kind(ItemStack stack) {
        int id = stack.getItemDamage();
        return id > 0 && id < GregTechAPI.METATILEENTITIES.length ? GregTechAPI.METATILEENTITIES[id] : null;
    }

    IGregTechTileEntity place(Bench.Spot at, ItemStack stack) {
        bench.setBlock(
                at.x(), at.y(), at.z(), GregTechAPI.sBlockMachines, kind(stack).getTileEntityBaseType(), 2);
        var tile = (IGregTechTileEntity) bench.getTileEntity(at.x(), at.y(), at.z());
        tile.setInitialValuesAsNBT(stack.getTagCompound(), (short) stack.getItemDamage());
        // Some hatches look up what their owner prefers.
        tile.setOwnerUuid(NOBODY);
        tile.setOwnerName("Nobody");
        tile.getMetaTileEntity().initDefaultModes(stack.getTagCompound());
        return tile;
    }

    private IGregTechTileEntity build(JsonObject request) throws Api.Refused {
        ItemStack stack = machine(ServerHalf.text(request, "machine"));
        var base = place(MIDDLE, stack);
        for (ForgeDirection side :
                new ForgeDirection[] {ForgeDirection.NORTH, ForgeDirection.UP, ForgeDirection.DOWN}) {
            if (!base.getMetaTileEntity().isFacingValid(side)) continue;
            base.setFrontFacing(side);
            break;
        }
        return base;
    }

    /** What StructureLib reads the tiers from. It's an item in the player's hand in the game. */
    private ItemStack trigger(JsonObject request, List<ItemStack> hatches) throws Api.Refused {
        int size = request.has("size") ? Math.clamp(request.get("size").getAsInt(), 1, 256) : 1;
        var trigger = new ItemStack(Items.stick, Math.min(size, 64));
        // Glass only has to keep up with the energy hatches, and a tower needs a layer for each fluid.
        int best = 4;
        for (ItemStack each : hatches) if (kind(each) instanceof MTEHatch hatch) best = Math.max(best, hatch.mTier);
        ChannelDataAccessor.setChannelData(trigger, "glass", Math.min(best - 2, GlassTier.getMaxTierIndex()));
        ChannelDataAccessor.setChannelData(
                trigger,
                "height",
                request.has("size") ? size : Math.max(3, recipe == null ? 0 : recipe.mFluidOutputs.length + 1));
        if (request.has("size")) ChannelDataAccessor.setChannelData(trigger, "length", size);
        if (request.has("blocks"))
            for (var each : request.getAsJsonArray("blocks")) {
                ItemStack block = Stacks.stack(each.getAsString());
                var channels =
                        block == null ? List.<Map.Entry<String, Integer>>of() : ChannelDescription.iterate(block);
                if (channels.isEmpty())
                    throw new Api.Refused(
                            422, each.getAsString() + " isn't a block that comes in tiers, such as a coil or glass");
                for (var channel : channels)
                    ChannelDataAccessor.setChannelData(trigger, channel.getKey(), channel.getValue());
            }
        return trigger;
    }

    private boolean check(MTEMultiBlockBase multi, IGregTechTileEntity base) {
        checks++;
        bench.forget();
        multi.checkStructure(true, base);
        return multi.mMachine;
    }

    private void construct(MTEMultiBlockBase multi, IGregTechTileEntity base, JsonObject request) throws Api.Refused {
        if (!(multi instanceof IConstructable structure))
            throw new Api.Refused(
                    422,
                    multi.getLocalName() + " can't be built by StructureLib, so only one in the world can be tried");
        var wanted = new ArrayList<ItemStack>();
        if (request.has("hatches"))
            for (var each : request.getAsJsonArray("hatches")) {
                ItemStack stack = machine(each.getAsJsonObject().get("item").getAsString());
                for (int i = each.getAsJsonObject().has("count")
                                ? each.getAsJsonObject().get("count").getAsInt()
                                : 1;
                        i > 0;
                        i--) wanted.add(stack);
            }
        if (wanted.size() > 200) throw new Api.Refused(422, "That's too many hatches");
        structure.construct(trigger(request, wanted), false);
        fillGaps(multi, base, wanted);
        // The rest replace casings.
        check(multi, base);
        int whole = bench.visits();
        var places = new ArrayList<Bench.Spot>();
        for (Bench.Spot each : bench.wanting()) if (!bench.isAirBlock(each.x(), each.y(), each.z())) places.add(each);
        // Any of them will do, so the ones that a picture from the northeast shows come first.
        var outside = new Outside(solid(bench.spots()));
        places.sort(Comparator.comparing(
                each -> !outside.isOpen(each, ForgeDirection.NORTH) && !outside.isOpen(each, ForgeDirection.EAST)));
        var left = new TreeMap<String, Integer>();
        for (ItemStack each : wanted)
            if (!isLate() && !fit(multi, base, each, places, whole)) left.merge(Stacks.name(each), 1, Integer::sum);
        for (boolean more = true; more && !multi.mMachine && !isLate(); ) {
            more = false;
            for (ItemStack each : helpers()) if (more = complete(multi, base, each, places, whole, true)) break;
            if (!more)
                for (ItemStack each : helpers()) if (more = complete(multi, base, each, places, whole, false)) break;
        }
        if (check(multi, base) && !(multi instanceof MTESteamMultiBlockBase)) serve(multi, base, places, request);
        faceOut();
        check(multi, base);
        if (!left.isEmpty()) out.put("noRoomFor", left);
        if (!added.isEmpty()) out.put("added", added);
        if (!multi.mMachine && isLate()) out.put("gaveUp", true);
    }

    /**
     * What it all goes in and out by, for whoever builds it: a hatch for each fluid, and a bus for the items. The
     * structure doesn't ask for them, so it's fine without where none fits.
     */
    private void serve(MTEMultiBlockBase multi, IGregTechTileEntity base, List<Bench.Spot> places, JsonObject request) {
        boolean takes = recipe == null
                ? !request.getAsJsonObject("burns").get("item").getAsString().startsWith("fluid:")
                : Arrays.stream(recipe.mInputs).anyMatch(Stacks::isReal);
        boolean gives = recipe != null && Arrays.stream(recipe.mOutputs).anyMatch(Stacks::isReal);
        int in = recipe == null ? Generator.fluids(request) : recipe.mFluidInputs.length;
        int back = recipe != null
                ? recipe.mFluidOutputs.length
                : request.has("fluidsOut") ? request.get("fluidsOut").getAsInt() : 0;
        if (multi.mDualInputHatches.isEmpty()) {
            serve(
                    multi,
                    base,
                    places,
                    ItemList.Hatch_Input_Bus_LV,
                    (takes ? 1 : 0) - placed(MTEHatchInputBus.class),
                    () -> multi.mInputBusses.size());
            serve(
                    multi,
                    base,
                    places,
                    holding(INPUT_HATCHES, recipe == null ? null : recipe.mFluidInputs),
                    in - placed(MTEHatchInput.class),
                    () -> multi.mInputHatches.size());
        }
        serve(
                multi,
                base,
                places,
                ItemList.Hatch_Output_Bus_LV,
                (gives ? 1 : 0) - placed(MTEHatchOutputBus.class),
                () -> multi.mOutputBusses.size());
        serve(
                multi,
                base,
                places,
                holding(OUTPUT_HATCHES, recipe == null ? null : recipe.mFluidOutputs),
                back - placed(MTEHatchOutput.class),
                () -> multi.mOutputHatches.size());
    }

    private static final ItemList[] INPUT_HATCHES = {
        ItemList.Hatch_Input_LV,
        ItemList.Hatch_Input_MV,
        ItemList.Hatch_Input_HV,
        ItemList.Hatch_Input_EV,
        ItemList.Hatch_Input_IV,
        ItemList.Hatch_Input_LuV,
        ItemList.Hatch_Input_ZPM,
        ItemList.Hatch_Input_UV
    };
    private static final ItemList[] OUTPUT_HATCHES = {
        ItemList.Hatch_Output_LV,
        ItemList.Hatch_Output_MV,
        ItemList.Hatch_Output_HV,
        ItemList.Hatch_Output_EV,
        ItemList.Hatch_Output_IV,
        ItemList.Hatch_Output_LuV,
        ItemList.Hatch_Output_ZPM,
        ItemList.Hatch_Output_UV
    };

    /** The smallest with room for the most there is of one fluid. A recipe doesn't start on half of what it takes. */
    private static ItemList holding(ItemList[] kinds, FluidStack[] fluids) {
        int most = fluids == null
                ? 0
                : Arrays.stream(fluids)
                        .filter(Objects::nonNull)
                        .mapToInt(each -> each.amount)
                        .max()
                        .orElse(0);
        for (ItemList each : kinds) if (((MTEHatch) kind(each.get(1))).getCapacity() >= most) return each;
        return kinds[kinds.length - 1];
    }

    /** What the hatches hold, since the trial itself runs on tanks without a bottom. */
    private void tanks(MTEMultiBlockBase multi) {
        var out = new LinkedHashMap<String, Object>();
        for (boolean isIn : new boolean[] {true, false}) {
            // Those that are linked to a network, or lead into something else, hold whatever that does.
            if (isIn && !multi.mDualInputHatches.isEmpty()) continue;
            var sizes = new ArrayList<Integer>();
            boolean isOpen = false;
            for (var each : bench.blocks.values())
                if (each.tile instanceof IGregTechTileEntity tile
                        && (isIn ? MTEHatchInput.class : MTEHatchOutput.class).isInstance(tile.getMetaTileEntity())) {
                    var hatch = (MTEHatch) tile.getMetaTileEntity();
                    if (hatch instanceof MTEHatchInputME
                            || hatch instanceof MTEHatchOutputME
                            || hatch instanceof MTEHatchVoid) isOpen = true;
                    sizes.add(hatch.getCapacity());
                }
            if (isOpen || sizes.isEmpty()) continue;
            var kinds = new LinkedHashMap<String, Integer>();
            for (ItemList each : isIn ? INPUT_HATCHES : OUTPUT_HATCHES)
                kinds.put(Stacks.key(each.get(1)), ((MTEHatch) kind(each.get(1))).getCapacity());
            out.put(
                    isIn ? "in" : "out",
                    Map.of(
                            "holds",
                            sizes.stream().mapToInt(Integer::intValue).max().getAsInt(),
                            "kinds",
                            kinds));
        }
        if (!out.isEmpty()) this.out.put("tanks", out);
    }

    /** Some machines have their own lists of them, such as a tower's for each layer. */
    private int placed(Class<? extends MTEHatch> kind) {
        int out = 0;
        for (var each : bench.blocks.values())
            if (each.tile instanceof IGregTechTileEntity tile && kind.isInstance(tile.getMetaTileEntity())) out++;
        return out;
    }

    private void serve(
            MTEMultiBlockBase multi,
            IGregTechTileEntity base,
            List<Bench.Spot> places,
            ItemList kind,
            int missing,
            IntSupplier have) {
        ItemStack hatch = kind.get(1);
        int tries = 0;
        check(multi, base);
        for (Bench.Spot at : List.copyOf(places)) {
            if (missing <= 0 || isLate() || tries++ == 40) break;
            int before = have.getAsInt();
            var was = bench.take(at);
            place(at, hatch);
            if (check(multi, base) && have.getAsInt() > before) {
                places.remove(at);
                added.merge(Stacks.key(hatch), 1, Integer::sum);
                missing--;
                continue;
            }
            bench.put(at, was);
            check(multi, base);
        }
    }

    /** Some places take nothing but a hatch. The structure check stops at each of those, so they're filled one by one. */
    private void fillGaps(MTEMultiBlockBase multi, IGregTechTileEntity base, List<ItemStack> wanted) {
        while (!check(multi, base) && hasGap(multi) && !isLate()) {
            int before = bench.visits();
            Bench.Spot at = bench.last();
            if (at == null) return;
            ItemStack right = null;
            var choices = new ArrayList<>(wanted);
            choices.addAll(helpers());
            // A machine that can be longer goes on past its end when that lacks a hatch, so an earlier gap may be it.
            var gaps = bench.wanting().reversed();
            boolean isPastEnd = gaps.size() < 40 && bench.isAirBlock(at.x(), at.y(), at.z());
            for (Bench.Spot gap : gaps)
                if (right == null && (isPastEnd || bench.isAirBlock(gap.x(), gap.y(), gap.z())))
                    for (ItemStack each : choices) {
                        var was = bench.take(gap);
                        place(gap, each);
                        if (check(multi, base) || !hasGap(multi)) {
                            right = each;
                            break;
                        }
                        bench.put(gap, was);
                    }
            var was = bench.take(at);
            if (right == null)
                for (ItemStack each : choices) {
                    place(at, each);
                    if (!check(multi, base) && bench.visits() <= before) continue;
                    right = each;
                    break;
                }
            if (right == null) {
                bench.put(at, was);
                return;
            }
            if (!wanted.remove(right)) added.merge(Stacks.key(right), 1, Integer::sum);
        }
    }

    /**
     * Puts a hatch in the first place that takes it, or a later one when there's something wrong with it in that one.
     * What takes none stops the structure check early.
     */
    private boolean fit(
            MTEMultiBlockBase multi, IGregTechTileEntity base, ItemStack hatch, List<Bench.Spot> places, int whole) {
        boolean wasFine = check(multi, base);
        Set<String> before = errors(multi).keySet();
        Bench.Spot second = null;
        int tried = 0;
        for (Bench.Spot at : places) {
            if (isLate() || tried == (wasFine ? 40 : 3)) break;
            var was = bench.take(at);
            place(at, hatch);
            check(multi, base);
            if (bench.visits() >= whole) {
                if (before.containsAll(errors(multi).keySet())) {
                    places.remove(at);
                    return true;
                }
                if (second == null) second = at;
                tried++;
            }
            bench.put(at, was);
        }
        // With nothing wrong before it, it's one too many.
        if (second == null || wasFine) return false;
        place(second, hatch);
        places.remove(second);
        return true;
    }

    /**
     * Adds a kind of hatch that wasn't asked for, if that's what the structure is missing. It can take a few of them.
     *
     * @param strict nothing new may be wrong then. Some only say so after the first thing is right
     */
    private boolean complete(
            MTEMultiBlockBase multi,
            IGregTechTileEntity base,
            ItemStack hatch,
            List<Bench.Spot> places,
            int whole,
            boolean strict) {
        check(multi, base);
        Set<String> before = errors(multi).keySet();
        // When the error names this kind of hatch, one of them has to help somewhere.
        String name = kind(hatch).getLocalName().replaceAll(" \\(.*\\)$", "");
        boolean isNamed = before.stream().anyMatch(each -> each.contains(name));
        var changed = new LinkedHashMap<Bench.Spot, GTMockWorld.BlockData>();
        for (Bench.Spot at : places) {
            if (isLate() || changed.size() == 4) break;
            var was = bench.take(at);
            place(at, hatch);
            boolean formed = check(multi, base);
            Set<String> now = errors(multi).keySet();
            boolean isBetter = formed
                    || bench.visits() >= whole
                            && now.size() <= before.size()
                            && !now.equals(before)
                            && (strict
                                    ? now.stream().allMatch(each -> before.contains(each) || each.contains(name))
                                    : !uncounted(now).equals(uncounted(before)));
            if (!isBetter && (isNamed || bench.visits() < whole)) {
                bench.put(at, was);
                continue;
            }
            changed.put(at, was);
            if (!isBetter) continue;
            places.removeAll(changed.keySet());
            added.merge(Stacks.key(hatch), changed.size(), Integer::sum);
            return true;
        }
        changed.forEach(bench::put);
        return false;
    }

    /** Every hatch takes a casing away, and an error that counts those is still the same one. */
    private static List<String> uncounted(Set<String> errors) {
        return errors.stream().map(each -> each.replaceAll("\\d+", "")).sorted().toList();
    }

    /**
     * Hatches to try where something is missing: the usual ones, then one of every other kind. Power isn't in there,
     * since how much of that there is has to be asked for.
     */
    private static List<ItemStack> helpers() {
        if (!HELPERS.isEmpty()) return HELPERS;
        for (ItemList each : new ItemList[] {
            ItemList.Hatch_Maintenance,
            ItemList.Hatch_Muffler_LV,
            ItemList.Hatch_Input_Bus_LV,
            ItemList.Hatch_Output_Bus_LV,
            ItemList.Hatch_Input_LV,
            ItemList.Hatch_Output_LV,
            ItemList.Hatch_Muffler_IV
        }) HELPERS.add(each.get(1));
        var seen = new HashSet<Class<?>>();
        for (ItemStack each : HELPERS) seen.add(kind(each).getClass());
        for (IMetaTileEntity each : GregTechAPI.METATILEENTITIES) {
            if (!(each instanceof MTEHatch)
                    || each instanceof MTEHatchEnergy
                    || each instanceof MTEHatchDynamo
                    || ExoticEnergyInputHelper.isExoticEnergyInput(each)) continue;
            if (!each.getClass().getSimpleName().contains("Debug")
                    && (seen.add(each.getClass()) || each instanceof MTEHatchCustomFluidBase))
                HELPERS.add(each.getStackForm(1));
        }
        return HELPERS;
    }

    private boolean isLate() {
        return System.nanoTime() - started > LONGEST;
    }

    /** Whether a block is wrong. The other errors are about what's missing, or the wrong tier. */
    private static boolean hasGap(MTEMultiBlockBase multi) {
        List<StructureError> all = ERRORS.get(multi);
        return all.isEmpty() ? !multi.mMachine : all.stream().anyMatch(PositionedStructureError.class::isInstance);
    }

    /** What's wrong with the structure, by GregTech's name for it. */
    private static Map<String, String> errors(MTEMultiBlockBase multi) {
        var out = new LinkedHashMap<String, String>();
        for (StructureError each : ERRORS.get(multi)) {
            String text;
            try {
                text = Stacks.plain(each.getDisplayString());
            } catch (Throwable clientOnly) {
                text = each.getId().name();
            }
            out.put(each.getId().name() + " " + text, text);
        }
        return out;
    }

    private Set<Bench.Spot> solid(Set<Bench.Spot> spots) {
        var out = new LinkedHashSet<>(spots);
        out.removeIf(each -> bench.isAirBlock(each.x(), each.y(), each.z()));
        return out;
    }

    /** Which way out a block has, with nothing of the machine on that side, also not across a hollow. */
    private static final class Outside {
        /** The last block of each line through the machine, by the direction and the line's other two coordinates. */
        private final Map<ForgeDirection, Map<Bench.Spot, Integer>> ends = new EnumMap<>(ForgeDirection.class);

        Outside(Set<Bench.Spot> solid) {
            for (ForgeDirection side : OUT) {
                var lines = new HashMap<Bench.Spot, Integer>();
                for (Bench.Spot each : solid) lines.merge(line(each, side), along(each, side), Math::max);
                ends.put(side, lines);
            }
        }

        private static int along(Bench.Spot at, ForgeDirection side) {
            return at.x() * side.offsetX + at.y() * side.offsetY + at.z() * side.offsetZ;
        }

        private static Bench.Spot line(Bench.Spot at, ForgeDirection side) {
            return new Bench.Spot(
                    side.offsetX == 0 ? at.x() : 0, side.offsetY == 0 ? at.y() : 0, side.offsetZ == 0 ? at.z() : 0);
        }

        boolean isOpen(Bench.Spot at, ForgeDirection side) {
            return ends.get(side).getOrDefault(line(at, side), Integer.MIN_VALUE) <= along(at, side);
        }
    }

    /** Whoever builds it has its hatches face out. To most machines it makes no difference, but an air intake needs air. */
    private void faceOut() {
        var solid = solid(bench.spots());
        var outside = new Outside(solid);
        for (Bench.Spot each : solid) {
            if (!(bench.getTileEntity(each.x(), each.y(), each.z()) instanceof IGregTechTileEntity tile)
                    || !(tile.getMetaTileEntity() instanceof MTEHatch hatch)) continue;
            for (ForgeDirection side : OUT)
                if (hatch.isFacingValid(side) && outside.isOpen(each, side)) {
                    tile.setFrontFacing(side);
                    break;
                }
        }
    }

    /** Its blocks, with as much of each tile as it takes to look right. */
    private void model(Set<Bench.Spot> spots, IGregTechTileEntity base) {
        var all = solid(spots);
        all.add(new Bench.Spot(base.getXCoord(), base.getYCoord(), base.getZCoord()));
        int[] low = {
            all.stream().mapToInt(Bench.Spot::x).min().getAsInt(),
            all.stream().mapToInt(Bench.Spot::y).min().getAsInt(),
            all.stream().mapToInt(Bench.Spot::z).min().getAsInt()
        };
        int[] size = new int[3];
        var states = new LinkedHashMap<String, Integer>();
        var blocks = new NBTTagList();
        for (Bench.Spot each : all) {
            int[] at = {each.x() - low[0], each.y() - low[1], each.z() - low[2]};
            for (int i = 0; i < 3; i++) size[i] = Math.max(size[i], at[i] + 1);
            var entry = new NBTTagCompound();
            entry.setIntArray("pos", at);
            entry.setInteger(
                    "state",
                    states.computeIfAbsent(
                            Block.blockRegistry.getNameForObject(bench.getBlock(each.x(), each.y(), each.z())),
                            next -> states.size()));
            entry.setInteger("meta", bench.getBlockMetadata(each.x(), each.y(), each.z()));
            TileEntity tile = bench.getTileEntity(each.x(), each.y(), each.z());
            if (tile != null) entry.setTag("nbt", looks(tile));
            blocks.appendTag(entry);
        }
        var palette = new NBTTagList();
        for (String name : states.keySet()) {
            var state = new NBTTagCompound();
            state.setString("Name", name);
            palette.appendTag(state);
        }
        var root = new NBTTagCompound();
        root.setIntArray("size", size);
        root.setTag("palette", palette);
        root.setTag("blocks", blocks);
        out.put("model", root.toString());
        out.put("facing", base.getFrontFacing().name().toLowerCase(Locale.ROOT));
    }

    /** What it is, where it faces and its casing are all numbers. The rest is what's in it, and whose it is. */
    private static NBTTagCompound looks(TileEntity tile) {
        var whole = new NBTTagCompound();
        tile.writeToNBT(whole);
        var out = new NBTTagCompound();
        for (Object each : whole.func_150296_c()) {
            String key = (String) each;
            if (key.equals("id") || key.matches("\\w+") && whole.getTag(key) instanceof NBTBase.NBTPrimitive)
                out.setTag(key, whole.getTag(key));
        }
        return out;
    }

    // Running

    private void multi(MTEMultiBlockBase multi, IGregTechTileEntity base, JsonObject request) throws Exception {
        boolean isReal = request.has("position");
        if (isReal) {
            // Around it there's more than the machine.
            if (request.has("model")) bench.watch();
            check(multi, base);
        } else {
            if (request.has("holds"))
                base.setInventorySlotContents(
                        1, Stacks.stack(request.get("holds").getAsString()));
            else if (request.has("rotor"))
                base.setInventorySlotContents(1, Generator.rotor(request.getAsJsonObject("rotor")));
            else if (recipe != null && recipe.mSpecialItems instanceof ItemStack needed)
                base.setInventorySlotContents(1, needed.copy());
            construct(multi, base, request);
            multi.fixAllIssues();
        }
        out.put("formed", multi.mMachine);
        if (!multi.mMachine) {
            out.put("errors", List.copyOf(errors(multi).values()));
            return;
        }
        if (request.has("model")) model(isReal ? bench.seen() : bench.spots(), base);
        var hatches = new TreeMap<String, Integer>();
        bench.blocks.values().forEach(each -> {
            if (each.tile instanceof IGregTechTileEntity tile && tile.getMetaTileEntity() instanceof MTEHatch hatch)
                hatches.merge(Stacks.key(hatch.getStackForm(1)), 1, Integer::sum);
        });
        out.put("hatches", hatches);
        out.put("blocks", tiered());
        int problems = multi.getIdealStatus() - multi.getRepairStatus();
        if (problems > 0) out.put("maintenance", problems);
        if (recipe == null) {
            Generator.run(this, base, request);
            return;
        }
        tanks(multi);
        out.put("volts", multi.getAverageInputVoltage());
        out.put("amps", multi.getMaxInputAmps());

        if (!pickMode(multi)) {
            out.put("failure", "It doesn't run " + source.map().unlocalizedName + " recipes");
            return;
        }
        cleanroom(multi);
        if (request.has("parallel")) {
            UNLIMITED.set(multi, false);
            LIMIT.set(multi, Math.max(1, request.get("parallel").getAsInt()));
        }
        voidExtra(multi);
        // Inputs of its own, out of the way: a real machine's can be linked to a network.
        var items = new ArrayList<ItemStack>();
        for (ItemStack each : recipe.mInputs) if (Stacks.isReal(each)) items.add(plenty(each));
        boolean isSteam = multi instanceof MTESteamMultiBlockBase;
        var busses = new ArrayList<MTEHatchInputBus>();
        for (int i = 0; i < Math.max(1, items.size()); i++)
            busses.add((MTEHatchInputBus) place(
                            new Bench.Spot(MIDDLE.x() + 2, MIDDLE.y() + 5000 + i * 2, MIDDLE.z()),
                            isSteam ? steamBus() : ItemList.Hatch_Input_Bus_LuV.get(1))
                    .getMetaTileEntity());
        var tanks = new ArrayList<MTEHatchInput>();
        for (int i = 0; i < recipe.mFluidInputs.length; i++)
            tanks.add((MTEHatchInput) place(
                            new Bench.Spot(MIDDLE.x(), MIDDLE.y() + 5000 + i * 2, MIDDLE.z()),
                            ItemList.Hatch_Input_LV.get(1))
                    .getMetaTileEntity());
        multi.mDualInputHatches.clear();
        multi.mInputBusses.clear();
        multi.mInputHatches.clear();
        multi.mInputHatches.addAll(tanks);
        moreTanks(multi, tanks);
        if (multi instanceof MTESteamMultiBlockBase<?> steam) {
            steam.mSteamInputs.clear();
            for (MTEHatchInputBus each : busses) steam.mSteamInputs.add((MTEHatchSteamBusInput) each);
        } else multi.mInputBusses.addAll(busses);

        var feed = new Feed(multi, items, busses, tanks);
        Run cold = feed.start();
        if (cold == null) return;
        Run warm = feed.warmUp(cold);
        if (warm == null) out.put("changes", true);
        // It's in the state that it got to now.
        var total = new Tally();
        if (!hasChances()) total.add(warm == null ? cold : warm);
        else
            while (total.isShort()) {
                Run next = feed.start();
                if (next == null) return;
                total.add(next);
            }
        total.write(multi instanceof MTESteamMultiBlockBase ? 1 : 0);
        if (multi.isBatchModeEnabled()) {
            // That does several runs in one go when they're short, so this is what a single one is like.
            multi.setBatchMode(false);
            Run one = feed.start();
            multi.setBatchMode(true);
            if (one == null) out.remove("failure");
            else out.put("once", Map.of("ticks", one.ticks, "parallel", parallel(one.took, 1)));
        }
        if (warm != null && !isLike(warm, cold))
            out.put(
                    "cold",
                    Map.of(
                            "ticks",
                            cold.ticks,
                            multi instanceof MTESteamMultiBlockBase ? "steam" : "eut",
                            cold.eut,
                            "parallel",
                            parallel(cold.took, 1),
                            "seconds",
                            feed.warmedFor / 20));
        // A tower gives each fluid to its own layer, and loses the ones above its top.
        FluidStack[] fluids = multi.mOutputFluids;
        if (fluids == null
                || multi.getOutputHatches().isEmpty()
                || !multi.getOutputHatches(new FluidStack[0]).isEmpty()) return;
        var lost = new ArrayList<String>();
        for (int i = 0; i < fluids.length; i++)
            if (multi.getOutputHatches(Arrays.copyOf(fluids, i + 1)).size()
                    == multi.getOutputHatches(Arrays.copyOf(fluids, i)).size()) lost.add(key(fluids[i]));
        if (!lost.isEmpty()) out.put("loses", lost);
    }

    /** One start of a recipe: how long it runs, on what power, and what went in and comes out. */
    private record Run(int ticks, long eut, Map<String, Long> took, ItemStack[] items, FluidStack[] fluids) {}

    private boolean isLike(Run one, Run other) {
        return one.ticks == other.ticks && one.eut == other.eut && (hasInputChances() || one.took.equals(other.took));
    }

    /** Starts a multiblock over and over, each time with all it could want. */
    private final class Feed {
        /** How long a machine may take to get up to speed, and for how long it has to stay the same, in ticks. */
        private static final int LONGEST_WARMUP = 3 * 60 * 60 * 20, SETTLED = 90 * 20;

        private final MTEMultiBlockBase multi;
        private final List<ItemStack> items;
        private final List<MTEHatchInputBus> busses;
        private final List<MTEHatchInput> tanks;
        /** Everything goes in one bus, since a machine that keeps them apart only looks at one. Some want a bus for each. */
        private boolean isApart;

        private int warmedFor;

        Feed(MTEMultiBlockBase multi, List<ItemStack> items, List<MTEHatchInputBus> busses, List<MTEHatchInput> tanks) {
            this.multi = multi;
            this.items = items;
            this.busses = busses;
            this.tanks = tanks;
            isApart = items.size() > busses.get(0).getSizeInventory();
        }

        /** Nothing when it doesn't start, and then why is in the answer. */
        Run start() throws ReflectiveOperationException {
            CheckRecipeResult result = check();
            if (!result.wasSuccessful() && !isApart && items.size() > 1) {
                isApart = true;
                CheckRecipeResult second = check();
                if (second.wasSuccessful()) result = second;
                else isApart = false;
            }
            Run run = result.wasSuccessful() ? taken() : null;
            if (run != null && run.ticks > 0) return run;
            out.put("failure", run == null ? describe(result) : "It doesn't run by itself, or not this recipe");
            return null;
        }

        private CheckRecipeResult check() {
            for (MTEHatchInputBus each : busses) Arrays.fill(each.mInventory, null);
            for (int i = 0; i < items.size(); i++)
                busses.get(isApart ? i : 0).mInventory[isApart ? 0 : i] =
                        items.get(i).copy();
            for (int i = 0; i < tanks.size(); i++) {
                tanks.get(i).mFluid = recipe.mFluidInputs[i].copy();
                tanks.get(i).mFluid.amount = plenty(recipe.mFluidInputs[i].amount);
            }
            multi.mProgresstime = multi.mMaxProgresstime = 0;
            multi.mOutputItems = null;
            multi.mOutputFluids = null;
            return multi.checkProcessing();
        }

        private Run taken() throws ReflectiveOperationException {
            var took = new TreeMap<String, Long>();
            for (ItemStack each : items) count(took, each);
            for (FluidStack each : recipe.mFluidInputs) took.merge(key(each), (long) plenty(each.amount), Long::sum);
            for (MTEHatchInputBus bus : busses) for (ItemStack each : bus.mInventory) count(took, each, -1);
            for (MTEHatchInput each : tanks)
                if (each.mFluid != null) took.merge(key(each.mFluid), (long) -each.mFluid.amount, Long::sum);
            return new Run(
                    multi.mMaxProgresstime, (long) USAGE.invoke(multi), took, multi.mOutputItems, multi.mOutputFluids);
        }

        /**
         * Lets it run until it always does the same, since some get faster as they go. Nothing when it doesn't settle, or
         * when it stops.
         */
        Run warmUp(Run last) throws ReflectiveOperationException {
            var powered = new ArrayList<IGregTechTileEntity>();
            bench.blocks.values().forEach(each -> {
                if (each.tile instanceof IGregTechTileEntity tile
                        && tile.getMetaTileEntity() instanceof MTEHatch hatch
                        && !(hatch instanceof MTEHatchDynamo)) powered.add(tile);
            });
            long late = System.nanoTime() + LONGEST / 5;
            int same = 0;
            while (same < SETTLED) {
                for (int i = 0; i < last.ticks && same + i <= SETTLED; i++) {
                    if (System.nanoTime() > late || warmedFor + same + i > LONGEST_WARMUP) return null;
                    for (IGregTechTileEntity each : powered) {
                        if (each.getMetaTileEntity() instanceof MTEHatchCustomFluidBase tank) {
                            if (multi instanceof MTESteamMultiBlockBase)
                                tank.mFluid = Materials.Steam.getGas(tank.getCapacity());
                        } else each.increaseStoredEnergyUnits(each.getEUCapacity() - each.getStoredEU(), true);
                    }
                    multi.mProgresstime = i;
                    if (!multi.onRunningTick(multi.getControllerSlot())) return null;
                }
                Run next = check().wasSuccessful() ? taken() : null;
                if (next == null || next.ticks <= 0) return null;
                same += last.ticks;
                if (!isLike(next, last)) {
                    warmedFor += same;
                    same = 0;
                }
                last = next;
            }
            return last;
        }
    }

    /** Its coils, glass and whatever else comes in tiers. */
    private List<String> tiered() {
        var out = new TreeSet<String>();
        bench.blocks.values().forEach(each -> {
            if (each.tile != null || each.block == null) return;
            var item = Item.getItemFromBlock(each.block);
            if (item == null) return;
            var stack = new ItemStack(item, 1, each.meta);
            if (!ChannelDescription.iterate(stack).isEmpty()) out.add(Stacks.key(stack));
        });
        return List.copyOf(out);
    }

    static void voidExtra(MTEMultiBlockBase multi) {
        try {
            multi.setVoidingMode(VoidingMode.VOID_ALL);
        } catch (RuntimeException fixed) {
            // Not every machine has a choice.
        }
    }

    /** Some keep a second list, for hatches that go in a place of their own. Every fluid goes in there too. */
    @SuppressWarnings("unchecked")
    static void moreTanks(MTEMultiBlockBase multi, List<MTEHatchInput> tanks) {
        for (Class<?> each = multi.getClass(); each != MTEMultiBlockBase.class; each = each.getSuperclass())
            try {
                for (Field field : each.getDeclaredFields()) {
                    if (!field.getGenericType().getTypeName().endsWith("List<" + MTEHatchInput.class.getName() + ">"))
                        continue;
                    field.setAccessible(true);
                    var list = (List<MTEHatchInput>) field.get(multi);
                    list.clear();
                    list.addAll(tanks);
                }
            } catch (LinkageError | IllegalAccessException clientOnly) {
                // It names something that only a client has, so it stays as it is.
            }
    }

    private static ItemStack steamBus() {
        for (IMetaTileEntity each : GregTechAPI.METATILEENTITIES)
            if (each != null && each.getClass() == MTEHatchSteamBusInput.class) return each.getStackForm(1);
        throw new IllegalStateException("There's no steam input bus");
    }

    private void single(MTEBasicMachine machine) throws Api.Refused {
        out.put("volts", gregtech.api.enums.GTValues.V[machine.mTier]);
        out.put("amps", (long) machine.mAmperage);
        if (machine.getRecipeMap() != source.map()) {
            out.put("failure", "It doesn't run " + source.map().unlocalizedName + " recipes");
            return;
        }
        if (recipe.getMetadataOrDefault(GTRecipeConstants.EXPLODE, false)
                || recipe.getMetadataOrDefault(GTRecipeConstants.ON_FIRE, false)) {
            out.put("failure", "It would explode or burn");
            return;
        }
        if (recipe.mFluidInputs.length > 0 && recipe.mFluidInputs[0].amount > machine.getCapacity()) {
            out.put(
                    "failure",
                    "Its tank holds " + machine.getCapacity() + " L, and the recipe needs "
                            + recipe.mFluidInputs[0].amount + " L");
            return;
        }
        cleanroom(machine);
        var total = new Tally();
        while (total.isShort()) {
            for (int slot = 0; slot < machine.mInventory.length; slot++) machine.mInventory[slot] = null;
            var before = new TreeMap<String, Long>();
            int slot = machine.getInputSlot(), end = slot + machine.mInputSlotCount;
            for (ItemStack each : recipe.mInputs)
                if (Stacks.isReal(each)) {
                    boolean isCircuit = each.stackSize == 0 && machine.allowSelectCircuit();
                    int to = isCircuit ? machine.getCircuitSlot() : slot++;
                    if (to >= end && !isCircuit) {
                        out.put("failure", "It has too few slots for that recipe");
                        return;
                    }
                    machine.mInventory[to] = plenty(each);
                    count(before, machine.mInventory[to]);
                }
            FluidStack fluid = recipe.mFluidInputs.length == 0 ? null : recipe.mFluidInputs[0].copy();
            if (fluid != null) {
                fluid.amount = plenty(fluid.amount);
                before.merge(key(fluid), (long) fluid.amount, Long::sum);
            }
            machine.setFillableStack(fluid);
            machine.mOutputFluid = null;
            Arrays.fill(machine.mOutputItems, null);
            int result = machine.checkRecipe();
            if (result != STARTED) {
                out.put(
                        "failure",
                        result == NO_RECIPE
                                ? "It can't run that recipe. Its tier may be too low"
                                : "It has the recipe, but doesn't meet what that needs");
                return;
            }
            for (ItemStack each : machine.mInventory) count(before, each, -1);
            if (fluid != null) before.merge(key(fluid), (long) -fluid.amount, Long::sum);
            total.add(new Run(machine.mMaxProgresstime, machine.mEUt, before, machine.mOutputItems, new FluidStack[] {
                machine.mOutputFluid
            }));
        }
        // A steam machine's tank counts in units of two liters.
        total.write(machine.isSteampowered() ? 2 : 0);
    }

    /** What some runs took and gave. */
    private final class Tally {
        private final long until = System.nanoTime() + ROLLING;
        private final int least = hasChances() ? ROLLS : 1, most = hasChances() ? MOST_ROLLS : 1;
        private int runs;
        private long ticks, eut;
        private final Map<String, Long> took = new TreeMap<>(), gave = new TreeMap<>();

        /** Whether more of them would say more. */
        boolean isShort() {
            return runs < least || runs < most && System.nanoTime() < until;
        }

        void add(Run run) {
            runs++;
            ticks += run.ticks;
            eut += run.eut;
            run.took.forEach((key, count) -> took.merge(key, count, Long::sum));
            if (run.items != null) for (ItemStack each : run.items) count(gave, each);
            if (run.fluids != null)
                for (FluidStack each : run.fluids)
                    if (each != null) gave.merge(key(each), (long) each.amount, Long::sum);
        }

        /** @param steam how many liters of steam it takes for each EU, or 0 when it takes EU */
        void write(int steam) {
            double parallel = parallel(took, runs);
            out.put("ticks", (double) ticks / runs);
            out.put(steam > 0 ? "steam" : "eut", (double) eut * Math.max(1, steam) / runs);
            var odds = new Odds[] {new Odds(), new Odds()};
            for (int i = 0; i < recipe.mInputs.length; i++)
                if (Stacks.isReal(recipe.mInputs[i]))
                    odds[0].add(Stacks.key(recipe.mInputs[i]), recipe.mInputs[i].stackSize, recipe.getInputChance(i));
            for (int i = 0; i < recipe.mFluidInputs.length; i++)
                odds[0].add(key(recipe.mFluidInputs[i]), recipe.mFluidInputs[i].amount, recipe.getFluidInputChance(i));
            for (int i = 0; i < recipe.mOutputs.length; i++)
                if (Stacks.isReal(recipe.getOutput(i)))
                    odds[1].add(
                            Stacks.key(recipe.getOutput(i)), recipe.getOutput(i).stackSize, recipe.getOutputChance(i));
            for (int i = 0; i < recipe.mFluidOutputs.length; i++)
                odds[1].add(
                        key(recipe.mFluidOutputs[i]), recipe.mFluidOutputs[i].amount, recipe.getFluidOutputChance(i));
            out.put("uses", odds[0].average(took, runs, parallel));
            out.put("makes", odds[1].average(gave, runs, parallel));
            if (parallel > 0) out.put("parallel", parallel);
        }
    }

    /** What a recipe takes or gives by its own chances. */
    private static final class Odds {
        private final Map<String, Double> mean = new TreeMap<>(), variance = new TreeMap<>();

        void add(String key, int count, int chance) {
            double odds = chance / 10000.0;
            mean.merge(key, count * odds, Double::sum);
            variance.merge(key, (double) count * count * odds * (1 - odds), Double::sum);
        }

        /**
         * What one run comes to. Counting some of them is a little off, so where that fits the recipe's own chances, it's
         * those. Where it doesn't, the machine has odds of its own.
         */
        Map<String, Double> average(Map<String, Long> counted, int runs, double parallel) {
            var out = new TreeMap<String, Double>();
            double times = runs * parallel;
            counted.forEach((key, count) -> {
                if (count <= 0) return;
                double mine = mean.getOrDefault(key, 0.0);
                boolean fits = times > 0
                        && Math.abs(count / times - mine)
                                <= 4 * Math.sqrt(variance.getOrDefault(key, 0.0) / times) + mine * 1e-6;
                out.put(key, fits ? mine * parallel : (double) count / runs);
            });
            return out;
        }
    }

    /** How many of the recipe that was at once, or 0 when it uses nothing up. */
    private double parallel(Map<String, Long> took, int runs) {
        double most = 0;
        for (int i = 0; i < recipe.mInputs.length; i++)
            if (Stacks.isReal(recipe.mInputs[i]))
                most = Math.max(
                        most,
                        parallel(
                                took,
                                runs,
                                Stacks.key(recipe.mInputs[i]),
                                recipe.mInputs[i].stackSize,
                                recipe.getInputChance(i)));
        for (int i = 0; i < recipe.mFluidInputs.length; i++)
            most = Math.max(
                    most,
                    parallel(
                            took,
                            runs,
                            key(recipe.mFluidInputs[i]),
                            recipe.mFluidInputs[i].amount,
                            recipe.getFluidInputChance(i)));
        return most;
    }

    /** From the certain inputs when there are any, since the others are a guess. */
    private double parallel(Map<String, Long> took, int runs, String key, int count, int chance) {
        if (count == 0 || chance == 0 || chance < 10000 && !hasOnlyChances()) return 0;
        long all = 0;
        for (ItemStack each : recipe.mInputs)
            if (Stacks.isReal(each) && Stacks.key(each).equals(key)) all += each.stackSize;
        for (FluidStack each : recipe.mFluidInputs) if (key(each).equals(key)) all += each.amount;
        return took.getOrDefault(key, 0L) * 10000.0 / chance / runs / Math.max(all, count);
    }

    private boolean hasOnlyChances() {
        for (int i = 0; i < recipe.mInputs.length; i++)
            if (Stacks.isReal(recipe.mInputs[i])
                    && recipe.mInputs[i].stackSize > 0
                    && recipe.getInputChance(i) >= 10000) return false;
        for (int i = 0; i < recipe.mFluidInputs.length; i++) if (recipe.getFluidInputChance(i) >= 10000) return false;
        return true;
    }

    private boolean hasInputChances() {
        for (int i = 0; i < recipe.mInputs.length; i++) if (recipe.getInputChance(i) < 10000) return true;
        for (int i = 0; i < recipe.mFluidInputs.length; i++) if (recipe.getFluidInputChance(i) < 10000) return true;
        return false;
    }

    private boolean hasChances() {
        for (int i = 0; i < recipe.mOutputs.length; i++) if (recipe.getOutputChance(i) < 10000) return true;
        for (int i = 0; i < recipe.mFluidOutputs.length; i++) if (recipe.getFluidOutputChance(i) < 10000) return true;
        return hasInputChances();
    }

    private static ItemStack plenty(ItemStack stack) {
        ItemStack out = stack.copy();
        // One that isn't used up, such as a circuit or a mold.
        out.stackSize = stack.stackSize == 0 ? 1 : plenty(stack.stackSize);
        return out;
    }

    private static int plenty(int count) {
        return (int) Math.min((long) count * PLENTY, MOST);
    }

    private static String key(FluidStack fluid) {
        return "fluid:" + fluid.getFluid().getName();
    }

    private static void count(Map<String, Long> into, ItemStack stack) {
        count(into, stack, 1);
    }

    private static void count(Map<String, Long> into, ItemStack stack, int sign) {
        if (Stacks.isReal(stack)) into.merge(Stacks.key(stack), (long) sign * stack.stackSize, Long::sum);
    }

    private boolean pickMode(MTEMultiBlockBase multi) {
        if (multi.getRecipeMap() == source.map()) return true;
        Collection<RecipeMap<?>> all = multi.getAvailableRecipeMaps();
        if (!all.contains(source.map())) return false;
        int was = multi.machineMode;
        for (int mode = 0; mode < 16; mode++) {
            multi.machineMode = mode;
            try {
                if (multi.getRecipeMap() != source.map()) continue;
            } catch (RuntimeException noSuchMode) {
                break;
            }
            out.put("mode", mode);
            return true;
        }
        // Some look through all of theirs each time.
        multi.machineMode = was;
        return true;
    }

    /** A perfect one, for recipes that need it. */
    private void cleanroom(Object machine) {
        if (recipe.mSpecialValue != -200 && recipe.mSpecialValue != -300
                || !(machine instanceof ICleanroomReceiver receiver)) return;
        out.put("cleanroom", true);
        receiver.setCleanroom(new ICleanroom() {
            @Override
            public int getCleanness() {
                return 10000;
            }

            @Override
            public boolean isValidCleanroom() {
                return true;
            }

            @Override
            public void pollute() {}
        });
    }

    static String describe(CheckRecipeResult result) {
        try {
            return Stacks.plain(result.getDisplayString());
        } catch (Throwable clientOnly) {
            return result.getID();
        }
    }

    /** Calls the machine's own version. Asking its class for that can fail, since some name what only a client has. */
    private static Method usage() {
        try {
            Method found = MTEMultiBlockBase.class.getDeclaredMethod("getActualEnergyUsage");
            found.setAccessible(true);
            return found;
        } catch (NoSuchMethodException gone) {
            throw new IllegalStateException(gone);
        }
    }

    /** A field that GregTech keeps to itself. */
    record Hidden<T>(Field field) {
        Hidden(Class<?> of, String name) {
            this(find(of, name));
        }

        private static Field find(Class<?> of, String name) {
            try {
                Field found = of.getDeclaredField(name);
                found.setAccessible(true);
                return found;
            } catch (NoSuchFieldException gone) {
                throw new IllegalStateException(gone);
            }
        }

        void set(Object of, T value) {
            try {
                field.set(of, value);
            } catch (IllegalAccessException never) {
                throw new IllegalStateException(never);
            }
        }

        @SuppressWarnings("unchecked")
        T get(Object of) {
            try {
                return (T) field.get(of);
            } catch (IllegalAccessException never) {
                throw new IllegalStateException(never);
            }
        }
    }
}
