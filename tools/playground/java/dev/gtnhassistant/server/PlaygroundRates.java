package dev.gtnhassistant.server;

import com.google.gson.JsonObject;
import dev.gtnhassistant.Stacks;
import gregtech.api.interfaces.tileentity.IGregTechTileEntity;
import gregtech.api.metatileentity.implementations.MTEBasicGenerator;
import gregtech.api.metatileentity.implementations.MTEBasicMachine;
import gregtech.api.metatileentity.implementations.MTEHatch;
import gregtech.api.metatileentity.implementations.MTEHatchDynamo;
import gregtech.api.metatileentity.implementations.MTEHatchInput;
import gregtech.api.metatileentity.implementations.MTEHatchInputBus;
import gregtech.api.metatileentity.implementations.MTEHatchMuffler;
import gregtech.api.metatileentity.implementations.MTEHatchOutput;
import gregtech.api.metatileentity.implementations.MTEMultiBlockBase;
import gregtech.api.enums.Materials;
import gregtech.api.enums.VoidingMode;
import gregtech.api.util.GTRecipe;
import gregtech.api.util.GTUtility;
import gtPlusPlus.xmod.gregtech.api.metatileentity.implementations.base.MTEHatchCustomFluidBase;
import java.util.ArrayList;
import java.util.Collections;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.TreeMap;
import net.minecraft.init.Blocks;
import net.minecraft.item.ItemStack;
import net.minecraft.nbt.NBTTagCompound;
import net.minecraft.world.WorldServer;
import net.minecraftforge.common.util.ForgeDirection;
import net.minecraftforge.fluids.FluidRegistry;
import net.minecraftforge.fluids.FluidStack;

/**
 * What {@link Trial} says about a machine, against the same one in the real world. That one is built block by block from
 * the trial's copy, gets the inputs in its own buses and power in its own hatches, and then runs for a while. What it
 * used and how long it took is counted from the outside.
 */
final class PlaygroundRates {
    private static final int RUNS = 3;
    private static final List<Watched> ALL = new ArrayList<>();

    private static Recipes recipes;

    private PlaygroundRates() {}

    /** Its own, since the assistant's are out of reach. Takes a few seconds the first time. */
    static synchronized Recipes recipes() {
        if (recipes == null) recipes = new Recipes();
        return recipes;
    }

    private static class Watched {
        String name;
        final List<int[]> blocks = new ArrayList<>();
        GTRecipe recipe;
        IGregTechTileEntity base;
        Map<String, Object> said;
        final List<MTEHatchInputBus> buses = new ArrayList<>();
        final List<MTEHatchInput> tanks = new ArrayList<>();
        final List<IGregTechTileEntity> powered = new ArrayList<>();
        /** When to start counting, for one that has to get up to speed. */
        int after;
        int age, progress = -1, starts, firstStart, lastStart, ran;
        long energy;
        Map<String, Long> first, last;
        /** The power it says it takes in each run. */
        final List<Object> runs = new ArrayList<>();

        Map<String, Long> held() {
            var out = new TreeMap<String, Long>();
            if (base.getMetaTileEntity() instanceof MTEBasicMachine single) {
                for (ItemStack each : single.mInventory) if (Stacks.isReal(each)) out.merge(Stacks.key(each), (long) each.stackSize, Long::sum);
                if (single.getFillableStack() != null) out.merge("fluid:" + single.getFillableStack().getFluid().getName(), (long) single.getFillableStack().amount, Long::sum);
            }
            for (MTEHatchInputBus bus : buses) for (ItemStack each : bus.mInventory) if (Stacks.isReal(each)) out.merge(Stacks.key(each), (long) each.stackSize, Long::sum);
            for (MTEHatchInput tank : tanks) if (tank.mFluid != null) out.merge("fluid:" + tank.mFluid.getFluid().getName(), (long) tank.mFluid.amount, Long::sum);
            return out;
        }

        void fill() {
            int slot = 0, tank = 0;
            for (ItemStack each : recipe.mInputs) if (Stacks.isReal(each)) {
                ItemStack stack = each.copy();
                stack.stackSize = each.stackSize == 0 ? 1 : each.stackSize * 100_000;
                if (base.getMetaTileEntity() instanceof MTEBasicMachine single) single.mInventory[each.stackSize == 0 ? single.getCircuitSlot() : single.getInputSlot() + slot++] = stack;
                else if (buses.size() >= recipe.mInputs.length) buses.get(slot++).mInventory[0] = stack;
                else buses.get(0).mInventory[slot++] = stack;
            }
            for (FluidStack each : recipe.mFluidInputs) {
                FluidStack fluid = each.copy();
                fluid.amount = (int) Math.min(each.amount * 1_000_000L, 1_000_000_000);
                if (base.getMetaTileEntity() instanceof MTEBasicMachine single) single.setFillableStack(fluid);
                else tanks.get(tank++).mFluid = fluid;
            }
        }

