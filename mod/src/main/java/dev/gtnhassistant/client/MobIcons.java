package dev.gtnhassistant.client;

import com.google.gson.JsonElement;
import com.google.gson.JsonObject;
import dev.gtnhassistant.Api;
import dev.gtnhassistant.GtnhAssistant;
import java.io.File;
import java.util.ArrayList;
import java.util.LinkedHashMap;
import java.util.Map;
import journeymap.client.model.EntityHelper;
import net.minecraft.client.Minecraft;
import net.minecraft.entity.Entity;
import net.minecraft.entity.EntityList;
import net.minecraft.entity.EntityLiving;
import org.apache.logging.log4j.Level;

/**
 * Which of JourneyMap's icons a mob has. They're named after the texture that the mob is drawn with, not after the mob,
 * so only the game knows.
 */
final class MobIcons {
    private static final String FOLDER = "journeymap/icon/entity/2D";

    private MobIcons() {}

    /**
     * {@code {"mobs": [{"type", "id"}]}}, with the type as the game calls it, and the id of one that's there to get its
     * own color. Gives the icon's file for each in the same order, with {@code of} when it's another mob's. Without a
     * file, there's none.
     */
    static Object find(JsonObject request) throws Api.Refused {
        var world = Minecraft.getMinecraft().theWorld;
        if (world == null) throw new Api.Refused(409, "The client isn't in a world");
        var out = new ArrayList<Map<String, Object>>();
        // Most of a herd looks the same, and making a mob to look at isn't free.
        var known = new LinkedHashMap<String, Map<String, Object>>();
        for (JsonElement each : request.getAsJsonArray("mobs")) {
            var asked = each.getAsJsonObject();
            String type = registered(asked.get("type").getAsString());
            Entity there = asked.has("id") ? world.getEntityByID(asked.get("id").getAsInt()) : null;
            String own = there instanceof EntityLiving ? file(there) : null;
            out.add(own != null ? Map.of("type", type, "file", own) : known.computeIfAbsent(type, MobIcons::ofType));
        }
        return Map.of("folder", FOLDER, "icons", out);
    }

    /** Its own icon, or that of the closest mob that it's based on. */
    private static Map<String, Object> ofType(String type) {
        var out = new LinkedHashMap<String, Object>();
        out.put("type", type);
        for (var made = (Class<?>) EntityList.stringToClassMapping.get(type);
                made != null && made != EntityLiving.class;
                made = made.getSuperclass()) {
            var name = (String) EntityList.classToStringMapping.get(made);
            String file = name == null ? null : file(example(name));
            if (file == null) continue;
            out.put("file", file);
            if (!name.equals(type)) out.put("of", name);
            break;
        }
        return out;
    }

    /** One that's in no world, only to see how it looks. */
    private static Entity example(String type) {
        try {
            return EntityList.createEntityByName(type, Minecraft.getMinecraft().theWorld);
        } catch (RuntimeException | LinkageError broken) {
            GtnhAssistant.log(Level.DEBUG, "No example of " + type, broken);
            return null;
        }
    }

    private static String file(Entity mob) {
        if (mob == null) return null;
        try {
            String file = EntityHelper.getFileName(mob);
            return file != null && new File(Minecraft.getMinecraft().mcDataDir, FOLDER + "/" + file).isFile()
                    ? file
                    : null;
        } catch (RuntimeException | LinkageError broken) {
            GtnhAssistant.log(Level.DEBUG, "No texture for " + mob.getClass(), broken);
            return null;
        }
    }

    /** The game's own spelling of a type. */
    private static String registered(String type) {
        if (EntityList.stringToClassMapping.containsKey(type)) return type;
        for (Object each : EntityList.stringToClassMapping.keySet())
            if (((String) each).equalsIgnoreCase(type)) return (String) each;
        return type;
    }
}
