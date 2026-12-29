package dev.gtnhassistant.server;

import com.google.gson.JsonObject;
import dev.gtnhassistant.Api;
import dev.gtnhassistant.Stacks;
import gregtech.api.interfaces.metatileentity.IMetaTileEntity;
import gregtech.api.interfaces.tileentity.ICoverable;
import gregtech.api.interfaces.tileentity.IEnergyConnected;
import gregtech.api.interfaces.tileentity.IGregTechTileEntity;
import gregtech.api.metatileentity.MetaPipeEntity;
import gregtech.api.metatileentity.implementations.MTEBasicBatteryBuffer;
import gregtech.api.metatileentity.implementations.MTEBasicGenerator;
import gregtech.api.metatileentity.implementations.MTEBasicMachine;
import gregtech.api.metatileentity.implementations.MTEBuffer;
import gregtech.api.metatileentity.implementations.MTECable;
import gregtech.api.metatileentity.implementations.MTEExtendedPowerMultiBlockBase;
import gregtech.api.metatileentity.implementations.MTEFluidPipe;
import gregtech.api.metatileentity.implementations.MTEHatch;
import gregtech.api.metatileentity.implementations.MTEHatchOutput;
import gregtech.api.metatileentity.implementations.MTEHatchOutputBus;
import gregtech.api.metatileentity.implementations.MTEItemPipe;
import gregtech.api.metatileentity.implementations.MTEMultiBlockBase;
import gregtech.common.covers.Cover;
import gregtech.common.covers.CoverArm;
import gregtech.common.covers.CoverConveyor;
import gregtech.common.covers.CoverIOBase;
import gregtech.common.covers.CoverPump;
import gregtech.common.covers.modes.TransferMode;
import gregtech.common.tileentities.boilers.MTEBoiler;
import gregtech.common.tileentities.boilers.MTEBoilerSolar;
import gregtech.common.tileentities.machines.multi.MTEBrickedBlastFurnace;
import gregtech.common.tileentities.storage.MTEDigitalTankBase;
import gtPlusPlus.xmod.gregtech.api.metatileentity.implementations.base.MTESteamMultiBlockBase;
import java.util.ArrayDeque;
import java.util.ArrayList;
import java.util.Collection;
import java.util.HashMap;
import java.util.HashSet;
import java.util.LinkedHashMap;
import java.util.LinkedHashSet;
import java.util.List;
import java.util.Locale;
import java.util.Map;
import java.util.Set;
import java.util.TreeMap;
import net.minecraft.inventory.IInventory;
import net.minecraft.item.ItemStack;
import net.minecraft.tileentity.TileEntity;
import net.minecraft.tileentity.TileEntityHopper;
import net.minecraft.world.WorldServer;
import net.minecraftforge.common.DimensionManager;
import net.minecraftforge.common.util.ForgeDirection;
import net.minecraftforge.fluids.FluidStack;
import net.minecraftforge.fluids.FluidTankInfo;
import net.minecraftforge.fluids.IFluidHandler;

/**
 * What machines are doing, and what goes from one to the next through pipes, cables, hoppers and sides that touch. It
 * only reads. Everything here runs on the server thread.
 */
final class Flows {
    private enum Kind {
        ITEM,
        FLUID,
        POWER
    }

    /** A pipe stops here, so that one across a whole world doesn't stop the game. */
    private static final int LONGEST = 20_000;

    private final WorldServer world;
    /** Blocks that things go into or come out of, in the order they were found. A multiblock's hatches are its controller. */
    private final Map<TileEntity, Integer> ids = new LinkedHashMap<>();

    private final Map<TileEntity, TileEntity> controllers = new HashMap<>();
    private final Set<TileEntity> piped = new HashSet<>();
    private final List<Object> links = new ArrayList<>();
    private final Map<Integer, Set<String>> unfollowed = new TreeMap<>();

    private Flows(WorldServer world) {
        this.world = world;
    }

