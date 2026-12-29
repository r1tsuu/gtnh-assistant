package dev.gtnhassistant.client;

import com.hfstudio.guidenh.guide.scene.level.GuidebookLevel;
import dev.gtnhassistant.client.Pictures.Built;
import dev.gtnhassistant.client.Pictures.Spot;
import gregtech.api.interfaces.metatileentity.IMetaTileEntity;
import gregtech.api.interfaces.tileentity.IGregTechTileEntity;
import gregtech.api.metatileentity.MetaPipeEntity;
import gregtech.api.metatileentity.implementations.MTEFluidPipe;
import gregtech.api.metatileentity.implementations.MTEHatch;
import gregtech.api.metatileentity.implementations.MTEHatchInputBus;
import gregtech.api.metatileentity.implementations.MTEHatchOutput;
import gregtech.api.metatileentity.implementations.MTEHatchOutputBus;
import gregtech.api.metatileentity.implementations.MTEItemPipe;
import gregtech.api.metatileentity.implementations.MTEMultiBlockBase;
import java.util.ArrayDeque;
import java.util.ArrayList;
import java.util.HashMap;
import java.util.HashSet;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import net.minecraftforge.common.util.ForgeDirection;

/**
 * The pipes and cables of a picture. Each connects to what it touches and goes with, by the game's own rules, and fluid
 * pipes get the arrows a wrench gives them. The other kinds have none. Ones that already say what they connect to stay
 * as they are.
 */
final class Pipes {
    /** In a pipe's tile: its fluid comes in here from outside the picture. */
    private static final String SOURCE = "gtnhAssistantSource";

    private final GuidebookLevel level;
    private final Map<Spot, Built> blocks;
    private final int lowest;
    private final Map<Spot, MetaPipeEntity> pipes = new LinkedHashMap<>();

    Pipes(GuidebookLevel level, Map<Spot, Built> blocks, int lowest) {
        this.level = level;
        this.blocks = blocks;
        this.lowest = lowest;
    }

    /** Gives a pipe of each fluid line that has no arrows, since nothing says where its fluid comes in. */
    List<List<Integer>> join() {
        var sources = new ArrayList<Spot>();
        blocks.forEach((spot, built) -> {
            var tag = built.block().getTileTag();
            if (tag == null || tag.hasKey("mConnections") || !(machine(spot) instanceof MetaPipeEntity pipe)) return;
            pipes.put(spot, pipe);
            if (tag.getBoolean(SOURCE)) sources.add(spot);
            tag.removeTag(SOURCE);
        });
        pipes.forEach((spot, pipe) -> {
            for (var side : ForgeDirection.VALID_DIRECTIONS) {
                var next = spot.next(side);
                if (tile(next) && takes(machine(next), pipe, side.getOpposite())) pipe.connect(side);
            }
        });
        var unmarked = point(sources);
        pipes.forEach((spot, pipe) -> {
            var tag = blocks.get(spot).block().getTileTag();
            tag.setByte("mConnections", pipe.mConnections);
            if (pipe instanceof MTEFluidPipe fluid) tag.setByte("mDisableInput", fluid.mDisableInput);
        });
        return unmarked;
    }

    /** Points the arrows away from where the fluid comes in. An arrow is a side that lets nothing back in. */
    private List<List<Integer>> point(List<Spot> sources) {
        pipes.forEach((spot, pipe) -> {
            if (!(pipe instanceof MTEFluidPipe) || sources.contains(spot)) return;
            for (var side : ForgeDirection.VALID_DIRECTIONS)
                if (pipe.isConnectedAtSide(side) && machine(spot.next(side)) instanceof MTEHatchOutput) {
                    sources.add(spot);
                    return;
                }
        });
        var far = walk(sources);
        far.forEach((spot, steps) -> {
            if (!(pipes.get(spot) instanceof MTEFluidPipe pipe)) return;
            for (var side : ForgeDirection.VALID_DIRECTIONS) {
                if (!pipe.isConnectedAtSide(side)) continue;
                var next = spot.next(side);
                boolean on = far.containsKey(next)
                        ? far.get(next) > steps
                        : machine(next) instanceof MTEHatch hatch && !(hatch instanceof MTEHatchOutput);
                if (on) pipe.mDisableInput = (byte) (pipe.mDisableInput | side.flag);
            }
        });
        var unmarked = new ArrayList<List<Integer>>();
        var seen = new HashSet<>(far.keySet());
        pipes.forEach((spot, pipe) -> {
            if (!(pipe instanceof MTEFluidPipe) || seen.contains(spot)) return;
            unmarked.add(spot.list());
            seen.addAll(walk(List.of(spot)).keySet());
        });
        return unmarked;
    }

    /** Every pipe that's connected to one of these, with how many pipes away it is. */
    private Map<Spot, Integer> walk(List<Spot> from) {
        var far = new HashMap<Spot, Integer>();
        for (Spot spot : from) far.put(spot, 0);
        var left = new ArrayDeque<>(from);
        while (!left.isEmpty()) {
            var spot = left.poll();
            for (var side : ForgeDirection.VALID_DIRECTIONS) {
                var next = spot.next(side);
                if (pipes.containsKey(next)
                        && pipes.get(spot).isConnectedAtSide(side)
                        && far.putIfAbsent(next, far.get(spot) + 1) == null) left.add(next);
            }
        }
        return far;
    }

    /** Leaves out what the game connects but what does nothing: a hatch only works at its front, a controller nowhere. */
    private static boolean takes(IMetaTileEntity machine, MetaPipeEntity pipe, ForgeDirection side) {
        if (machine instanceof MTEMultiBlockBase) return false;
        if (!(machine instanceof MTEHatch hatch)) return true;
        boolean bus = hatch instanceof MTEHatchInputBus || hatch instanceof MTEHatchOutputBus;
        return hatch.getBaseMetaTileEntity().getFrontFacing() == side && bus == pipe instanceof MTEItemPipe;
    }

    private boolean tile(Spot spot) {
        return blocks.containsKey(spot) && level.getTileEntity(spot.x(), spot.y() - lowest, spot.z()) != null;
    }

    private IMetaTileEntity machine(Spot spot) {
        return blocks.containsKey(spot)
                        && level.getTileEntity(spot.x(), spot.y() - lowest, spot.z())
                                instanceof IGregTechTileEntity tile
                ? tile.getMetaTileEntity()
                : null;
    }
}
