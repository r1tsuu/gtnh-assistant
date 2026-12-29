package dev.gtnhassistant.server;

import com.google.gson.JsonArray;
import com.google.gson.JsonObject;
import com.google.gson.JsonParser;
import dev.gtnhassistant.Api;
import dev.gtnhassistant.Stacks;
import gregtech.GTMod;
import gregtech.api.GregTechAPI;
import gregtech.api.enums.ItemList;
import gregtech.api.enums.Materials;
import gregtech.api.interfaces.metatileentity.IMetaTileEntity;
import gregtech.api.interfaces.tileentity.IGregTechTileEntity;
import gregtech.api.metatileentity.BaseMetaTileEntity;
import gregtech.api.metatileentity.implementations.MTEBasicGenerator;
import gregtech.api.metatileentity.implementations.MTEHatchDynamo;
import gregtech.api.metatileentity.implementations.MTEHatchInput;
import gregtech.api.metatileentity.implementations.MTEHatchInputBus;
import gregtech.api.metatileentity.implementations.MTEHatchOutput;
import gregtech.api.metatileentity.implementations.MTEHatchOutputBus;
import gregtech.api.metatileentity.implementations.MTEMultiBlockBase;
import gregtech.api.util.GTUtility;
import gregtech.common.items.IDMetaTool01;
import gregtech.common.tileentities.machines.RecipeCheckReason;
import gtPlusPlus.xmod.gregtech.api.metatileentity.implementations.MTEHatchFluidGenerator;
import java.lang.reflect.Field;
import java.util.ArrayList;
import java.util.Comparator;
import java.util.HashSet;
import java.util.LinkedHashSet;
import java.util.List;
import java.util.Map;
import java.util.Set;
import java.util.TreeMap;
import net.minecraft.item.Item;
import net.minecraft.item.ItemStack;
import net.minecraftforge.common.util.ForgeDirection;
import net.minecraftforge.fluids.FluidRegistry;
import net.minecraftforge.fluids.FluidStack;
import tectech.thing.metaTileEntity.hatch.MTEHatchDynamoMulti;

/**
 * What a generator makes out of a fuel. They all work in their own way, so this has the machine's own code tick on the
 * {@link Bench} until it's up to speed, and then counts from the outside what goes in and what comes out. Boilers go
 * the same way, since what they make is steam.
 */
final class Generator {
    /** More than anything burns at once. One that takes all of this takes whatever it gets. */
    private static final int PLENTY = 1_000_000;
    /** How long to count for, in ticks. Lubricant goes a liter every few seconds. */
    private static final int COUNTED = 7200, COUNTED_SINGLE = 72_000, MOST = 400_000;
    /** It's up to speed once that many blocks of that many ticks make the same. */
    private static final int BLOCK = 200, ALIKE = 6, LONGEST_WARMUP = 60_000;
    /** The game stands still while this runs, in nanoseconds. */
    private static final long LONGEST = 700_000_000L, LONGEST_IN_ALL = 4_000_000_000L;

    private static final Trial.Hidden<Integer> STARTUP = new Trial.Hidden<>(MTEMultiBlockBase.class, "mStartUpCheck");
    private static final Trial.Hidden<Boolean> JUST_ENABLED =
            new Trial.Hidden<>(BaseMetaTileEntity.class, "mWorkUpdate");
    private static final Map<String, IDMetaTool01> ROTORS = Map.of(
            "small",
            IDMetaTool01.TURBINE_SMALL,
            "normal",
            IDMetaTool01.TURBINE,
            "large",
            IDMetaTool01.TURBINE_LARGE,
            "huge",
            IDMetaTool01.TURBINE_HUGE);

    /** What it gets, and how much of that a second. Without an amount that's all it wants. */
    private static final class Supply {
        final String key;
        final FluidStack fluid;
        final ItemStack item;
        final double perTick;
        MTEHatchInput tank;
        double left;
        int slot;

        Supply(JsonObject asked) throws Api.Refused {
            key = asked.get("item").getAsString();
            fluid = key.startsWith("fluid:") ? FluidRegistry.getFluidStack(key.substring(6), 1) : null;
            item = fluid == null ? Stacks.stack(key) : null;
            if (fluid == null && item == null) throw new Api.Refused(422, "There's no " + key);
            perTick = asked.has("perSecond") ? asked.get("perSecond").getAsDouble() / 20 : 0;
        }

