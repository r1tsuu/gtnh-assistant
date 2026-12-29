package dev.gtnhassistant.server;

import com.google.gson.JsonObject;
import dev.gtnhassistant.Api;
import java.util.ArrayList;
import java.util.HashMap;
import java.util.LinkedHashMap;
import java.util.LinkedHashSet;
import java.util.List;
import java.util.Locale;
import java.util.Map;
import java.util.OptionalInt;
import java.util.Set;
import java.util.UUID;
import net.minecraft.command.ICommand;
import net.minecraft.entity.player.EntityPlayerMP;
import net.minecraft.server.MinecraftServer;
import net.minecraft.world.ChunkCoordIntPair;
import net.minecraft.world.WorldServer;
import net.minecraftforge.common.DimensionManager;
import serverutils.ServerUtilitiesConfig;
import serverutils.ServerUtilitiesPermissions;
import serverutils.data.ClaimResult;
import serverutils.data.ClaimedChunk;
import serverutils.data.ClaimedChunks;
import serverutils.data.ServerUtilitiesPlayerData;
import serverutils.data.ServerUtilitiesTeamData;
import serverutils.lib.data.ForgePlayer;
import serverutils.lib.data.TeamType;
import serverutils.lib.data.Universe;
import serverutils.lib.math.BlockDimPos;
import serverutils.lib.math.ChunkDimPos;

/**
 * ServerUtilities' homes, and the chunks a team has claimed and keeps loaded. Changes go through its own code, with the
 * limits it has for the player. Only loaded with the mod. Everything here runs on the server thread.
 */
final class Claims {
    private static final int MOST_CHUNKS = 1024;

    private Claims() {}

    private record Home(String name, List<Integer> position, int dimension) {
        static Home of(String name, BlockDimPos at) {
            return new Home(name, List.of(at.posX, at.posY, at.posZ), at.dim);
        }
    }

    private record Chunk(int x, int z, int dimension, boolean loaded, boolean running) {}

    /** What each home's place was before the last change to it here, so that it can be put back. */
    private static final Map<UUID, Map<String, BlockDimPos>> before = new HashMap<>();

    static void clear() {
        before.clear();
    }

    /** Someone who has been on this server, online or not. Without a name, the only one online. */
    private static ForgePlayer player(JsonObject request) throws Api.Refused {
        String name = ServerHalf.text(request, "player");
        if (!Universe.loaded()) throw new Api.Refused(503, "ServerUtilities is still loading");
        if (name == null) return Universe.get().getPlayer(World.online(null));
        // It also takes the start of a name, which could be someone else.
        for (ForgePlayer each : Universe.get().getPlayers()) if (each.getName().equalsIgnoreCase(name)) return each;
        throw new Api.Refused(404, name + " hasn't been on this server");
    }

    private static int mostHomes(ForgePlayer player) {
        return ServerUtilitiesConfig.commands.home
                ? player.getRankConfig(ServerUtilitiesPermissions.HOMES_MAX).getInt()
                : 0;
    }

    /** {@code {"player": optional}} */
    static Object read(JsonObject request) throws Api.Refused {
        ForgePlayer player = player(request);
        var out = new LinkedHashMap<String, Object>();
        var homes = ServerUtilitiesPlayerData.get(player).homes;
        out.put("player", player.getName());
        out.put(
                "homes",
                homes.list().stream()
                        .map(name -> Home.of(name, homes.get(name)))
                        .toList());
        out.put("mostHomes", mostHomes(player));
        out.put("acrossDimensions", player.hasPermission(ServerUtilitiesPermissions.HOMES_CROSS_DIM));
        // Minecraft keeps the land around the world's spawn as long as the overworld is loaded, unless Forge is told
        // not to.
        WorldServer overworld = MinecraftServer.getServer().worldServerForDimension(0);
        if (overworld.provider.canRespawnHere() && DimensionManager.shouldLoadSpawn(0))
            out.put("spawn", List.of(overworld.getSpawnPoint().posX, overworld.getSpawnPoint().posZ));
        // Without claims, nothing can be loaded either.
        if (!ClaimedChunks.isActive()) return out;
        out.put("loading", ServerUtilitiesConfig.world.chunk_loading);
        out.put("chunks", List.of());
        if (!player.hasTeam()) return out;
        var data = ServerUtilitiesTeamData.get(player.team);
        out.put(
                "mostClaimed",
                player.hasPermission(ServerUtilitiesPermissions.CLAIMS_BYPASS_LIMITS)
                        ? null
                        : data.getMaxClaimChunks());
        out.put("mostLoaded", data.getMaxChunkloaderChunks());
        out.put(
                "offline",
                player.team.type == TeamType.SERVER
                        || player.team.anyMemberHasPermission(ServerUtilitiesPermissions.CHUNKLOADER_LOAD_OFFLINE));
        out.put(
                "chunks",
                claimed(player).stream()
                        .map(chunk -> {
                            ChunkDimPos at = chunk.getPos();
                            return new Chunk(at.posX, at.posZ, at.dim, chunk.isLoaded(), isKept(at));
                        })
                        .toList());
        return out;
    }

