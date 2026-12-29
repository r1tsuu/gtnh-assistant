package dev.gtnhassistant.server;

import com.google.gson.JsonObject;
import dev.gtnhassistant.Api;
import java.util.ArrayList;
import java.util.Arrays;
import java.util.Comparator;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import net.minecraft.block.Block;
import net.minecraft.block.material.Material;
import net.minecraft.entity.Entity;
import net.minecraft.entity.EntityCreature;
import net.minecraft.entity.EntityLiving;
import net.minecraft.entity.IEntityOwnable;
import net.minecraft.entity.INpc;
import net.minecraft.entity.monster.IMob;
import net.minecraft.entity.passive.EntityHorse;
import net.minecraft.entity.passive.EntityTameable;
import net.minecraft.entity.passive.IAnimals;
import net.minecraft.entity.player.EntityPlayer;
import net.minecraft.entity.player.EntityPlayerMP;
import net.minecraft.util.MathHelper;
import net.minecraft.util.StatCollector;
import net.minecraft.world.EnumSkyBlock;
import net.minecraft.world.WorldServer;

/** The loaded mobs, and whether each is on the surface. It loads no chunk, and runs on the server thread. */
final class Mobs {
    private static final int WIDEST = 8192, MOST = 2000;
    /** Sky light from here on can't have come far into a cave. Trees leave more than this. */
    private static final int BRIGHT = 8;
    /** A roof has at most this many blocks on top of each other. With more, it's a mountain. */
    private static final int ROOF = 6;
    /** How far away the ground is looked at, which is past the walls of most buildings. */
    private static final int[] AROUND = {16, 24, 32};

    private Mobs() {}

    /**
     * {@code {"dimension", "position": [x, z], "radius", "name"}}: those in a square around the position or the player,
     * nearest first.
     */
    static Object near(JsonObject request) throws Api.Refused {
        WorldServer world = Inspect.dimension(request);
        double x, z;
        if (request.has("position")) {
            x = request.getAsJsonArray("position").get(0).getAsDouble();
            z = request.getAsJsonArray("position").get(1).getAsDouble();
        } else {
            EntityPlayerMP player = World.online(ServerHalf.text(request, "name"));
            if (player.getServerForPlayer() != world)
                throw new Api.Refused(400, "The player is in another dimension, so this needs a position");
            x = player.posX;
            z = player.posZ;
        }
        int radius = request.has("radius") ? request.get("radius").getAsInt() : 64;
        if (radius < 1 || radius > WIDEST) throw new Api.Refused(400, "The radius goes up to " + WIDEST);
        var found = new ArrayList<EntityLiving>();
        for (Object each : world.loadedEntityList) {
            if (each instanceof EntityLiving mob
                    && !mob.isDead
                    && Math.abs(mob.posX - x) <= radius
                    && Math.abs(mob.posZ - z) <= radius) found.add(mob);
        }
        found.sort(Comparator.comparingDouble(mob -> Math.hypot(mob.posX - x, mob.posZ - z)));
        var out = new LinkedHashMap<String, Object>();
        out.put("dimension", world.provider.dimensionId);
        out.put("center", List.of(MathHelper.floor_double(x), MathHelper.floor_double(z)));
        out.put("radius", radius);
        out.put("hasSky", !world.provider.hasNoSky);
        out.put("left", Math.max(0, found.size() - MOST));
        out.put("mobs", found.stream().limit(MOST).map(Mobs::describe).toList());
        return out;
    }