        /** @param rated what a turbine is made for each time it takes some, or 0 */
        FluidStack filled(int rated) {
            FluidStack out = fluid.copy();
            if (perTick > 0) {
                left = Math.min(left + perTick, Math.max(perTick * 400, 1));
                out.amount = (int) left;
            } else out.amount = rated > 0 ? rated : PLENTY;
            return out.amount > 0 ? out : null;
        }

        void took(int amount) {
            if (perTick > 0) left -= amount;
        }
    }

    /** How much of one thing went through. */
    private static final class Count {
        private long first = -1, last, all, between;

        void add(long tick, long amount) {
            if (first < 0) first = tick;
            else between += amount;
            last = tick;
            all += amount;
        }

        /** From one time to another, as something that goes a lot at a time would be off by one of those otherwise. */
        double perTick(long ticks) {
            return last > first ? (double) between / (last - first) : (double) all / ticks;
        }
    }

    /** An empty tank that remembers what the machine wanted from it. */
    private static final class Asked extends MTEHatchInput {
        final Set<String> wanted = new LinkedHashSet<>();

        Asked(MTEHatchInput like) {
            super(like.mName, like.mTier, like.mDescriptionArray, like.mTextures);
        }

        @Override
        public FluidStack drain(ForgeDirection side, FluidStack fluid, int amount, boolean isReal) {
            if (fluid != null && fluid.getFluid() != null && amount > 0)
                wanted.add("fluid:" + fluid.getFluid().getName());
            return null;
        }
    }

    private final Trial trial;
    private final IGregTechTileEntity base;
    private final List<Supply> supplies = new ArrayList<>();
    private final Map<String, Count> took = new TreeMap<>(), gave = new TreeMap<>();
    private final Count power = new Count();
    private final Set<String> wanted = new LinkedHashSet<>();
    private long tick, peak;

    private Generator(Trial trial, IGregTechTileEntity base, JsonObject request) throws Api.Refused {
        this.trial = trial;
        this.base = base;
        supplies.add(new Supply(request.getAsJsonObject("burns")));
        if (request.has("with"))
            for (var each : request.getAsJsonArray("with")) supplies.add(new Supply(each.getAsJsonObject()));
    }

    static int fluids(JsonObject request) {
        int out = isFluid(request.getAsJsonObject("burns")) ? 1 : 0;
        if (request.has("with"))
            for (var each : request.getAsJsonArray("with")) if (isFluid(each.getAsJsonObject())) out++;
        return out;
    }

    private static boolean isFluid(JsonObject supply) {
        return supply.get("item").getAsString().startsWith("fluid:");
    }

    // What to try