    /** {@code {"dimension", "x", "z", "radius"}}: the machines in the square, and the links that touch it, however far they go. */
    static Object read(JsonObject request) throws Api.Refused {
        int x = request.get("x").getAsInt(),
                z = request.get("z").getAsInt(),
                radius = request.get("radius").getAsInt();
        if (radius < 0 || radius > 256) throw new Api.Refused(400, "The radius goes up to 256");
        WorldServer world = DimensionManager.getWorld(request.get("dimension").getAsInt());
        if (world == null) throw new Api.Refused(409, "Nothing in that dimension is loaded");
        var tiles = new ArrayList<TileEntity>();
        int unloaded = 0;
        for (int cx = (x - radius) >> 4; cx <= (x + radius) >> 4; cx++) {
            for (int cz = (z - radius) >> 4; cz <= (z + radius) >> 4; cz++) {
                // chunkExists never loads one.
                if (!world.getChunkProvider().chunkExists(cx, cz)) {
                    unloaded++;
                    continue;
                }
                for (Object each :
                        world.getChunkFromChunkCoords(cx, cz).chunkTileEntityMap.values()) {
                    var tile = (TileEntity) each;
                    if (!tile.isInvalid() && Math.abs(tile.xCoord - x) <= radius && Math.abs(tile.zCoord - z) <= radius)
                        tiles.add(tile);
                }
            }
        }
        var flows = new Flows(world);
        flows.follow(tiles);
        var out = new LinkedHashMap<String, Object>();
        out.put("machines", flows.ids.keySet().stream().map(flows::machine).toList());
        out.put("links", flows.links);
        out.put("unloaded", unloaded);
        return out;
    }

    private static IMetaTileEntity meta(TileEntity tile) {
        return tile instanceof IGregTechTileEntity gregtech ? gregtech.getMetaTileEntity() : null;
    }

    private static Kind pipe(TileEntity tile) {
        IMetaTileEntity meta = meta(tile);
        if (meta instanceof MTEItemPipe) return Kind.ITEM;
        if (meta instanceof MTEFluidPipe) return Kind.FLUID;
        return meta instanceof MTECable ? Kind.POWER : null;
    }

    /** Null at the edge of what's loaded. Asking for more would load it. */
    private TileEntity next(TileEntity tile, ForgeDirection side) {
        int x = tile.xCoord + side.offsetX, y = tile.yCoord + side.offsetY, z = tile.zCoord + side.offsetZ;
        return world.getChunkProvider().chunkExists(x >> 4, z >> 4) ? world.getTileEntity(x, y, z) : null;
    }

    private int id(TileEntity tile) {
        return ids.computeIfAbsent(controllers.getOrDefault(tile, tile), each -> ids.size() + 1);
    }

    private void follow(List<TileEntity> tiles) {
        for (TileEntity tile : tiles)
            if (meta(tile) instanceof MTEMultiBlockBase multi) {
                for (Collection<? extends MTEHatch> hatches : List.of(
                        multi.mInputHatches,
                        multi.mOutputHatches,
                        multi.mInputBusses,
                        multi.mOutputBusses,
                        multi.mEnergyHatches,
                        multi.mDynamoHatches,
                        multi.mMufflerHatches,
                        multi.mMaintenanceHatches)) {
                    own(tile, hatches);
                }
                if (multi instanceof MTESteamMultiBlockBase<?> steam)
                    for (Collection<? extends MTEHatch> hatches :
                            List.of(steam.mSteamInputs, steam.mSteamOutputs, steam.mSteamInputFluids))
                        own(tile, hatches);
            }
        for (TileEntity tile : tiles) {
            // Frames and lasers are pipes to GregTech too.
            if (meta(tile) != null && !(meta(tile) instanceof MetaPipeEntity) && !controllers.containsKey(tile))
                id(tile);
        }
        for (TileEntity tile : tiles) {
            Kind kind = pipe(tile);
            if (kind != null) {
                if (!piped.contains(tile)) network(tile, kind);
                continue;
            }
            if (tile instanceof TileEntityHopper) hopper(tile);
            if (meta(tile) instanceof MetaPipeEntity) continue;
            for (ForgeDirection side : ForgeDirection.VALID_DIRECTIONS) touching(tile, side);
        }
    }

    private void own(TileEntity controller, Collection<? extends MTEHatch> hatches) {
        for (MTEHatch hatch : hatches)
            if (hatch != null && hatch.getBaseMetaTileEntity() instanceof TileEntity part)
                controllers.put(part, controller);
    }