    private static Set<ClaimedChunk> claimed(ForgePlayer player) {
        return ClaimedChunks.instance.getTeamChunks(player.team, OptionalInt.empty(), true);
    }

    /** Whether Forge keeps it loaded with nobody near. That's what counts for the machines in it. */
    private static boolean isKept(ChunkDimPos at) {
        WorldServer world = DimensionManager.getWorld(at.dim);
        return world != null && world.getPersistentChunks().containsKey(new ChunkCoordIntPair(at.posX, at.posZ));
    }

    /**
     * {@code {"player": optional, "home", "action": "set" | "delete" | "restore"}}. A home is only set where the player
     * stands, as with the command, and {@code restore} puts one back where it was before the last change.
     */
    static Object home(JsonObject request) throws Api.Refused {
        ForgePlayer player = player(request);
        String name = request.get("home").getAsString().toLowerCase(Locale.ROOT);
        // The command takes it as one word.
        if (!name.matches("\\S{1,40}")) throw new Api.Refused(400, "A home's name is one word of up to 40 letters");
        String action = request.get("action").getAsString();
        var homes = ServerUtilitiesPlayerData.get(player).homes;
        BlockDimPos old = homes.get(name);
        var changed = before.computeIfAbsent(player.getId(), id -> new HashMap<>());
        BlockDimPos now = null;
        switch (action) {
            case "delete" -> {
                allowed(player, "delhome");
                if (old == null) throw new Api.Refused(404, "There's no home called " + name);
                homes.set(name, null);
            }
            case "set" -> {
                allowed(player, "sethome");
                hasRoom(player, homes.size(), old);
                EntityPlayerMP here = World.online(player.getName());
                now = new BlockDimPos(here);
                homes.set(name, now, here.rotationYaw, here.rotationPitch);
            }
            case "restore" -> {
                allowed(player, "sethome");
                if (!changed.containsKey(name))
                    throw new Api.Refused(404, name + " hasn't been changed here since the server started");
                now = changed.get(name);
                if (now != null) hasRoom(player, homes.size(), old);
                homes.set(name, now);
            }
            default -> throw new Api.Refused(400, "The action is set, delete or restore");
        }
        changed.put(name, old);
        player.markDirty();
        var out = new LinkedHashMap<String, Object>();
        if (old != null) out.put("before", Home.of(name, old));
        if (now != null) out.put("now", Home.of(name, now));
        out.put("homes", homes.size());
        out.put("mostHomes", mostHomes(player));
        return out;
    }

    /** A rank can take a command away. Without the player there, only the setting for everyone can be checked. */
    private static void allowed(ForgePlayer player, String command) throws Api.Refused {
        var known = (ICommand)
                MinecraftServer.getServer().getCommandManager().getCommands().get(command);
        if (known == null || player.isOnline() && !known.canCommandSenderUseCommand(player.getPlayer()))
            throw new Api.Refused(403, "This server doesn't let them use /" + command);
    }

    private static void hasRoom(ForgePlayer player, int count, BlockDimPos old) throws Api.Refused {
        int most = mostHomes(player);
        if (most <= 0) throw new Api.Refused(403, "They can't have homes on this server");
        if (count >= most && old == null)
            throw new Api.Refused(
                    409,
                    "They have " + count + (count == 1 ? " home" : " homes")
                            + " already, and can't have more. Setting one of those moves it here");
    }

