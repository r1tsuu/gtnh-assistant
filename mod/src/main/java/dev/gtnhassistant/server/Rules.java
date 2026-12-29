package dev.gtnhassistant.server;

import com.google.gson.JsonObject;
import gregtech.api.GregTechAPI;
import gregtech.api.metatileentity.implementations.MTEMultiBlockBase;
import gregtech.common.config.Gregtech;
import gregtech.common.pollution.PollutionConfig;
import java.util.LinkedHashMap;
import java.util.Locale;
import java.util.Map;
import java.util.TreeMap;
import net.minecraft.entity.player.EntityPlayerMP;
import net.minecraft.server.MinecraftServer;
import net.minecraft.world.WorldServer;

/** What this world plays by, as it's in effect now. Settings can differ from the files they came from. */
final class Rules {
    private Rules() {}

    /** @param request may have the {@code name} of a player, for their game mode */
    static Map<String, Object> read(JsonObject request) {
        WorldServer world = MinecraftServer.getServer().worldServerForDimension(0);
        var out = new LinkedHashMap<String, Object>();
        out.put("pack", ServerHalf.packVersion());
        out.put("difficulty", world.difficultySetting.toString().toLowerCase(Locale.ROOT));
        out.put("hardcore", world.getWorldInfo().isHardcoreModeEnabled());
        EntityPlayerMP player = request.has("name")
                ? MinecraftServer.getServer()
                        .getConfigurationManager()
                        .func_152612_a(request.get("name").getAsString())
                : null;
        if (player != null)
            out.put("mode", player.theItemInWorldManager.getGameType().getName());
        var rules = new TreeMap<String, String>();
        for (String rule : world.getGameRules().getRules())
            rules.put(rule, world.getGameRules().getGameRuleStringValue(rule));
        out.put("rules", rules);

        var settings = new LinkedHashMap<String, Boolean>();
        settings.put("pollution", PollutionConfig.pollution);
        settings.put("maintenance", !MTEMultiBlockBase.disableMaintenance);
        settings.put("explosions", GregTechAPI.sMachineExplosions);
        settings.put("rain", GregTechAPI.sMachineRainExplosions);
        settings.put("thunder", GregTechAPI.sMachineThunderExplosions);
        settings.put("fire", GregTechAPI.sMachineFireExplosions);
        settings.put("burning", GregTechAPI.sMachineFlammable);
        settings.put("wrench", GregTechAPI.sMachineNonWrenchExplosions);
        settings.put("cleanroom", Gregtech.general.enableCleanroom);
        settings.put("lowGravity", Gregtech.general.lowGravProcessing);
        settings.put("chunkloaders", Gregtech.machines.enableChunkloaders);
        out.put("settings", settings);
        return out;
    }
}