    /** Everything that a pipe or cable is joined to, and what those are joined to in turn. */
    private void network(TileEntity start, Kind kind) {
        var pipes = new TreeMap<String, Integer>();
        var carries = new LinkedHashSet<String>();
        var ends = new LinkedHashMap<TileEntity, Set<ForgeDirection>>();
        var queue = new ArrayDeque<>(List.of(start));
        piped.add(start);
        int length = 0;
        while (!queue.isEmpty() && length++ < LONGEST) {
            TileEntity here = queue.poll();
            pipes.merge(Stacks.key(meta(here).getStackForm(1)), 1, Integer::sum);
            carries.addAll(holds(here, kind));
            for (ForgeDirection side : ForgeDirection.VALID_DIRECTIONS) {
                if (!((MetaPipeEntity) meta(here)).isConnectedAtSide(side)) continue;
                TileEntity other = next(here, side);
                if (other == null) continue;
                if (pipe(other) == kind) {
                    if (((MetaPipeEntity) meta(other)).isConnectedAtSide(side.getOpposite()) && piped.add(other))
                        queue.add(other);
                } else if (!(meta(other) instanceof MetaPipeEntity)) {
                    ends.computeIfAbsent(other, each -> new LinkedHashSet<>()).add(side.getOpposite());
                }
            }
        }
        var from = new LinkedHashSet<Integer>();
        var to = new LinkedHashSet<Integer>();
        ends.forEach((tile, sides) -> {
            for (ForgeDirection side : sides) {
                Boolean gives = gives(tile, side, kind, carries, next(tile, side));
                if (gives == null) continue;
                (gives ? from : to).add(id(tile));
                if (gives) carries.addAll(makes(tile, kind));
            }
        });
        link(kind, pipes, carries, from, to);
    }

    /** Two blocks with no pipe between them, where the first puts things in the second by itself. */
    private void touching(TileEntity tile, ForgeDirection side) {
        TileEntity other = next(tile, side);
        if (other == null) return;
        if (isUnfollowed(other) && meta(tile) != null)
            unfollowed.computeIfAbsent(id(tile), each -> new LinkedHashSet<>()).add(modOf(other));
        if (meta(other) instanceof MetaPipeEntity
                || controllers.getOrDefault(other, other) == controllers.getOrDefault(tile, tile)) return;
        for (Kind kind : Kind.values()) {
            if (!pushes(tile, side, kind, other)) continue;
            var carries = new LinkedHashSet<>(makes(tile, kind));
            if (Boolean.FALSE.equals(gives(other, side.getOpposite(), kind, carries, tile)))
                link(kind, Map.of(), carries, Set.of(id(tile)), Set.of(id(other)));
        }
    }

    /** It takes from what's above, and puts it in front. */
    private void hopper(TileEntity tile) {
        TileEntity above = next(tile, ForgeDirection.UP);
        TileEntity target = next(tile, ForgeDirection.getOrientation(tile.getBlockMetadata() & 7));
        if (above instanceof IInventory
                && !(above instanceof TileEntityHopper)
                && !(meta(above) instanceof MetaPipeEntity))
            link(Kind.ITEM, Map.of(), Set.copyOf(items(above)), Set.of(id(above)), Set.of(id(tile)));
        if (target instanceof IInventory && !(meta(target) instanceof MetaPipeEntity))
            link(Kind.ITEM, Map.of(), Set.copyOf(items(tile)), Set.of(id(tile)), Set.of(id(target)));
    }

    private void link(
            Kind kind, Map<String, Integer> pipes, Collection<String> carries, Set<Integer> from, Set<Integer> to) {
        if (from.isEmpty() && to.isEmpty()) return;
        var out = new LinkedHashMap<String, Object>();
        out.put("kind", kind.name().toLowerCase(Locale.ROOT));
        if (!pipes.isEmpty()) out.put("pipes", pipes);
        if (!carries.isEmpty()) out.put("carries", carries);
        out.put("from", from);
        out.put("to", to);
        links.add(out);
    }