    /**
     * Runs it, and again with what it turned out to need: a fluid that it doesn't go without, a dynamo hatch that
     * takes its power, and output hatches.
     */
    static Trial trial(JsonObject asked) throws Exception {
        long late = System.nanoTime() + LONGEST_IN_ALL;
        JsonObject request = copy(asked);
        boolean
                isPlanned =
                        !request.has("position")
                                && Trial.kind(Trial.machine(ServerHalf.text(request, "machine")))
                                        instanceof MTEMultiBlockBase,
                picksDynamo = isPlanned && !hasDynamo(request);
        List<ItemStack> dynamos = isPlanned ? dynamos() : List.of();
        if (picksDynamo) add(request, "hatches", Stacks.key(dynamos.getLast()));
        var trial = Trial.once(request);
        Trial first = trial;
        // Which of the fluids it asked for gets it going. A boost can come before what it can't do without.
        var needs = new ArrayList<String>();
        // A dynamo hatch that's too small blows it up, and so does a boiler without water. Only the last wants a fluid.
        while (!runs(trial)
                && !(trial.exploded() && trial.out().containsKey("dynamos"))
                && needs.size() < 5
                && System.nanoTime() < late) {
            var open = wanted(trial, request);
            if (open.isEmpty()) break;
            Trial better = null;
            for (String each : open) {
                if (open.size() == 1 || better != null || System.nanoTime() > late) break;
                var more = with(request, each);
                var next = Trial.once(more);
                if (!runs(next)) continue;
                better = next;
                request = more;
                needs.add(each);
            }
            if (better == null) {
                request = with(request, open.get(0));
                needs.add(open.get(0));
                better = Trial.once(request);
            }
            trial = better;
        }
        boolean isTooMuch = trial.exploded() && trial.out().containsKey("dynamos");
        if (!runs(trial) && !needs.isEmpty() && !isTooMuch) {
            // None of it was enough. It says what was wrong at first, and what still is with those.
            first.out()
                    .put(
                            "still",
                            Map.of(
                                    "with",
                                    List.copyOf(needs),
                                    "failure",
                                    String.valueOf(trial.out().get("failure"))));
            trial = first;
            needs.clear();
            request = copy(asked);
        }
        if (isPlanned && !picksDynamo && isTooMuch) {
            // How much it is, so that the right hatch is clear.
            var bigger = copy(request);
            bigger.remove("hatches");
            add(bigger, "hatches", Stacks.key(dynamos.getLast()));
            var free = Trial.once(bigger);
            if (runs(free))
                trial.out()
                        .put(
                                "failure",
                                "It explodes: it makes " + free.out().get("generates")
                                        + " EU/t, and its dynamo hatches don't take that much");
        }
        if (runs(trial)) {
            request.addProperty(
                    "fluidsOut",
                    ((Map<?, ?>) trial.out().get("makes"))
                            .keySet().stream()
                                    .filter(key -> key.toString().startsWith("fluid:"))
                                    .count());
            boolean isPowered = ((Number) trial.out().get("generates")).doubleValue() > 0;
            if (picksDynamo) {
                long most = trial.peak();
                removeLast(request.getAsJsonArray("hatches"));
                int tries = 0;
                // A boiler has no place for one, and what it makes is steam.
                if (!isPowered) trial = Trial.once(request);
                else
                    for (ItemStack each : dynamos) {
                        if (capacity(each) < most || tries++ == 12 || System.nanoTime() > late) continue;
                        var fitting = copy(request);
                        add(fitting, "hatches", Stacks.key(each));
                        var next = Trial.once(fitting);
                        if (!runs(next) || next.out().containsKey("noRoomFor")) continue;
                        trial = next;
                        trial.out().put("pickedDynamo", Stacks.key(each));
                        break;
                    }
            } else if (isPlanned) trial = Trial.once(request);
        }
        if (!needs.isEmpty()) trial.out().put("needs", needs);
        var open = wanted(trial, request);
        // A few go through every fuel there is.
        if (!open.isEmpty() && open.size() <= 5) trial.out().put(runs(trial) ? "couldUse" : "wants", open);
        if (!runs(trial) && picksDynamo) trial.out().remove("noRoomFor");
        return trial;
    }

    private static boolean runs(Trial trial) {
        return trial.out().containsKey("generates");
    }

    private static List<String> wanted(Trial trial, JsonObject request) {
        var out = new ArrayList<>(trial.wanted());
        out.remove(request.getAsJsonObject("burns").get("item").getAsString());
        if (request.has("with"))
            for (var each : request.getAsJsonArray("with"))
                out.remove(each.getAsJsonObject().get("item").getAsString());
        return out;
    }

    private static JsonObject copy(JsonObject request) {
        return new JsonParser().parse(request.toString()).getAsJsonObject();
    }

    private static JsonObject with(JsonObject request, String fluid) {
        var out = copy(request);
        add(out, "with", fluid);
        return out;
    }

    private static void add(JsonObject request, String list, String item) {
        if (!request.has(list)) request.add(list, new JsonArray());
        var each = new JsonObject();
        each.addProperty("item", item);
        request.getAsJsonArray(list).add(each);
    }

    private static void removeLast(JsonArray list) {
        var iterator = list.iterator();
        while (iterator.hasNext()) {
            iterator.next();
            if (!iterator.hasNext()) iterator.remove();
        }
    }

    private static boolean hasDynamo(JsonObject request) throws Api.Refused {
        if (request.has("hatches"))
            for (var each : request.getAsJsonArray("hatches"))
                if (Trial.kind(Trial.machine(each.getAsJsonObject().get("item").getAsString()))
                        instanceof MTEHatchDynamo) return true;
        return false;
    }

    /** The plain ones, and the ones with more amps, from the least power to the most. */
    private static List<ItemStack> dynamos() {
        var out = new ArrayList<ItemStack>();
        for (IMetaTileEntity each : GregTechAPI.METATILEENTITIES)
            if (each != null
                    && (each.getClass() == MTEHatchDynamo.class || each.getClass() == MTEHatchDynamoMulti.class))
                out.add(each.getStackForm(1));
        out.sort(Comparator.comparingLong(Generator::capacity)
                .thenComparingLong(each -> ((MTEHatchDynamo) Trial.kind(each)).maxAmperesOut()));
        // The very biggest one that every machine takes.
        ItemStack most = null;
        for (ItemStack each : out) if (Trial.kind(each).getClass() == MTEHatchDynamo.class) most = each;
        out.remove(most);
        out.add(most);
        return out;
    }