        void tick() {
            if (starts > RUNS) return;
            // Nothing moves for long in a world without players.
            if (base.getWorld() instanceof WorldServer world) world.resetUpdateEntityTick();
            age++;
            var kind = base.getMetaTileEntity();
            // What it took since the last tick, and then all of it back.
            long used = 0;
            for (IGregTechTileEntity each : powered) {
                if (each.getMetaTileEntity() instanceof MTEHatchCustomFluidBase tank) {
                    if (tank.mFluid != null) used += tank.getCapacity() - tank.mFluid.amount;
                    tank.mFluid = Materials.Steam.getGas(tank.getCapacity());
                } else if (each.getMetaTileEntity() instanceof MTEBasicMachine single && single.isSteampowered()) {
                    used += 2 * (each.getSteamCapacity() - each.getStoredSteam());
                    each.increaseStoredSteam(each.getSteamCapacity() - each.getStoredSteam(), true);
                } else {
                    used += each.getEUCapacity() - each.getStoredEU();
                    each.increaseStoredEnergyUnits(each.getEUCapacity() - each.getStoredEU(), true);
                }
            }
            int now = kind instanceof MTEMultiBlockBase multi ? multi.mProgresstime : ((MTEBasicMachine) kind).mProgresstime;
            int of = kind instanceof MTEMultiBlockBase multi ? multi.mMaxProgresstime : ((MTEBasicMachine) kind).mMaxProgresstime;
            if (starts > 0) {
                energy += used;
                ran++;
            }
            // It starts the next one in the tick that the last one ends.
            if (age >= after && of > 0 && (progress < 0 || now < progress || of == 1)) {
                starts++;
                if (starts == 1) {
                    firstStart = age;
                    first = held();
                    energy = ran = 0;
                }
                lastStart = age;
                runs.add(kind instanceof MTEMultiBlockBase multi ? multi.mEUt + "+" + multi.mEfficiency : 0);
                last = held();
            }
            progress = of > 0 ? now : -1;
            // Full until it counts. Some want their items in the order of their buses, which they only know once they're built.
            if (kind instanceof MTEMultiBlockBase multi && multi.mMachine && !multi.mInputBusses.isEmpty()) {
                buses.clear();
                buses.addAll(multi.mInputBusses);
            }
            if (starts == 0) fill();
            // Some have a hatch for each fluid, so they get another one now and then.
            if (starts == 0 && of == 0 && age % 200 == 0) Collections.rotate(tanks, 1);
        }

        /** What it's up to, for when the numbers differ. */
        String state() {
            var kind = base.getMetaTileEntity();
            return base.getXCoord() + " " + base.getYCoord() + " " + base.getZCoord() + (base.isAllowedToWork() ? " on" : " off") + (base.isActive() ? " active" : " idle") + (kind instanceof MTEMultiBlockBase multi ? " " + multi.mProgresstime + "/" + multi.mMaxProgresstime + " stopped by " + base.getLastShutDownReason().getKey() + " runs " + runs : "");
        }

        Map<String, Object> told() {
            var out = new LinkedHashMap<String, Object>();
            out.put("name", name);
            out.put("trial", said);
            out.put("age", age);
            out.put("at", state());
            out.put("starts", starts);
            if (starts > 1) {
                double runs = starts - 1;
                out.put("ticks", (lastStart - firstStart) / runs);
                out.put("power", (double) energy / Math.max(1, ran));
                var uses = new TreeMap<String, Double>();
                first.forEach((key, count) -> {
                    long used = count - last.getOrDefault(key, 0L);
                    if (used != 0) uses.put(key, used / runs);
                });
                out.put("uses", uses);
            }
            if (base.getMetaTileEntity() instanceof MTEMultiBlockBase multi) {
                out.put("formed", multi.mMachine);
                out.put("result", Stacks.plain(multi.getCheckRecipeResult().getDisplayString()));
            }
            out.put("done", starts > RUNS);
            return out;
        }
    }

    /** A generator or a boiler. It's kept full of what the trial says it uses, and all it makes is taken out. */
    private static final class Burning extends Watched {
        /** In ticks, once it's up to speed. */
        private static final int COUNTED = 1200;
        final Map<String, Double> uses;
        /** More than this in a tick is wasted, for a turbine. */
        final boolean isRated;
        final List<MTEHatchDynamo> dynamos = new ArrayList<>();
        final List<MTEHatchOutput> drains = new ArrayList<>();
        final Map<String, Long> took = new TreeMap<>(), gave = new TreeMap<>();

        @SuppressWarnings("unchecked")
        Burning(Map<String, Object> said) {
            this.said = said;
            uses = (Map<String, Double>) said.get("uses");
            isRated = said.containsKey("rated");
        }