    /** True when a block puts things in what's at this side, false when it takes them, and null for neither. {@code pipe} is what's there. */
    private static Boolean gives(
            TileEntity tile, ForgeDirection side, Kind kind, Collection<String> carries, TileEntity pipe) {
        Boolean moved = covers(tile, side, kind, pipe);
        if (moved != null) return moved;
        if (kind == Kind.POWER) {
            if (!(tile instanceof IEnergyConnected energy))
                return tile instanceof ic2.api.energy.tile.IEnergySource
                        ? Boolean.TRUE
                        : tile instanceof ic2.api.energy.tile.IEnergySink ? Boolean.FALSE : null;
            return energy.outputsEnergyTo(side) ? Boolean.TRUE : energy.inputEnergyFrom(side) ? Boolean.FALSE : null;
        }
        // A boiler has steam going out and water coming in, on the same sides.
        boolean isWater = kind == Kind.FLUID
                && meta(tile) instanceof MTEBoiler
                && carries.stream().anyMatch(each -> each.endsWith("water"));
        if (!isWater && pushes(tile, side, kind, pipe)) return true;
        // And steam only passes by the other sides.
        if (kind == Kind.FLUID && meta(tile) instanceof MTEBoiler && !isWater && !carries.isEmpty()) return null;
        if (kind == Kind.ITEM) return tile instanceof IInventory ? Boolean.FALSE : null;
        if (!(tile instanceof IFluidHandler fluids)) return null;
        if (tile instanceof IGregTechTileEntity machine)
            return machine.getMetaTileEntity().isLiquidInput(side) ? Boolean.FALSE : null;
        // Any other mod's block says itself what it takes, such as nothing for a source of water.
        FluidTankInfo[] tanks = fluids.getTankInfo(side);
        var fluid = tanks == null
                ? null
                : java.util.Arrays.stream(tanks)
                        .filter(tank -> tank != null && tank.fluid != null)
                        .map(tank -> tank.fluid.getFluid())
                        .findFirst()
                        .orElse(null);
        return fluid != null && fluids.canDrain(side, fluid) && !fluids.canFill(side, fluid);
    }

    /** Whether it does so by itself, without a cover. */
    private static boolean pushes(TileEntity tile, ForgeDirection side, Kind kind, TileEntity other) {
        Boolean moved = covers(tile, side, kind, other);
        if (moved != null) return moved;
        if (kind == Kind.FLUID && tile.getClass().getName().equals("remoteio.common.tile.TileMachineReservoir"))
            return other instanceof IFluidHandler;
        IMetaTileEntity meta = meta(tile);
        if (meta == null) return false;
        boolean isFront = ((IGregTechTileEntity) tile).getFrontFacing() == side;
        return switch (kind) {
            case POWER -> ((IGregTechTileEntity) tile).outputsEnergyTo(side);
            case ITEM ->
                meta instanceof MTEBasicMachine basic
                        ? isFront && basic.doesAutoOutput() && side != basic.mMainFacing
                        : meta instanceof MTEHatchOutputBus bus
                                ? isFront && bus.pushOutputInventory()
                                : meta instanceof MTEBuffer && ((IGregTechTileEntity) tile).getBackFacing() == side;
            case FLUID ->
                meta instanceof MTEBasicMachine basic
                        ? isFront && basic.doesAutoOutputFluids() && side != basic.mMainFacing
                        : meta instanceof MTEHatchOutput
                                ? isFront
                                : meta instanceof MTEDigitalTankBase tank
                                        ? isFront && tank.isOutputFluid()
                                        : meta instanceof MTEBoilerSolar
                                                ? isFront
                                                : meta instanceof MTEBoiler && !isFront && side != ForgeDirection.DOWN;
        };
    }

    /** A pump, conveyor or arm on either block decides which way things go. */
    private static Boolean covers(TileEntity tile, ForgeDirection side, Kind kind, TileEntity other) {
        Boolean out = exports(tile, side, kind);
        if (out != null) return out;
        Boolean in = other == null ? null : exports(other, side.getOpposite(), kind);
        return in == null ? null : !in;
    }