    private static long capacity(ItemStack dynamo) {
        var kind = (MTEHatchDynamo) Trial.kind(dynamo);
        // Its own answer asks the block it's in.
        return gregtech.api.enums.GTValues.V[kind.mTier] * kind.maxAmperesOut();
    }

    /** A turbine's rotor. Its material is in its NBT, so a key can't say it. */
    static ItemStack rotor(JsonObject asked) throws Api.Refused {
        var size = ROTORS.get(asked.get("size").getAsString());
        String name = asked.get("material").getAsString();
        Materials material = null;
        for (Materials each : Materials.getAll())
            if (each.mName.equalsIgnoreCase(name.replace(" ", "")) || name.equalsIgnoreCase(each.mDefaultLocalName))
                material = each;
        if (size == null || material == null || material.mToolSpeed <= 0)
            throw new Api.Refused(422, "There's no " + asked.get("size").getAsString() + " turbine rotor of " + name);
        try {
            // Its class has an interface of Forestry's, which this isn't compiled against.
            Object tools = Item.itemRegistry.getObject("gregtech:gt.metatool.01");
            return (ItemStack) tools.getClass()
                    .getMethod("getToolWithStats", int.class, int.class, Materials.class, Materials.class, long[].class)
                    .invoke(tools, size.ID, 1, material, material, null);
        } catch (ReflectiveOperationException changed) {
            throw new IllegalStateException(changed);
        }
    }

    // Running it

    static void run(Trial trial, IGregTechTileEntity base, JsonObject request) throws Exception {
        var generator = new Generator(trial, base, request);
        // None of these know that it isn't the real world.
        boolean pollutes = GTMod.proxy.mPollution,
                burnsWires = GregTechAPI.sMachineWireFire,
                drops = GTMod.proxy.mExplosionItemDrop;
        GTMod.proxy.mPollution = GregTechAPI.sMachineWireFire = GTMod.proxy.mExplosionItemDrop = false;
        try {
            if (base.getMetaTileEntity() instanceof MTEMultiBlockBase multi)
                generator.multi(
                        multi,
                        request.has("rotor") ? rotor(request.getAsJsonObject("rotor")) : null,
                        request.has("position"));
            else generator.single((MTEBasicGenerator) base.getMetaTileEntity());
        } finally {
            GTMod.proxy.mPollution = pollutes;
            GregTechAPI.sMachineWireFire = burnsWires;
            GTMod.proxy.mExplosionItemDrop = drops;
            trial.generated(generator.peak, generator.wanted, generator.isGone());
        }
    }

    /** Whether it blew up. */
    private boolean isGone() {
        return trial.bench().getTileEntity(base.getXCoord(), base.getYCoord(), base.getZCoord()) != base;
    }

