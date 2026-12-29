package dev.gtnhassistant.client;

import com.google.gson.JsonElement;
import com.google.gson.JsonObject;
import cpw.mods.fml.relauncher.ReflectionHelper;
import dev.gtnhassistant.Api;
import java.io.ByteArrayInputStream;
import java.io.IOException;
import java.util.ArrayDeque;
import java.util.ArrayList;
import java.util.Base64;
import java.util.List;
import java.util.Map;
import java.util.zip.InflaterInputStream;
import journeymap.client.JourneymapClient;
import journeymap.client.cartography.ChunkRenderController;
import journeymap.client.data.DataCache;
import journeymap.client.io.FileHandler;
import journeymap.client.model.ChunkMD;
import journeymap.client.model.MapType;
import journeymap.client.model.RegionCoord;
import journeymap.client.model.RegionImageCache;
import net.minecraft.client.Minecraft;
import net.minecraft.client.multiplayer.ChunkProviderClient;
import net.minecraft.client.multiplayer.WorldClient;
import net.minecraft.util.LongHashMap;
import net.minecraft.world.ChunkCoordIntPair;
import net.minecraft.world.chunk.Chunk;

/**
 * Puts land the player hasn't seen on JourneyMap's map, drawn by JourneyMap itself. Only loaded when the pack has
 * JourneyMap.
 */
final class Mapper {
    /** Of each tick, so the game stays smooth. */
    private static final long MOST_NANOS = 10_000_000;

    /** A chunk as the server sends it. */
    private record Land(int x, int z, int parts, int more, byte[] data) {}

    /** JourneyMap's own one draws on its thread, and has pictures it uses again and again. Making one adds listeners, so it's kept. */
    private static ChunkRenderController renderer;

    private Mapper() {}

    /** {@code {"dimension", "chunks": [{"at", "parts", "more", "data"}]}}, from the server half's explore. */
    static Object draw(Api api, JsonObject request) throws Exception {
        int dimension = request.get("dimension").getAsInt();
        var left = new ArrayDeque<Land>();
        for (JsonElement each : request.getAsJsonArray("chunks")) left.add(read(each.getAsJsonObject()));
        var known = new ArrayList<ChunkCoordIntPair>();
        int drawn = 0;
        try {
            while (!left.isEmpty()) drawn += api.onGameThread(() -> some(dimension, left, known));
        } finally {
            // Once the player is really there, JourneyMap has to look at the chunk they have.
            for (ChunkCoordIntPair at : known) DataCache.instance().invalidateChunkMD(at);
        }
        // Not on the game's thread, since it waits for the files.
        RegionImageCache.instance().flushToDisk(false);
        return Map.of("drawn", drawn);
    }

    private static Land read(JsonObject from) throws IOException {
        var at = from.getAsJsonArray("at");
        try (var in = new InflaterInputStream(new ByteArrayInputStream(
                Base64.getDecoder().decode(from.get("data").getAsString())))) {
            return new Land(
                    at.get(0).getAsInt(),
                    at.get(1).getAsInt(),
                    from.get("parts").getAsInt(),
                    from.get("more").getAsInt(),
                    in.readAllBytes());
        }
    }

    private static int some(int dimension, ArrayDeque<Land> left, List<ChunkCoordIntPair> known) throws Api.Refused {
        var game = Minecraft.getMinecraft();
        if (game.theWorld == null || game.thePlayer == null) throw new Api.Refused(409, "The player isn't in a world");
        if (game.theWorld.provider.dimensionId != dimension)
            throw new Api.Refused(
                    409,
                    "The player isn't in dimension " + dimension
                            + " anymore, and JourneyMap only draws the one they're in");
        if (!JourneymapClient.getInstance().isMapping())
            throw new Api.Refused(409, "JourneyMap isn't mapping right now");
        if (renderer == null) renderer = new ChunkRenderController();
        long end = System.nanoTime() + MOST_NANOS;
        int drawn = 0;
        do {
            if (one(game.theWorld, left.poll(), known)) drawn++;
        } while (!left.isEmpty() && System.nanoTime() < end);
        RegionImageCache.instance().updateTextures(false, true);
        return drawn;
    }

    private static boolean one(WorldClient world, Land land, List<ChunkCoordIntPair> known) {
        LongHashMap chunks = ReflectionHelper.getPrivateValue(
                ChunkProviderClient.class,
                (ChunkProviderClient) world.getChunkProvider(),
                "chunkMapping",
                "field_73236_b");
        long key = ChunkCoordIntPair.chunkXZ2Int(land.x, land.z);
        var there = (Chunk) chunks.getValueByKey(key);
        Chunk chunk = there;
        if (chunk == null) {
            chunk = new Chunk(world, land.x, land.z);
            chunk.fillChunk(land.data, land.parts, land.more, true);
        }
        var seen = new ChunkMD(chunk, true);
        // The next ones look at its height, for their slopes.
        DataCache.instance().addChunkMD(seen);
        known.add(seen.getCoord());
        // The color of grass and water comes from the world, which has to know the biome here. Nothing else runs until
        // it's gone again.
        if (there == null) chunks.add(key, chunk);
        try {
            MapType day = MapType.day(world.provider.dimensionId);
            return renderer.renderChunk(
                    RegionCoord.fromChunkPos(FileHandler.getJMWorldDir(Minecraft.getMinecraft()), day, land.x, land.z),
                    day,
                    seen);
        } finally {
            if (there == null) chunks.remove(key);
        }
    }
}
