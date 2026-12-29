package dev.gtnhassistant.client;

import com.google.gson.JsonArray;
import com.google.gson.JsonElement;
import com.google.gson.JsonObject;
import dev.gtnhassistant.Api;
import java.io.File;
import java.util.ArrayDeque;
import java.util.ArrayList;
import java.util.Deque;
import java.util.HashMap;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import journeymap.api.waypoint.WaypointApi;
import journeymap.client.io.FileHandler;
import journeymap.client.model.Waypoint;
import journeymap.client.waypoint.WaypointStore;
import net.minecraft.client.Minecraft;

/**
 * Changes JourneyMap's waypoints the way its own screens do. Reading them needs no route, since JourneyMap keeps each in
 * a file. Only loaded when the pack has JourneyMap.
 */
final class Waypoints {
    private static final int MOST_UNDO = 20;
    /** What can be undone, the last one first. By folder, since each world has its own. */
    private static final Map<File, Deque<Change>> DONE = new HashMap<>();

    /** Waypoints as JourneyMap writes them. */
    private record Change(List<String> removed, List<String> saved) {}

    private Waypoints() {}

    /**
     * {@code {"remove": [id], "save": [{"from", "name", "position": [x, y, z], "dimension", "dimensions", "color", "shown"}]}}.
     * With {@code from}, it's a changed copy of the waypoint with that ID, and what's left out stays as it was. Without a
     * y, it's the ground where that's loaded. Either all of it is done, or nothing.
     */
    static Object change(JsonObject request) throws Api.Refused {
        ready();
        var remove = new ArrayList<Waypoint>();
        for (JsonElement id : list(request, "remove")) remove.add(byId(id.getAsString()));
        var save = new ArrayList<Waypoint>();
        for (JsonElement each : list(request, "save")) save.add(made(each.getAsJsonObject()));
        free(save, remove);
        apply(remove, save);
        var done = DONE.computeIfAbsent(FileHandler.getWaypointDir(), folder -> new ArrayDeque<>());
        done.push(new Change(written(remove), written(save)));
        if (done.size() > MOST_UNDO) done.removeLast();
        return Map.of("removed", ids(remove), "saved", ids(save));
    }

    /** Takes back the last change here that wasn't yet. If the player has changed one of those since, nothing happens. */
    static Object undo(JsonObject request) throws Api.Refused {
        ready();
        var done = DONE.get(FileHandler.getWaypointDir());
        if (done == null || done.isEmpty())
            throw new Api.Refused(
                    404, "There's nothing to undo in this world. Changes can be undone until the game closes");
        Change last = done.peek();
        var remove = new ArrayList<Waypoint>();
        for (String json : last.saved) {
            Waypoint now = find(Waypoint.fromString(json).getId());
            if (now == null || !now.toString().equals(json))
                throw new Api.Refused(
                        409,
                        "The waypoint " + Waypoint.fromString(json).getName()
                                + " was changed or deleted since. Nothing was undone");
            remove.add(now);
        }
        var save = new ArrayList<Waypoint>();
        for (String json : last.removed) save.add(Waypoint.fromString(json));
        free(save, remove);
        apply(remove, save);
        done.pop();
        return Map.of("removed", ids(remove), "saved", ids(save), "left", done.size());
    }

    private static void apply(List<Waypoint> remove, List<Waypoint> save) {
        for (Waypoint each : remove) WaypointStore.instance().remove(each);
        // Also adds their dimensions to the ones its waypoint screen can filter by, which save alone doesn't.
        if (!save.isEmpty()) WaypointStore.instance().load(save, true);
    }

    private static Waypoint made(JsonObject from) throws Api.Refused {
        Waypoint point;
        int dimension = from.has("dimension") ? from.get("dimension").getAsInt() : 0;
        if (from.has("from")) {
            point = Waypoint.fromString(byId(from.get("from").getAsString()).toString());
            if (from.has("name")) point.setName(from.get("name").getAsString());
        } else {
            point = new Waypoint(
                    from.get("name").getAsString(), 0, 0, 0, java.awt.Color.white, Waypoint.Type.Normal, dimension);
            point.setRandomColor();
        }
        if (from.has("dimensions")) {
            var dimensions = new ArrayList<Integer>();
            for (JsonElement each : from.getAsJsonArray("dimensions")) dimensions.add(each.getAsInt());
            point.setDimensions(dimensions);
        }
        if (from.has("color")) point.setColor(from.get("color").getAsInt());
        if (from.has("shown")) point.setEnable(from.get("shown").getAsBoolean());
        if (from.has("position")) {
            JsonArray at = from.getAsJsonArray("position");
            int x = at.get(0).getAsInt();
            int z = at.get(2).getAsInt();
            // Takes care of the Nether, where JourneyMap keeps eight times the place.
            point.setLocation(
                    x,
                    at.get(1).isJsonNull() ? ground(x, z, dimension) : at.get(1).getAsInt(),
                    z,
                    dimension);
        }
        // Its ID has the name and the place in it, and is the name of its file.
        point.updateId();
        return point;
    }

    private static int ground(int x, int z, int dimension) {
        var world = Minecraft.getMinecraft().theWorld;
        // In the Nether the highest block is its roof.
        boolean seen = world.provider.dimensionId == dimension && !world.provider.hasNoSky;
        // 0 where the client has no land.
        int height = seen ? world.getHeightValue(x, z) : 0;
        return height > 0 ? height : 70;
    }

    /** Two with the same name at the same place would be the same file. */
    private static void free(List<Waypoint> save, List<Waypoint> remove) throws Api.Refused {
        var taken = new LinkedHashMap<String, Waypoint>();
        for (Waypoint each : WaypointStore.instance().getAll()) taken.put(each.getFileName(), each);
        for (Waypoint each : remove) taken.remove(each.getFileName());
        for (Waypoint each : save) {
            if (taken.put(each.getFileName(), each) != null)
                throw new Api.Refused(
                        409,
                        "There's a waypoint called " + each.getName() + " at that place already. Nothing was changed");
        }
    }

    private static Waypoint find(String id) {
        for (Waypoint each : WaypointStore.instance().getAll()) if (each.getId().equals(id)) return each;
        return null;
    }

    private static Waypoint byId(String id) throws Api.Refused {
        Waypoint found = find(id);
        if (found == null)
            throw new Api.Refused(404, "JourneyMap has no waypoint " + id + " in this world. Nothing was changed");
        return found;
    }

    private static Iterable<JsonElement> list(JsonObject request, String name) {
        return request.has(name) ? request.getAsJsonArray(name) : new JsonArray();
    }

    private static List<String> written(List<Waypoint> points) {
        return points.stream().map(Waypoint::toString).toList();
    }

    private static List<String> ids(List<Waypoint> points) {
        return points.stream().map(Waypoint::getId).toList();
    }

    private static void ready() throws Api.Refused {
        var game = Minecraft.getMinecraft();
        if (game.theWorld == null || game.thePlayer == null)
            throw new Api.Refused(
                    409, "The player isn't in a world, and their waypoints can only be changed while they play");
        if (!WaypointApi.isLoaded())
            throw new Api.Refused(
                    409, "JourneyMap's waypoints are turned off in its options, or it hasn't read them yet");
    }
}
