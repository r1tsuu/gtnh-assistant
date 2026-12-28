package dev.gtnhassistant.server;

import com.google.gson.JsonObject;
import java.nio.charset.StandardCharsets;
import java.util.Map;
import java.util.UUID;
import serverutils.data.ServerUtilitiesPlayerData;
import serverutils.lib.data.ForgePlayer;
import serverutils.lib.data.ForgeTeam;
import serverutils.lib.data.TeamType;
import serverutils.lib.data.Universe;
import serverutils.lib.math.BlockDimPos;

/** Players that ServerUtilities knows, without a game for each. */
final class PlaygroundClaims {
    private PlaygroundClaims() {}

    /** {@code {"name", "home": [x, y, z]}}: a player who isn't online, with a team of their own and one home. */
    static Object settle(JsonObject request) {
        String name = request.get("name").getAsString();
        var universe = Universe.get();
        var player = new ForgePlayer(universe, UUID.nameUUIDFromBytes(name.getBytes(StandardCharsets.UTF_8)), name);
        universe.players.put(player.getId(), player);
        // Chunks of this kind stay loaded with nobody online.
        var team = new ForgeTeam(universe, universe.generateTeamUID((short) 0), name.toLowerCase(), TeamType.SERVER);
        team.owner = player;
        player.team = team;
        universe.addTeam(team);
        universe.clearCache();
        var at = request.getAsJsonArray("home");
        ServerUtilitiesPlayerData.get(player).homes.set("mine", new BlockDimPos(at.get(0).getAsInt(), at.get(1).getAsInt(), at.get(2).getAsInt(), 0), 0, 0);
        player.markDirty();
        team.markDirty();
        return Map.of("team", team.getId());
    }
}