    private static Boolean exports(TileEntity tile, ForgeDirection side, Kind kind) {
        if (kind == Kind.POWER || !(tile instanceof ICoverable coverable)) return null;
        Cover cover = coverable.getCoverAtSide(side);
        if (cover instanceof CoverArm arm) return kind == Kind.ITEM ? arm.isExport() : null;
        if (kind == Kind.ITEM ? cover instanceof CoverConveyor : cover instanceof CoverPump)
            return ((CoverIOBase) cover).getIOMode() == TransferMode.EXPORT;
        return null;
    }

    private static boolean isUnfollowed(TileEntity tile) {
        return !modOf(tile).isEmpty();
    }

    /** Networks of other mods, which keep their connections in their own ways. */
    private static String modOf(TileEntity tile) {
        String type = tile.getClass().getName();
        return type.startsWith("crazypants.enderio.conduit")
                ? "EnderIO conduits"
                : type.startsWith("appeng.") || type.startsWith("com.glodblock.github.")
                        ? "AE2"
                        : type.startsWith("buildcraft.transport") ? "BuildCraft pipes" : "";
    }

    private static List<String> items(TileEntity tile) {
        return tile instanceof IInventory inventory
                ? total(inventory).stream()
                        .map(each -> (String) each.get("item"))
                        .toList()
                : List.of();
    }

    /** Each item once, up to a dozen of them. */
    private static List<Map<String, Object>> total(IInventory inventory) {
        var out = new LinkedHashMap<String, Integer>();
        for (int slot = 0; slot < Math.min(inventory.getSizeInventory(), 256); slot++) {
            ItemStack stack;
            try {
                stack = inventory.getStackInSlot(slot);
            } catch (IndexOutOfBoundsException end) {
                break;
            }
            if (Stacks.isReal(stack) && stack.stackSize > 0)
                out.merge(Stacks.key(stack), stack.stackSize, Integer::sum);
        }
        return out.entrySet().stream()
                .limit(12)
                .map(each -> amount(each.getKey(), each.getValue()))
                .toList();
    }

    private static List<String> holds(TileEntity tile, Kind kind) {
        if (kind == Kind.ITEM) return items(tile);
        if (kind == Kind.POWER) return List.of();
        return fluids(tile).stream()
                .map(fluid -> "fluid:" + fluid.getFluid().getName())
                .distinct()
                .toList();
    }

    /** What a source has for the next one, so that a pipe that's empty just now still says what it's for. */
    private static List<String> makes(TileEntity tile, Kind kind) {
        IMetaTileEntity meta = meta(tile);
        if (meta instanceof MTEBoiler boiler)
            return kind == Kind.FLUID && boiler.mSteam != null
                    ? List.of("fluid:" + boiler.mSteam.getFluid().getName())
                    : List.of();
        if (meta instanceof MTEBasicMachine basic) {
            if (kind == Kind.POWER) return List.of();
            if (kind == Kind.FLUID)
                return basic.mOutputFluid == null
                        ? List.of()
                        : List.of("fluid:" + basic.mOutputFluid.getFluid().getName());
            var out = new LinkedHashSet<String>();
            for (ItemStack stack : basic.mOutputItems) if (Stacks.isReal(stack)) out.add(Stacks.key(stack));
            for (int slot = 0; slot < basic.mOutputItems.length; slot++) {
                ItemStack stack = basic.getStackInSlot(basic.getOutputSlot() + slot);
                if (Stacks.isReal(stack)) out.add(Stacks.key(stack));
            }
            return List.copyOf(out);
        }
        return holds(tile, kind);
    }

    private static List<FluidStack> fluids(TileEntity tile) {
        var out = new ArrayList<FluidStack>();
        FluidTankInfo[] tanks =
                tile instanceof IFluidHandler handler ? handler.getTankInfo(ForgeDirection.UNKNOWN) : null;
        if (tanks != null)
            for (FluidTankInfo tank : tanks)
                if (tank != null && tank.fluid != null && tank.fluid.getFluid() != null && tank.fluid.amount > 0)
                    out.add(tank.fluid);
        return out;
    }

    private static Map<String, Object> amount(String item, long count) {
        return Map.of("item", item, "count", count);
    }

    private static Map<String, Object> amount(ItemStack stack) {
        return amount(Stacks.key(stack), stack.stackSize);
    }