        private int full(String fluid) {
            return isRated ? (int) Math.round(uses.get(fluid) / 20) : 8000;
        }

        @Override
        void tick() {
            if (ran == COUNTED) return;
            if (base.getWorld() instanceof WorldServer world) world.resetUpdateEntityTick();
            boolean counts = ++age > after;
            if (counts) ran++;
            long made = 0;
            int tank = 0, slot = 0;
            for (var each : uses.keySet()) {
                boolean isFluid = each.startsWith("fluid:");
                int left, most = isFluid ? full(each) : 64;
                if (base.getMetaTileEntity() instanceof MTEBasicGenerator single) {
                    left = single.mFluid == null ? 0 : single.mFluid.amount;
                    single.mFluid = FluidRegistry.getFluidStack(each.substring(6), most);
                } else if (isFluid) {
                    var hatch = tanks.get(tank++);
                    left = hatch.mFluid == null ? 0 : hatch.mFluid.amount;
                    hatch.mFluid = FluidRegistry.getFluidStack(each.substring(6), most);
                } else {
                    var bus = buses.get(0);
                    left = bus.mInventory[slot] == null ? 0 : bus.mInventory[slot].stackSize;
                    bus.mInventory[slot++] = GTUtility.copyAmount(most, Stacks.stack(each));
                }
                if (counts) took.merge(each, (long) most - left, Long::sum);
            }
            if (base.getMetaTileEntity() instanceof MTEBasicGenerator single) {
                // As it goes into a wire: whole amps, with a bit lost on each.
                long volts = single.maxEUOutput(), lost = 1L << Math.max(0, GTUtility.getTier(volts) - 1);
                long sent = Math.clamp((single.getEUVar() - single.getMinimumStoredEU()) / (volts + lost), 0, single.maxAmperesOut());
                single.setEUVar(single.getEUVar() - sent * (volts + lost));
                made = sent * volts;
            }
            for (var each : dynamos) {
                made += each.getEUVar();
                each.setEUVar(0);
            }
            for (var each : drains) if (each.mFluid != null) {
                if (counts) gave.merge("fluid:" + each.mFluid.getFluid().getName(), (long) each.mFluid.amount, Long::sum);
                each.mFluid = null;
            }
            if (counts) energy += made;
        }

        @Override
        Map<String, Object> told() {
            var out = new LinkedHashMap<String, Object>();
            out.put("name", name);
            out.put("trial", said);
            out.put("at", state());
            out.put("done", ran == COUNTED);
            if (ran == 0) return out;
            out.put("ticks", 20);
            out.put("power", (double) energy / ran);
            out.put("uses", perSecond(took));
            out.put("makes", perSecond(gave));
            if (base.getMetaTileEntity() instanceof MTEMultiBlockBase multi) out.put("result", Stacks.plain(multi.getCheckRecipeResult().getDisplayString()));
            return out;
        }

        private Map<String, Double> perSecond(Map<String, Long> all) {
            var out = new TreeMap<String, Double>();
            all.forEach((key, count) -> out.put(key, count * 20.0 / ran));
            return out;
        }
    }

    /** Every machine that runs recipes, with a few of those for each voltage it could need. */
    static Object machines(JsonObject request, Recipes recipes) {
        var perMap = new java.util.IdentityHashMap<Object, Map<Integer, List<String>>>();
        recipes.sources.forEach((id, source) -> {
            GTRecipe recipe = source.recipe();
            if (!recipe.mEnabled || recipe.mHidden || recipe.mFakeRecipe || recipe.mEUt <= 0) return;
            var some = perMap.computeIfAbsent(source.map(), map -> new TreeMap<>()).computeIfAbsent((int) GTUtility.getTier(recipe.mEUt), tier -> new ArrayList<>());
            if (some.size() < 6) some.add(id);
        });
        var out = new ArrayList<Object>();
        for (var kind : gregtech.api.GregTechAPI.METATILEENTITIES) {
            if (!(kind instanceof MTEMultiBlockBase || kind instanceof MTEBasicMachine)) continue;
            var one = new LinkedHashMap<String, Object>();
            one.put("machine", Stacks.key(kind.getStackForm(1)));
            one.put("name", Stacks.name(kind.getStackForm(1)));
            one.put("type", kind.getClass().getSimpleName());
            one.put("multi", kind instanceof MTEMultiBlockBase);
            if (kind instanceof MTEBasicMachine single) one.put("tier", single.mTier);
            var maps = new ArrayList<Object>();
            try {
                var all = new java.util.LinkedHashSet<Object>();
                if (kind instanceof MTEMultiBlockBase multi) {
                    if (multi.getRecipeMap() != null) all.add(multi.getRecipeMap());
                    all.addAll(multi.getAvailableRecipeMaps());
                } else if (((MTEBasicMachine) kind).getRecipeMap() != null) all.add(((MTEBasicMachine) kind).getRecipeMap());
                for (Object map : all) if (perMap.containsKey(map)) maps.add(perMap.get(map));
            } catch (RuntimeException broken) {
                one.put("broken", broken.toString());
            }
            one.put("recipes", maps);
            out.add(one);
        }
        return Map.of("machines", out);
    }

