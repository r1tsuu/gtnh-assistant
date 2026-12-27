package dev.gtnhassistant.client;

import com.cleanroommc.bogosorter.common.sort.ClientSortData;
import com.google.gson.JsonElement;
import com.google.gson.JsonObject;
import dev.gtnhassistant.Looks;
import java.io.IOException;
import java.util.LinkedHashMap;
import java.util.Map;

/** How items look on this client, for sorting by color or name. Only loaded when the pack has InventoryBogoSorter. */
final class Appearance {
    private Appearance() {}

    /** {@code {"stacks": [item]}}, as {@link Looks} writes them */
    static Object of(JsonObject request) throws IOException {
        var out = new LinkedHashMap<String, Object>();
        for (JsonElement each : request.getAsJsonArray("stacks")) {
            var look = ClientSortData.of(Looks.read(each.getAsString()), true, true);
            out.put(each.getAsString(), Map.of("color", look.getColor(), "name", look.getName()));
        }
        return Map.of("looks", out);
    }
}
