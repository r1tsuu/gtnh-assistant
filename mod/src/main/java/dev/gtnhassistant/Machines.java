package dev.gtnhassistant;

import com.google.gson.JsonElement;
import com.google.gson.JsonObject;
import gregtech.api.GregTechAPI;
import gregtech.api.interfaces.ISecondaryDescribable;
import gregtech.api.interfaces.metatileentity.IMetaTileEntity;
import java.util.ArrayList;
import java.util.Arrays;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import org.apache.logging.log4j.Level;

/**
 * GregTech machines' own descriptions, with a multiblock's structure. Both halves offer it: some of the text needs
 * client classes, which a dedicated server doesn't have.
 */
public final class Machines {
    private Machines() {}

    /** {@code {"items": ["gregtech:gt.blockmachines@140"]}}. */
    public static Object describe(JsonObject request) throws Api.Refused {
        if (!request.has("items")) throw new Api.Refused(400, "Needs items");
        var out = new LinkedHashMap<String, Object>();
        for (JsonElement element : request.getAsJsonArray("items")) {
            String key = element.getAsString();
            if (!key.startsWith("gregtech:gt.blockmachines@")) continue;
            int id = Integer.parseInt(key.substring(key.indexOf('@') + 1));
            IMetaTileEntity machine =
                    id >= 0 && id < GregTechAPI.METATILEENTITIES.length ? GregTechAPI.METATILEENTITIES[id] : null;
            if (machine == null) continue;
            var row = new LinkedHashMap<String, Object>();
            row.put("name", Stacks.plain(machine.getLocalName()));
            // Not getDescription() where there's a choice: it asks the keyboard whether Shift is down.
            if (machine instanceof ISecondaryDescribable two) {
                row.put("description", read(two::getPrimaryDescription));
                row.put("structure", read(two::getSecondaryDescription));
            } else {
                row.put("description", read(machine::getDescription));
            }
            out.put(key, row);
        }
        return Map.of("machines", out);
    }

    private interface Text {
        String[] lines();
    }

    private static List<String> read(Text text) {
        try {
            String[] lines = text.lines();
            if (lines == null) return List.of();
            return new ArrayList<>(Arrays.stream(lines)
                    .filter(line -> line != null)
                    .map(Stacks::plain)
                    .toList());
        } catch (Throwable clientOnly) {
            GtnhAssistant.log(Level.INFO, "Can't read a machine's text here", clientOnly);
            return List.of("(not readable here: " + clientOnly + ")");
        }
    }
}
