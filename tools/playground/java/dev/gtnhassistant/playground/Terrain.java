package dev.gtnhassistant.playground;

import java.util.Arrays;
import java.util.List;
import java.util.Map;
import java.util.Set;
import net.minecraft.block.Block;
import net.minecraft.block.material.Material;
import net.minecraft.init.Blocks;
import net.minecraft.inventory.IInventory;
import net.minecraft.tileentity.TileEntity;
import net.minecraft.world.MinecraftException;
import net.minecraft.world.WorldServer;
import net.minecraft.world.biome.BiomeGenBase;
import net.minecraft.world.storage.ThreadedFileIOBase;

/** The land that scenes stand on: a real GTNH world, with a level place in it for the base. */
public final class Terrain {
    private static final Set<Material> GROUND = Set.of(Material.grass, Material.ground, Material.rock, Material.sand, Material.clay);
    /** How far the slopes around a level place go. */
    private static final int SLOPE = 12;
    private static final long TURN = 3_000_000_000L;

    private Terrain() {}

    /** Generates the chunks around 0, 0 for a few seconds, from where the last call got to. After the last one, all of it is on the disk and stays as it is. */
    public static Object generate(WorldServer world, int radius, int from) throws MinecraftException, InterruptedException {
        int side = radius * 2 + 1, next = from;
        long end = System.nanoTime() + TURN;
        for (; next < side * side && System.nanoTime() < end; next++) world.theChunkProviderServer.loadChunk(next / side - radius, next % side - radius);
        if (next == side * side) {
            world.levelSaving = false;
            world.saveAllChunks(true, null);
            ThreadedFileIOBase.threadedIOInstance.waitForFinish();
            // Until the next start, or the scene is built. Someone is about to copy it.
            world.levelSaving = true;
        }
        return Map.of("next", next, "of", side * side);
    }

    /** Makes a place level, with slopes around it, and nothing on it or hidden under it. Gives the first air above it. */
    static int level(WorldServer world, int west, int north, int east, int south) {
        int[] heights = new int[(east - west + 1) * (south - north + 1)];
        int next = 0;
        for (int x = west; x <= east; x++) for (int z = north; z <= south; z++) heights[next++] = ground(world, x, z);
        Arrays.sort(heights);
        int floor = heights[heights.length / 2] + 1;
        for (int x = west - SLOPE; x <= east + SLOPE; x++) for (int z = north - SLOPE; z <= south + SLOPE; z++) {
            int away = Math.max(Math.max(west - x, x - east), Math.max(north - z, z - south));
            int old = ground(world, x, z);
            int top = Math.max(floor - 1 - Math.max(away, 0), Math.min(floor - 1 + Math.max(away, 0), old));
            if (away > 0 && top == old) continue;
            BiomeGenBase biome = world.getBiomeGenForCoords(x, z);
            for (int y = Math.max(world.getHeightValue(x, z), old) + 1; y > top; y--) world.setBlock(x, y, z, Blocks.air, 0, 2);
            for (int y = Math.min(old, top - 3); y < top; y++) world.setBlock(x, y, z, biome.fillerBlock, 0, 2);
            world.setBlock(x, top, z, biome.topBlock, 0, 2);
        }
        // A dungeon's chests would count as the player's.
        for (Object each : List.copyOf(world.loadedTileEntityList)) {
            var tile = (TileEntity) each;
            if (tile instanceof IInventory && tile.xCoord >= west && tile.xCoord <= east && tile.zCoord >= north && tile.zCoord <= south) world.setBlock(tile.xCoord, tile.yCoord, tile.zCoord, Blocks.stone, 0, 2);
        }
        return floor;
    }

    /** The highest block that's land, under any trees and water. */
    private static int ground(WorldServer world, int x, int z) {
        int y = world.getHeightValue(x, z);
        for (; y > 1; y--) {
            Block block = world.getBlock(x, y, z);
            if (GROUND.contains(block.getMaterial()) && block.isOpaqueCube()) break;
        }
        return y;
    }
}
