package dev.gtnhassistant.server;

import com.google.gson.JsonElement;
import com.google.gson.JsonObject;
import dev.gtnhassistant.Api;
import java.io.ByteArrayOutputStream;
import java.io.IOException;
import java.util.ArrayList;
import java.util.Base64;
import java.util.HashSet;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Set;
import java.util.zip.DeflaterOutputStream;
import net.minecraft.network.play.server.S21PacketChunkData;
import net.minecraft.server.MinecraftServer;
import net.minecraft.world.ChunkCoordIntPair;
import net.minecraft.world.WorldServer;
import net.minecraft.world.chunk.Chunk;
import net.minecraft.world.chunk.storage.AnvilChunkLoader;
import net.minecraftforge.common.DimensionManager;

/** Makes land nobody has been to, the way walking there does, and gives it as a client would get it. */
final class Explore {
    private static final int MOST_CHUNKS = 64;
    /** Of each tick. It always does one chunk, however long that takes. */
    private static final long MOST_NANOS = 35_000_000;

    /** What the game sends a client for a chunk: the data, and which parts of the chunk are in it. */
    private record Land(ChunkCoordIntPair at, boolean made, S21PacketChunkData.Extracted sent) {}

    private Explore() {}

    /**
     * {@code {"dimension", "chunks": [[x, z]]}}: loads these, and makes the ones that aren't there yet, a few each tick.
     * The world keeps them for good.
     */
    static Object chunks(Api api, JsonObject request) throws Exception {
        int dimension = request.get("dimension").getAsInt();
        var wanted = new ArrayList<ChunkCoordIntPair>();
        for (JsonElement each : request.getAsJsonArray("chunks")) {
            var at = each.getAsJsonArray();
            wanted.add(new ChunkCoordIntPair(at.get(0).getAsInt(), at.get(1).getAsInt()));
        }
        if (wanted.size() > MOST_CHUNKS) throw new Api.Refused(400, "At most " + MOST_CHUNKS + " chunks at once");
        var lands = new ArrayList<Land>();
        while (lands.size() < wanted.size())
            lands.addAll(api.onGameThread(() -> some(dimension, wanted.subList(lands.size(), wanted.size()))));
        var out = new ArrayList<Object>();
        for (Land land : lands) out.add(written(land));
        return java.util.Map.of("chunks", out);
    }

    private static List<Land> some(int dimension, List<ChunkCoordIntPair> wanted) throws Api.Refused {
        if (!DimensionManager.isDimensionRegistered(dimension))
            throw new Api.Refused(404, "There's no dimension " + dimension);
        WorldServer world = MinecraftServer.getServer().worldServerForDimension(dimension);
        if (world.provider.hasNoSky)
            throw new Api.Refused(
                    409,
                    "Dimension " + dimension
                            + " has a roof, so there's no map of it from above. Nothing was generated");
        var chunks = world.theChunkProviderServer;
        long end = System.nanoTime() + MOST_NANOS;
        var out = new ArrayList<Land>();
        Set<ChunkCoordIntPair> brought = new HashSet<>();
        for (ChunkCoordIntPair at : wanted) {
            if (!out.isEmpty() && System.nanoTime() > end) break;
            boolean loaded = chunks.chunkExists(at.chunkXPos, at.chunkZPos);
            boolean there = isGenerated(world, at);
            Chunk chunk = chunks.loadChunk(at.chunkXPos, at.chunkZPos);
            if (!loaded) brought.add(at);
            // One at the edge of what's there has ground, but nothing on or in it yet.
            boolean made = !there || !chunk.isTerrainPopulated;
            // Trees, ores and snow only come once the chunks to the east and south are there too, and the ones to the
            // north and west put theirs in half of this one.
            for (int x = at.chunkXPos - 1; x <= at.chunkXPos + 1; x++)
                for (int z = at.chunkZPos - 1; z <= at.chunkZPos + 1; z++) {
                    if (chunks.chunkExists(x, z)) continue;
                    chunks.loadChunk(x, z);
                    brought.add(new ChunkCoordIntPair(x, z));
                }
            if (!chunk.isTerrainPopulated) chunk.populateChunk(chunks, chunks, at.chunkXPos, at.chunkZPos);
            out.add(new Land(at, made, S21PacketChunkData.func_149269_a(chunk, true, 65535)));
        }
        // Only the ones that weren't loaded before. The game saves them when it lets go of them.
        for (ChunkCoordIntPair at : brought) {
            if (!world.getPlayerManager().func_152621_a(at.chunkXPos, at.chunkZPos))
                chunks.unloadChunksIfNotNearSpawn(at.chunkXPos, at.chunkZPos);
        }
        return out;
    }

    private static Object written(Land land) throws IOException {
        var bytes = new ByteArrayOutputStream();
        try (var out = new DeflaterOutputStream(bytes)) {
            out.write(land.sent.field_150282_a);
        }
        var out = new LinkedHashMap<String, Object>();
        out.put("at", List.of(land.at.chunkXPos, land.at.chunkZPos));
        out.put("made", land.made);
        out.put("parts", land.sent.field_150280_b);
        out.put("more", land.sent.field_150281_c);
        out.put("data", Base64.getEncoder().encodeToString(bytes.toByteArray()));
        return out;
    }

    /** Whether it's there already. Asking the game for it would make it. */
    static boolean isGenerated(WorldServer world, ChunkCoordIntPair at) {
        return world.theChunkProviderServer.chunkExists(at.chunkXPos, at.chunkZPos)
                || world.theChunkProviderServer.currentChunkLoader instanceof AnvilChunkLoader saved
                        && saved.chunkExists(world, at.chunkXPos, at.chunkZPos);
    }
}