    private static Map<String, Object> describe(EntityLiving mob) {
        var out = new LinkedHashMap<String, Object>();
        String type = Inspect.type(mob);
        out.put("id", mob.getEntityId());
        out.put("type", type);
        String key = "entity." + type + ".name";
        out.put("name", StatCollector.canTranslate(key) ? StatCollector.translateToLocal(key) : type);
        if (mob.hasCustomNameTag()) out.put("called", mob.getCustomNameTag());
        out.put("kind", kind(mob));
        out.put("position", Inspect.position(mob));
        String where = where(mob);
        if (where != null) out.put("where", where);
        out.put("health", mob.getHealth());
        out.put("maxHealth", mob.getMaxHealth());
        if (mob.isChild()) out.put("baby", true);
        if (mob instanceof EntityTameable pet && pet.isTamed() || mob instanceof EntityHorse horse && horse.isTame())
            out.put("tame", true);
        if (mob instanceof IEntityOwnable owned && owned.getOwner() != null)
            out.put("owner", owned.getOwner().getCommandSenderName());
        // Mobs from before 1.8 keep it in either of these.
        Entity target = mob.getAttackTarget();
        if (target == null && mob instanceof EntityCreature creature) target = creature.getEntityToAttack();
        if (target instanceof EntityPlayer player) out.put("hunts", player.getCommandSenderName());
        return out;
    }

    /** As JourneyMap tells them apart. Some monsters only fight back, such as a Zombie Pigman. */
    private static String kind(EntityLiving mob) {
        if (mob instanceof IMob) return "monster";
        if (mob instanceof INpc) return "villager";
        return mob instanceof IAnimals ? "animal" : "other";
    }

    /**
     * {@code surface}, {@code roof} for something built or an overhang at the height of the land around it, or
     * {@code underground}. It goes by the sky light that the game keeps for each block, which is the same at night. Null
     * where there's no sky, such as in the Nether.
     */
    static String where(Entity entity) {
        var world = (WorldServer) entity.worldObj;
        if (world.provider.hasNoSky) return null;
        int x = MathHelper.floor_double(entity.posX), z = MathHelper.floor_double(entity.posZ);
        int feet = MathHelper.floor_double(entity.boundingBox.minY + 0.01);
        // Its feet can be in a slab, which has no light of its own.
        int y = Math.max(feet, MathHelper.floor_double(entity.boundingBox.maxY - 0.1));
        // Deep water is dark, and still open.
        while (y < 255 && world.getBlock(x, y, z).getMaterial().isLiquid()) y++;
        if (y > 255 || y < 0) return y < 0 ? "underground" : "surface";
        if (world.canBlockSeeTheSky(x, y, z)) return "surface";
        int light = Math.max(
                world.getSavedLightValue(EnumSkyBlock.Sky, x, y, z),
                world.getSavedLightValue(EnumSkyBlock.Sky, x, Math.max(feet, 0), z));
        if (light >= BRIGHT) return "surface";
        int over = 0;
        for (int up = y + 1; up < world.getHeightValue(x, z); up++) if (isSolid(world, x, up, z)) over++;
        // Only a tree is over it.
        if (over == 0 && light > 0) return "surface";
        return over <= ROOF && feet >= land(world, x, z) - 1 ? "roof" : "underground";
    }

    /** Whether it's no part of a tree. */
    private static boolean isSolid(WorldServer world, int x, int y, int z) {
        Block block = world.getBlock(x, y, z);
        Material material = block.getMaterial();
        return material.blocksMovement() && material != Material.leaves && !block.isWood(world, x, y, z);
    }

    /** How high most of the land around a place is at least. Buildings and hills nearby are higher, so it's not the middle. */
    private static int land(WorldServer world, int x, int z) {
        var heights = new int[AROUND.length * 8];
        int count = 0;
        for (int away : AROUND) {
            for (int side = 0; side < 8; side++) {
                int atX = x + (int) Math.round(Math.cos(side * Math.PI / 4) * away);
                int atZ = z + (int) Math.round(Math.sin(side * Math.PI / 4) * away);
                if (!world.blockExists(atX, 0, atZ)) continue;
                int y = world.getHeightValue(atX, atZ);
                while (y > 0 && !isSolid(world, atX, y - 1, atZ)) y--;
                heights[count++] = y;
            }
        }
        if (count == 0) return Integer.MAX_VALUE;
        Arrays.sort(heights, 0, count);
        return heights[count / 3];
    }
}