    private void multi(MTEMultiBlockBase multi, ItemStack rotor, boolean isReal) throws Exception {
        // One of these can tell a real drone centre how it's doing.
        multi.mMaintenanceHatches.clear();
        if (isReal) multi.stopMachine(gregtech.api.util.shutdown.ShutDownReasonRegistry.NONE);
        if (rotor != null) multi.mInventory[1] = rotor.copy();
        ItemStack held = multi.mInventory[1] == null ? null : multi.mInventory[1].copy();
        var at = Trial.MIDDLE;
        var bus = (MTEHatchInputBus)
                trial.place(new Bench.Spot(at.x() + 2, at.y() + 5000, at.z()), ItemList.Hatch_Input_Bus_LuV.get(1))
                        .getMetaTileEntity();
        var tanks = new ArrayList<MTEHatchInput>();
        var asks = trial.place(new Bench.Spot(at.x(), at.y() + 5000, at.z()), ItemList.Hatch_Input_LV.get(1));
        var asked = new Asked((MTEHatchInput) asks.getMetaTileEntity());
        asks.setMetaTileEntity(asked);
        asked.setBaseMetaTileEntity(asks);
        tanks.add(asked);
        int items = 0;
        for (Supply each : supplies) {
            if (each.fluid == null) {
                each.slot = items++;
                continue;
            }
            each.tank = (MTEHatchInput) trial.place(
                            new Bench.Spot(at.x(), at.y() + 5000 + tanks.size() * 2, at.z()),
                            ItemList.Hatch_Input_LV.get(1))
                    .getMetaTileEntity();
            tanks.add(each.tank);
        }
        var drains = new ArrayList<MTEHatchOutput>();
        for (int i = 0; i < 4; i++)
            drains.add((MTEHatchOutput) trial.place(
                            new Bench.Spot(at.x() + 4, at.y() + 5000 + i * 2, at.z()), ItemList.Hatch_Output_UHV.get(1))
                    .getMetaTileEntity());
        var chest = (MTEHatchOutputBus)
                trial.place(new Bench.Spot(at.x() + 6, at.y() + 5000, at.z()), ItemList.Hatch_Output_Bus_LuV.get(1))
                        .getMetaTileEntity();
        Trial.voidExtra(multi);
        multi.mOutputBusses.clear();
        multi.mOutputBusses.add(chest);
        multi.mDualInputHatches.clear();
        multi.mInputBusses.clear();
        multi.mInputBusses.add(bus);
        multi.mInputHatches.clear();
        multi.mInputHatches.addAll(tanks);
        Trial.moreTanks(multi, tanks);
        multi.mOutputHatches.clear();
        multi.mOutputHatches.addAll(drains);
        var dynamos = new ArrayList<MTEHatchDynamo>();
        // Such as air intakes. They fill themselves at their own rate.
        var intakes = new ArrayList<MTEHatchFluidGenerator>();
        trial.bench().blocks.values().forEach(each -> {
            if (!(each.tile instanceof IGregTechTileEntity tile)) return;
            if (tile.getMetaTileEntity() instanceof MTEHatchDynamo dynamo) dynamos.add(dynamo);
            else if (tile.getMetaTileEntity() instanceof MTEHatchFluidGenerator intake) intakes.add(intake);
        });
        long most = 0;
        for (MTEHatchDynamo each : dynamos) {
            each.setEUVar(0);
            most += each.maxEUOutput() * each.maxAmperesOut();
        }
        if (most > 0) trial.out().put("dynamos", most);
        boolean[] fine = {
            multi.mWrench,
            multi.mScrewdriver,
            multi.mSoftMallet,
            multi.mHardHammer,
            multi.mSolderingTool,
            multi.mCrowbar
        };
        Field rating = rating(multi);
        int rated = 0;
        int stops = 0;
        boolean ran = false;
        String why = null;
        var pace = new Pace(COUNTED);
        while (pace.goesOn()) {
            tick++;
            // Its structure stays as it is, and so do its rotor and what's worn on it.
            multi.mUpdate = -1;
            STARTUP.set(multi, -1);
            if (!base.isAllowedToWork()) base.enableWorking();
            if (base instanceof BaseMetaTileEntity) JUST_ENABLED.set(base, false);
            if (multi.mMaxProgresstime <= 0) multi.scheduleRecipeCheck(RecipeCheckReason.IMMEDIATE);
            multi.mWrench = fine[0];
            multi.mScrewdriver = fine[1];
            multi.mSoftMallet = fine[2];
            multi.mHardHammer = fine[3];
            multi.mSolderingTool = fine[4];
            multi.mCrowbar = fine[5];
            if (tick % 500 == 0 && held != null) multi.mInventory[1] = held.copy();
            for (Supply each : supplies) {
                if (each.fluid != null) each.tank.mFluid = each.filled(each == supplies.get(0) ? rated : 0);
                else bus.mInventory[each.slot] = GTUtility.copyAmount(64, each.item);
            }
            // The big ones take a set of rotors from their bus.
            if (rotor != null) bus.mInventory[items] = GTUtility.copyAmountUnsafe(64, rotor);
            for (MTEHatchFluidGenerator each : intakes) each.onPostTick(each.getBaseMetaTileEntity(), tick);
            var before = new int[supplies.size()];
            for (int i = 0; i < before.length; i++)
                before[i] = supplies.get(i).tank != null && supplies.get(i).tank.mFluid != null
                        ? supplies.get(i).tank.mFluid.amount
                        : 0;
            multi.onPostTick(base, tick);
            wanted.addAll(asked.wanted);
            if (isGone()) {
                trial.out()
                        .put(
                                "failure",
                                most > 0
                                        ? "It explodes. Its dynamo hatches take " + most + " EU/t, and it may make more"
                                        : "It explodes");
                return;
            }
            for (int i = 0; i < before.length; i++) {
                Supply each = supplies.get(i);
                int now = each.fluid != null
                        ? each.tank.mFluid == null ? 0 : each.tank.mFluid.amount
                        : bus.mInventory[each.slot] == null ? 0 : bus.mInventory[each.slot].stackSize;
                int used = (each.fluid != null ? before[i] : 64) - now;
                if (used <= 0) continue;
                if (used == PLENTY) {
                    trial.out()
                            .put(
                                    "failure",
                                    "It takes all the " + each.key
                                            + " it gets at once, and what it does depends on that. Say how much it gets in perSecond");
                    return;
                }
                each.took(used);
                pace.count(took, each.key, used);
            }
            long made = 0;
            for (MTEHatchDynamo each : dynamos) {
                made += each.getEUVar();
                each.setEUVar(0);
            }
            pace.power(made);
            for (MTEHatchOutput each : drains)
                if (each.mFluid != null) {
                    pace.count(gave, "fluid:" + each.mFluid.getFluid().getName(), each.mFluid.amount);
                    each.mFluid = null;
                }
            for (int slot = 0; slot < chest.mInventory.length; slot++)
                if (chest.mInventory[slot] != null) {
                    pace.count(gave, Stacks.key(chest.mInventory[slot]), chest.mInventory[slot].stackSize);
                    chest.mInventory[slot] = null;
                }
            if (rating != null) rated = ((Number) rating.get(multi)).intValue();
            boolean runs = multi.mMaxProgresstime > 0;
            if (!runs) {
                why = why(multi);
                if (ran) stops++;
                if (!ran && tick > 60 || stops > 5) {
                    trial.out().put("failure", (ran ? "It keeps stopping: " : "") + why);
                    return;
                }
            }
            ran = runs;
        }
        if (rating != null && rated > 0 && supplies.get(0).perTick == 0)
            trial.out().put("rated", true);
        pace.write();
    }