    /**
     * {@code {"player": optional, "dimension", "chunks": [[x, z]], "load"}}, in chunk coordinates. Loading one claims it
     * first, as ServerUtilities' own map does, and unloading one leaves it claimed. When they don't all fit, none change.
     */
    static Object load(JsonObject request) throws Api.Refused {
        ForgePlayer player = player(request);
        if (!ClaimedChunks.isActive()) throw new Api.Refused(403, "Claiming chunks is turned off on this server");
        if (!player.hasTeam())
            throw new Api.Refused(
                    409,
                    player.getName()
                            + " has no team in ServerUtilities, and only a team can claim chunks. They make one with the button in their inventory");
        int dimension = request.get("dimension").getAsInt();
        boolean load = request.get("load").getAsBoolean();
        var spots = new LinkedHashSet<ChunkCoordIntPair>();
        for (var each : request.getAsJsonArray("chunks"))
            spots.add(new ChunkCoordIntPair(
                    each.getAsJsonArray().get(0).getAsInt(),
                    each.getAsJsonArray().get(1).getAsInt()));
        if (spots.size() > MOST_CHUNKS) throw new Api.Refused(400, "That's more than " + MOST_CHUNKS + " chunks");

        var claims = ClaimedChunks.instance;
        // One that was only just claimed isn't on the map yet.
        claims.processQueue();
        var done = new ArrayList<List<Integer>>();
        var claimed = new ArrayList<List<Integer>>();
        var already = new ArrayList<List<Integer>>();
        var refused = new LinkedHashMap<String, List<List<Integer>>>();
        var wanted = new ArrayList<ChunkDimPos>();
        WorldServer world = load ? worldFor(dimension) : null;
        int unclaimed = 0;
        for (ChunkCoordIntPair spot : spots) {
            var at = new ChunkDimPos(spot, dimension);
            var place = List.of(at.posX, at.posZ);
            ClaimedChunk chunk = claims.getChunk(at);
            if (chunk != null && !chunk.getTeam().equalsTeam(player.team)) refuse(refused, "another team's", place);
            else if (chunk == null ? !load : chunk.isLoaded() == load) already.add(place);
            else if (load && !Explore.isGenerated(world, spot))
                refuse(refused, "not generated yet, so nobody has been there", place);
            else {
                wanted.add(at);
                if (chunk == null) unclaimed++;
            }
        }
        if (load) {
            var data = ServerUtilitiesTeamData.get(player.team);
            var ours = claimed(player);
            int loaded = (int) ours.stream().filter(ClaimedChunk::isLoaded).count();
            if (!wanted.isEmpty()) fits("loaded", loaded, wanted.size(), data.getMaxChunkloaderChunks());
            if (unclaimed > 0 && !player.hasPermission(ServerUtilitiesPermissions.CLAIMS_BYPASS_LIMITS))
                fits("claimed", ours.size(), unclaimed, data.getMaxClaimChunks());
        }
        for (ChunkDimPos at : wanted) {
            var place = List.of(at.posX, at.posZ);
            if (!load) {
                if (claims.unloadChunk(player, at)) done.add(place);
                continue;
            }
            ClaimResult result = claims.claimChunk(player, at);
            claims.processQueue();
            if (result == ClaimResult.SUCCESS) claimed.add(place);
            else if (result != ClaimResult.ALREADY_CLAIMED) {
                refuse(
                        refused,
                        result == ClaimResult.DIMENSION_BLOCKED
                                ? "in a dimension where claiming is off"
                                : "not allowed to be claimed",
                        place);
                continue;
            }
            if (claims.loadChunk(player, player.team, at)) done.add(place);
            else refuse(refused, "claimed, but ServerUtilities didn't load it", place);
        }
        return Map.of("changed", done, "claimed", claimed, "already", already, "refused", refused);
    }

    private static void refuse(Map<String, List<List<Integer>>> refused, String why, List<Integer> place) {
        refused.computeIfAbsent(why, each -> new ArrayList<>()).add(place);
    }

    private static void fits(String what, int now, int more, int most) throws Api.Refused {
        if (now + more > most)
            throw new Api.Refused(
                    409,
                    "That's " + more + " more " + what + " chunks, and the team has " + now + " of the " + most
                            + " it can have. Nothing was changed");
    }

    private static WorldServer worldFor(int dimension) throws Api.Refused {
        if (!ServerUtilitiesConfig.world.chunk_loading)
            throw new Api.Refused(403, "Keeping chunks loaded is turned off on this server");
        if (!DimensionManager.isDimensionRegistered(dimension))
            throw new Api.Refused(404, "There's no dimension " + dimension);
        return MinecraftServer.getServer().worldServerForDimension(dimension);
    }
}