    private static Map<String, Object> amount(FluidStack fluid) {
        return amount("fluid:" + fluid.getFluid().getName(), fluid.amount);
    }

    private Object machine(TileEntity tile) {
        var out = new LinkedHashMap<String, Object>();
        out.put("id", ids.get(tile));
        out.put("position", List.of(tile.xCoord, tile.yCoord, tile.zCoord));
        var block = new ItemStack(tile.getBlockType(), 1, tile.getBlockMetadata());
        try {
            IMetaTileEntity meta = meta(tile);
            if (meta != null) block = meta.getStackForm(1);
            if (Stacks.isReal(block)) {
                out.put("block", Stacks.key(block));
                out.put("name", Stacks.name(block));
            }
            if (unfollowed.containsKey(ids.get(tile))) out.put("unfollowed", unfollowed.get(ids.get(tile)));
            var holds = new ArrayList<Object>();
            for (FluidStack fluid : fluids(tile)) holds.add(amount(fluid));
            if (meta == null) {
                if (tile instanceof IInventory inventory) holds.addAll(total(inventory));
                out.put("holds", holds);
                return out;
            }
            state((IGregTechTileEntity) tile, meta, out);
            if (!(meta instanceof MTEBasicMachine)
                    && !(meta instanceof MTEBasicBatteryBuffer)
                    && tile instanceof IInventory inventory) holds.addAll(total(inventory));
            if (!holds.isEmpty()) out.put("holds", holds);
        } catch (Throwable broken) {
            out.put("unreadable", broken.toString());
        }
        return out;
    }