    /** Why it's not running. */
    private String why(MTEMultiBlockBase multi) {
        var result = multi.getCheckRecipeResult();
        var reason = base.getLastShutDownReason();
        if (reason != null
                && !reason.getKey().equals("none")
                && !reason.getKey().isEmpty())
            try {
                String text = Stacks.plain(reason.getDisplayString());
                if (!text.isBlank()) return text;
            } catch (Throwable clientOnly) {
                return reason.getKey();
            }
        return result.wasSuccessful() ? "the game doesn't say why" : Trial.describe(result);
    }

    /** What a turbine wants each time it takes some. It takes more when there is more, and wastes a part of that. */
    private static Field rating(MTEMultiBlockBase multi) {
        for (Class<?> each = multi.getClass(); each != MTEMultiBlockBase.class; each = each.getSuperclass())
            try {
                Field found = each.getDeclaredField("realOptFlow");
                found.setAccessible(true);
                return found;
            } catch (NoSuchFieldException | LinkageError none) {
                // One above it can have it.
            }
        return null;
    }

    private void single(MTEBasicGenerator machine) throws Exception {
        Supply fuel = supplies.get(0);
        if (supplies.size() > 1) {
            trial.out().put("failure", "It only takes a fuel, and nothing with it");
            return;
        }
        if (fuel.fluid != null && !machine.isFluidInputAllowed(fuel.fluid)) {
            trial.out().put("failure", "It doesn't burn " + fuel.key);
            return;
        }
        int in = machine.getInputSlot(), out = machine.getOutputSlot();
        machine.setEUVar(0);
        machine.mFluid = null;
        var pace = new Pace(COUNTED_SINGLE);
        while (pace.goesOn()) {
            tick++;
            int before = 0;
            if (fuel.fluid != null) {
                machine.mFluid = fuel.filled(machine.getCapacity());
                before = machine.mFluid == null ? 0 : machine.mFluid.amount;
            } else machine.mInventory[in] = GTUtility.copyAmount(64, fuel.item);
            machine.onPostTick(base, tick);
            int used = fuel.fluid != null
                    ? before - (machine.mFluid == null ? 0 : machine.mFluid.amount)
                    : 64 - (machine.mInventory[in] == null ? 0 : machine.mInventory[in].stackSize);
            if (used > 0) {
                fuel.took(used);
                pace.count(took, fuel.key, used);
            }
            ItemStack empty = machine.mInventory[out];
            if (empty != null) pace.count(gave, Stacks.key(empty), empty.stackSize);
            machine.mInventory[out] = null;
            // As the block sends it out: whole amps, with a bit lost on each. Some only know their voltage once they
            // run.
            long volts = machine.maxEUOutput(),
                    lost = 1L << Math.max(0, GTUtility.getTier(volts) - 1),
                    amps = Math.max(1, machine.maxAmperesOut());
            long sent = Math.clamp((machine.getEUVar() - machine.getMinimumStoredEU()) / (volts + lost), 0, amps);
            machine.setEUVar(machine.getEUVar() - sent * (volts + lost));
            pace.power(sent * volts);
            if (tick == 2000 && !pace.isAny) {
                trial.out().put("failure", "It doesn't burn " + fuel.key);
                return;
            }
        }
        pace.write();
    }