    static void tick() {
        ALL.forEach(Watched::tick);
    }

    /** {@code {"clear"}} also takes them all away again. */
    static Object read(JsonObject request, WorldServer world) {
        var all = ALL.stream().map(Watched::told).toList();
        if (request.has("clear")) {
            for (Watched one : ALL) for (int[] at : one.blocks) world.setBlock(at[0], at[1], at[2], Blocks.air, 0, 2);
            ALL.clear();
        }
        return Map.of("all", all);
    }

    /** {@code {"trial", "to": [x, y, z], "after": ticks}}: builds the machine of a trial there, and starts watching it. */
    static Object build(JsonObject request, WorldServer world, Recipes recipes) throws Exception {
        var ask = request.getAsJsonObject("trial");
        var trial = Trial.of(ask, recipes);
        if (!trial.out().containsKey("ticks")) return trial.out();
        var burning = ask.has("burns") ? new Burning(trial.out()) : null;
        Watched one = burning == null ? new Watched() : burning;
        one.said = trial.out();
        one.name = String.valueOf(trial.out().get("name"));
        if (burning == null) one.recipe = recipes.source(ask.get("recipe").getAsString()).recipe();
        var to = request.getAsJsonArray("to");
        for (int second = 0; second < 2; second++) for (var each : trial.bench().blocks.fastEntryIterable()) {
            // Where the trial put its own inputs.
            if (each.getBlockY() > 1000) continue;
            int x = each.getBlockX() - Trial.MIDDLE.x() + to.get(0).getAsInt(), y = each.getBlockY() - Trial.MIDDLE.y() + to.get(1).getAsInt(), z = each.getBlockZ() - Trial.MIDDLE.z() + to.get(2).getAsInt();
            var block = each.getValue();
            if (second == 0) {
                world.setBlock(x, y, z, block.block, block.meta, 2);
                one.blocks.add(new int[] {x, y, z});
                continue;
            }
            if (block.tile == null) continue;
            var saved = new NBTTagCompound();
            block.tile.writeToNBT(saved);
            saved.setInteger("x", x);
            saved.setInteger("y", y);
            saved.setInteger("z", z);
            world.getTileEntity(x, y, z).readFromNBT(saved);
            if (!(world.getTileEntity(x, y, z) instanceof IGregTechTileEntity tile)) continue;
            var kind = tile.getMetaTileEntity();
            if (kind instanceof MTEMultiBlockBase || kind instanceof MTEBasicMachine || kind instanceof MTEBasicGenerator) {
                one.base = tile;
                if (kind instanceof MTEBasicMachine) one.powered.add(tile);
            }
            // It has to blow its smoke somewhere.
            if (kind instanceof MTEHatchMuffler) for (var side : ForgeDirection.VALID_DIRECTIONS) if (tile.getAirAtSide(side)) tile.setFrontFacing(side);
            if (burning != null && kind instanceof MTEHatchDynamo dynamo) burning.dynamos.add(dynamo);
            if (burning != null && kind instanceof MTEHatchOutput drain) burning.drains.add(drain);
            if (kind instanceof MTEHatchInputBus bus) one.buses.add(bus);
            else if (kind instanceof MTEHatchCustomFluidBase) one.powered.add(tile);
            else if (kind instanceof MTEHatchInput tank) one.tanks.add(tank);
            else if (kind instanceof MTEHatch) one.powered.add(tile);
        }
        if (one.base.getMetaTileEntity() instanceof MTEMultiBlockBase multi) {
            multi.fixAllIssues();
            multi.setVoidingMode(VoidingMode.VOID_ALL);
            // It starts from nothing, as when a player turns it on.
            multi.mMaxProgresstime = multi.mProgresstime = 0;
            multi.mEfficiency = 0;
        } else if (one.base.getMetaTileEntity() instanceof MTEBasicMachine single) single.mMaxProgresstime = single.mProgresstime = 0;
        if (request.has("after")) one.after = request.get("after").getAsInt();
        if (burning == null && one.base.getMetaTileEntity() instanceof MTEMultiBlockBase && (one.recipe.mInputs.length > 0 && one.buses.isEmpty() || one.tanks.size() < one.recipe.mFluidInputs.length)) return Map.of("error", "It has too few buses or hatches for the recipe");
        one.base.enableWorking();
        ALL.add(one);
        return trial.out();
    }
}