    private static void state(IGregTechTileEntity tile, IMetaTileEntity meta, Map<String, Object> out) {
        var problems = new ArrayList<String>();
        if (tile.getEUCapacity() > 0) {
            var power = new LinkedHashMap<String, Object>();
            power.put("in", tile.getAverageElectricInput());
            power.put("out", tile.getAverageElectricOutput());
            // A buffer's own is next to nothing. The rest is in its batteries.
            long[] stored = meta instanceof MTEBasicBatteryBuffer buffer
                    ? buffer.getStoredEnergy()
                    : new long[] {tile.getUniversalEnergyStored(), tile.getUniversalEnergyCapacity()};
            power.put("stored", stored[0]);
            power.put("capacity", stored[1]);
            out.put("power", power);
        }
        if (tile.wasShutdown()
                && !Stacks.plain(tile.getLastShutDownReason().getDisplayString())
                        .isEmpty())
            problems.add("it stopped by itself: "
                    + Stacks.plain(tile.getLastShutDownReason().getDisplayString()));
        else if (!tile.isAllowedToWork()) problems.add("switched off");
        if (meta instanceof MTEBasicMachine basic) {
            if (basic.mMaxProgresstime > 0) {
                var makes = new ArrayList<Object>();
                for (ItemStack stack : basic.mOutputItems) if (Stacks.isReal(stack)) makes.add(amount(stack));
                if (basic.mOutputFluid != null) makes.add(amount(basic.mOutputFluid));
                out.put(
                        "running",
                        Map.of(
                                "ticks",
                                Math.max(0, basic.mProgresstime),
                                "of",
                                basic.mMaxProgresstime,
                                "eut",
                                basic.mEUt,
                                "makes",
                                makes));
            }
            var waiting = new ArrayList<Object>();
            for (int slot = basic.getInputSlot(); slot < basic.getInputSlot() + basic.mInputSlotCount; slot++)
                if (Stacks.isReal(basic.getStackInSlot(slot))) waiting.add(amount(basic.getStackInSlot(slot)));
            out.put("waiting", waiting);
            var made = new ArrayList<Object>();
            for (int slot = basic.getOutputSlot(); slot < basic.getOutputSlot() + basic.mOutputItems.length; slot++)
                if (Stacks.isReal(basic.getStackInSlot(slot))) made.add(amount(basic.getStackInSlot(slot)));
            out.put("made", made);
            if (basic.mProgresstime < 0 || basic.mStuttering && basic.mMaxProgresstime > 0)
                problems.add("not enough power");
            if (basic.mOutputBlocked > 0 && basic.mMaxProgresstime == 0) problems.add("its output is full");
        } else if (meta instanceof MTEMultiBlockBase multi) {
            if (multi.mMaxProgresstime > 0) {
                var makes = new ArrayList<Object>();
                if (multi.mOutputItems != null)
                    for (ItemStack stack : multi.mOutputItems) if (Stacks.isReal(stack)) makes.add(amount(stack));
                if (multi.mOutputFluids != null)
                    for (FluidStack fluid : multi.mOutputFluids) if (fluid != null) makes.add(amount(fluid));
                long eut = Math.abs(
                        multi instanceof MTEExtendedPowerMultiBlockBase<?> extended ? extended.lEUt : multi.mEUt);
                boolean isSteam = multi instanceof MTESteamMultiBlockBase<?>;
                out.put(
                        "running",
                        Map.of(
                                "ticks",
                                multi.mProgresstime,
                                "of",
                                multi.mMaxProgresstime,
                                "eut",
                                isSteam ? 0 : eut,
                                "makes",
                                makes));
                // They use a litre where others use an EU.
                if (isSteam) out.put("burns", Map.of("item", "fluid:steam", "now", eut * 20));
            }
            if (!multi.mMachine && multi.getmStartUpCheck() >= 0)
                problems.add("it was loaded a few seconds ago, and hasn't checked its structure yet");
            else if (!multi.mMachine) problems.add("its structure is incomplete");
            else if (multi.getRepairStatus() < multi.getIdealStatus())
                problems.add("needs maintenance, " + (multi.getIdealStatus() - multi.getRepairStatus()) + " problems");
            if (multi.mMaxProgresstime == 0
                    && multi.mMachine
                    && !multi.getCheckRecipeResult().wasSuccessful())
                problems.add(
                        "last try: " + Stacks.plain(multi.getCheckRecipeResult().getDisplayString()));
        } else if (meta instanceof MTEBrickedBlastFurnace bricks) {
            // It's no MTEMultiBlockBase, and needs neither power nor fuel in a slot of its own.
            if (bricks.mMaxProgresstime > 0) {
                var makes = new ArrayList<Object>();
                for (ItemStack stack : bricks.mOutputItems) if (Stacks.isReal(stack)) makes.add(amount(stack));
                out.put(
                        "running",
                        Map.of("ticks", bricks.mProgresstime, "of", bricks.mMaxProgresstime, "eut", 0, "makes", makes));
            }
            if (!bricks.mMachine) problems.add("its structure is incomplete");
        } else if (meta instanceof MTEBoiler boiler) {
            var heat = new LinkedHashMap<String, Object>();
            heat.put("temperature", boiler.mTemperature);
            // Its getter isn't public for all of them. A solar one makes less with age.
            if (boiler instanceof MTEBoilerSolar solar) {
                heat.put("steam", solar.getProductionPerSecond());
                heat.put("steamWhenNew", solar.getMaxOutputPerSecond());
            }
            out.put("boiler", heat);
            if (boiler.mTemperature <= 100) problems.add("too cold to make steam");
            if (boiler.mHadNoWater) problems.add("hot without water, and explodes when it gets some");
        } else if (meta instanceof MTEBasicGenerator generator && generator.mFluid == null) {
            // Some burn items.
            if (generator.getStackInSlot(generator.getInputSlot()) == null) problems.add("no fuel");
        } else if (meta instanceof MTEBasicGenerator generator) {
            long fuel = generator.getFuelValue(generator.mFluid, true),
                    each = generator.consumedFluidPerOperation(generator.mFluid);
            if (fuel > 0 && each > 0) {
                var burns = new LinkedHashMap<String, Object>();
                burns.put("item", "fluid:" + generator.mFluid.getFluid().getName());
                burns.put("now", tile.getAverageElectricOutput() * 20 * each / fuel);
                burns.put("most", generator.maxEUOutput() * 20 * each / fuel);
                out.put("burns", burns);
            }
        }
        if (!problems.isEmpty()) out.put("problems", problems);
        else if (!out.containsKey("running")
                && (meta instanceof MTEBasicMachine
                        || meta instanceof MTEMultiBlockBase
                        || meta instanceof MTEBrickedBlastFurnace)) out.put("idle", true);
    }
}