    /** Waits until it always makes the same, and counts from then on. */
    private final class Pace {
        private final long late = System.nanoTime() + LONGEST, atLeast;
        private final List<Double> blocks = new ArrayList<>();
        private double block;
        /** When counting started, or 0. */
        private long from;

        private boolean settled, isAny;
        private final Set<String> burnt = new HashSet<>();

        Pace(long atLeast) {
            this.atLeast = atLeast;
        }

        boolean goesOn() {
            if (from == 0) {
                if (tick > 0 && tick % BLOCK == 0) {
                    blocks.add(block);
                    block = 0;
                    if (blocks.size() > ALIKE) blocks.removeFirst();
                    double
                            most =
                                    blocks.stream()
                                            .mapToDouble(Double::doubleValue)
                                            .max()
                                            .orElse(0),
                            least =
                                    blocks.stream()
                                            .mapToDouble(Double::doubleValue)
                                            .min()
                                            .orElse(0);
                    // Up to the last bit of the way, each one makes a little more than the one before.
                    settled = blocks.size() == ALIKE
                            && most > 0
                            && most - least <= most * 0.005
                            && blocks.getLast() - blocks.get(ALIKE - 2) <= most * 1e-5;
                    if (settled || tick >= LONGEST_WARMUP) from = tick;
                }
                if (from == 0) return System.nanoTime() < late || startNow();
            }
            Count fuel = took.get(supplies.get(0).key);
            boolean isEnough = tick - from >= atLeast && fuel != null && fuel.last > fuel.first;
            return !isEnough && tick - from < MOST && (System.nanoTime() < late || tick - from < BLOCK);
        }

        private boolean startNow() {
            from = tick;
            return true;
        }

        void count(Map<String, Count> into, String key, long amount) {
            isAny = true;
            if (into == took) burnt.add(key);
            // Where there's no power, what it makes says whether it's up to speed.
            if (into == gave && key.startsWith("fluid:")) block += amount;
            if (from > 0) into.computeIfAbsent(key, missing -> new Count()).add(tick, amount);
        }

        void power(long made) {
            block += made;
            if (made > 0) isAny = true;
            if (from > 0 && made > 0) power.add(tick, made);
            peak = Math.max(peak, made);
        }

        void write() {
            long ticks = tick - from;
            var out = trial.out();
            String fuel = supplies.get(0).key;
            if (!burnt.contains(fuel)) {
                out.put("failure", "It runs, but not on " + fuel);
                return;
            }
            if (power.all == 0 && !gave.keySet().stream().anyMatch(key -> key.contains("steam"))) {
                out.put(
                        "failure",
                        "It takes " + fuel
                                + ", but makes no power from it. It may be missing something, such as a coolant");
                return;
            }
            // A pellet can last for days.
            if (!took.containsKey(fuel)) out.put("lastsOver", ticks / 20);
            out.put("ticks", 20);
            out.put("generates", power.all == 0 ? 0.0 : (double) power.all / ticks);
            out.put("uses", perSecond(took, ticks));
            out.put("makes", perSecond(gave, ticks));
            if (settled) out.put("warmUp", Math.max(0, from - ALIKE * BLOCK) / 20);
            else out.put("changes", true);
        }

        private Map<String, Double> perSecond(Map<String, Count> counts, long ticks) {
            var out = new TreeMap<String, Double>();
            counts.forEach((key, count) -> out.put(key, count.perTick(ticks) * 20));
            return out;
        }
    }
}
