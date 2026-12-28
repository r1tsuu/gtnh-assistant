package dev.gtnhassistant.playground;

import com.google.gson.JsonArray;
import com.google.gson.JsonObject;
import com.sinthoras.visualprospecting.VisualProspecting_API;
import gregtech.common.ores.OreManager;
import java.util.List;
import java.util.Map;
import java.util.TreeMap;
import net.minecraft.entity.player.EntityPlayerMP;
import net.minecraft.init.Blocks;
import net.minecraft.world.WorldServer;
import net.minecraft.world.storage.ThreadedFileIOBase;
import net.minecraftforge.common.DimensionManager;

/** Lets the player find ore veins, and mines known amounts out of them, to see whether the assistant notices. */
public final class Digging {
    private Digging() {}

    /** {@code {"dimension", "x", "z", "radius"}}: generates the land there, and puts all of its veins on the player's map. */
    public static Object find(JsonObject request, EntityPlayerMP player) throws Exception {
        WorldServer world = world(request);
        int x = request.get("x").getAsInt(), z = request.get("z").getAsInt(), radius = request.get("radius").getAsInt();
        for (int cx = (x - radius) >> 4; cx <= (x + radius) >> 4; cx++) for (int cz = (z - radius) >> 4; cz <= (z + radius) >> 4; cz++) world.theChunkProviderServer.loadChunk(cx, cz);
        save(world);
        var veins = VisualProspecting_API.LogicalServer.prospectOreVeinsWithinRadius(world.provider.dimensionId, x, z, radius);
        VisualProspecting_API.LogicalServer.sendProspectionResultsToClient(player, veins, List.of());
        return Map.of("veins", veins.size());
    }

    /**
     * {@code {"dimension", "from": [x, y, z], "to": [x, y, z], "stone"}}: takes out every ore from one corner to the
     * other, both included, and the rest too with {@code stone}. Gives how many there were of each.
     */
    public static Object dig(JsonObject request) throws Exception {
        WorldServer world = world(request);
        JsonArray from = request.getAsJsonArray("from"), to = request.getAsJsonArray("to");
        boolean stone = request.get("stone").getAsBoolean();
        var ores = new TreeMap<String, Integer>();
        for (int x = from.get(0).getAsInt(); x <= to.get(0).getAsInt(); x++) for (int z = from.get(2).getAsInt(); z <= to.get(2).getAsInt(); z++) for (int y = from.get(1).getAsInt(); y <= to.get(1).getAsInt(); y++) {
            boolean ore = false;
            try (var info = OreManager.getOreInfo(world, x, y, z)) {
                ore = info != null && !info.isSmall && info.isNatural;
                if (ore) ores.merge(info.material.getInternalName(), 1, Integer::sum);
            }
            if (ore || stone) world.setBlock(x, y, z, Blocks.air, 0, 2);
        }
        save(world);
        return Map.of("ores", ores);
    }

    private static WorldServer world(JsonObject request) {
        int dimension = request.get("dimension").getAsInt();
        if (DimensionManager.getWorld(dimension) == null) DimensionManager.initDimension(dimension);
        return DimensionManager.getWorld(dimension);
    }

    private static void save(WorldServer world) throws Exception {
        boolean was = world.levelSaving;
        world.levelSaving = false;
        world.saveAllChunks(true, null);
        ThreadedFileIOBase.threadedIOInstance.waitForFinish();
        world.levelSaving = was;
    }
}
