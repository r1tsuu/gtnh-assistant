package dev.gtnhassistant.server;

import com.google.gson.JsonObject;
import dev.gtnhassistant.Api;
import dev.gtnhassistant.GtnhAssistant;
import dev.gtnhassistant.Stacks;
import gregtech.api.interfaces.tileentity.IGregTechDeviceInformation;
import gregtech.api.interfaces.tileentity.IGregTechTileEntity;
import java.io.IOException;
import java.util.ArrayList;
import java.util.Arrays;
import java.util.Base64;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import net.minecraft.block.Block;
import net.minecraft.entity.Entity;
import net.minecraft.entity.EntityList;
import net.minecraft.entity.EntityLiving;
import net.minecraft.entity.EntityLivingBase;
import net.minecraft.entity.item.EntityItem;
import net.minecraft.entity.player.EntityPlayer;
import net.minecraft.entity.player.EntityPlayerMP;
import net.minecraft.item.ItemStack;
import net.minecraft.nbt.CompressedStreamTools;
import net.minecraft.nbt.NBTTagCompound;
import net.minecraft.potion.Potion;
import net.minecraft.potion.PotionEffect;
import net.minecraft.server.MinecraftServer;
import net.minecraft.tileentity.TileEntity;
import net.minecraft.util.MovingObjectPosition;
import net.minecraft.util.StatCollector;
import net.minecraft.util.Vec3;
import net.minecraft.world.WorldServer;
import net.minecraftforge.common.DimensionManager;
import org.apache.logging.log4j.Level;

/**
 * Everything the game keeps about one thing, for questions no other route was made for. {@code nbt} is what the game
 * would save of it, so it has what any mod adds. The rest is what saves don't have. Nothing here changes the world, and
 * no chunk is loaded for it. It runs on the server thread.
 */
final class Inspect {
    private static final int FURTHEST_LOOK = 64, WIDEST = 128, MOST_ENTITIES = 5000;

    private Inspect() {}

    /** {@code {"of": "world" | "player" | "block" | "entities"}}, and what each of them takes. */
    static Object answer(JsonObject request) throws Api.Refused, IOException {
        String of = ServerHalf.text(request, "of");
        return switch (of == null ? "" : of) {
            case "world" -> world(request);
            case "player" -> player(request);
            case "block" -> block(request);
            case "entities" -> entities(request);
            default -> throw new Api.Refused(400, "of is world, player, block or entities");
        };
    }

    private static String nbt(NBTTagCompound tag) throws IOException {
        return Base64.getEncoder().encodeToString(CompressedStreamTools.compress(tag));
    }

    /** {@code dimension}, or where the player is. */
    static WorldServer dimension(JsonObject request) throws Api.Refused {
        if (!request.has("dimension"))
            return World.online(ServerHalf.text(request, "name")).getServerForPlayer();
        int dimension = request.get("dimension").getAsInt();
        WorldServer world = DimensionManager.getWorld(dimension);
        if (world == null)
            throw new Api.Refused(404, "Dimension " + dimension + " isn't loaded, because nobody is there");
        return world;
    }

    private static Map<String, Object> world(JsonObject request) throws Api.Refused, IOException {
        var server = MinecraftServer.getServer();
        WorldServer world;
        try {
            world = dimension(request);
        } catch (Api.Refused offline) {
            if (request.has("dimension")) throw offline;
            world = DimensionManager.getWorld(0);
        }
        var out = new LinkedHashMap<String, Object>();
        out.put("dimension", world.provider.dimensionId);
        out.put("dimensionName", world.provider.getDimensionName());
        // At 0 ticks it's 6 in the morning.
        long minutes = (world.getWorldTime() % 24000 + 6000) % 24000 * 60 / 1000;
        out.put("clock", String.format("%02d:%02d", minutes / 60, minutes % 60));
        out.put("hasSky", !world.provider.hasNoSky);
        out.put("difficulty", world.difficultySetting.toString());
        out.put("spawn", List.of(world.getSpawnPoint().posX, world.getSpawnPoint().posY, world.getSpawnPoint().posZ));
        out.put("serverTickMs", average(server.tickTimeArray));
        var loaded = new ArrayList<Object>();
        for (WorldServer each : DimensionManager.getWorlds()) {
            // The pack keeps every planet around, nearly all of them empty.
            if (each.theChunkProviderServer.getLoadedChunkCount() == 0) continue;
            var row = new LinkedHashMap<String, Object>();
            row.put("dimension", each.provider.dimensionId);
            row.put("name", each.provider.getDimensionName());
            row.put("players", each.playerEntities.size());
            row.put("chunks", each.theChunkProviderServer.getLoadedChunkCount());
            row.put("entities", each.loadedEntityList.size());
            row.put("tileEntities", each.loadedTileEntityList.size());
            long[] times = server.worldTickTimes.get(each.provider.dimensionId);
            if (times != null) row.put("tickMs", average(times));
            loaded.add(row);
        }
        out.put("loadedDimensions", loaded);
        out.put("nbt", nbt(world.getWorldInfo().getNBTTagCompound()));
        return out;
    }

    private static double average(long[] nanos) {
        return Math.round(Arrays.stream(nanos).average().orElse(0) / 10_000) / 100.0;
    }

    private static Map<String, Object> player(JsonObject request) throws Api.Refused, IOException {
        EntityPlayerMP player = World.online(ServerHalf.text(request, "name"));
        var out = new LinkedHashMap<String, Object>();
        out.put("name", player.getCommandSenderName());
        out.put("dimension", player.dimension);
        out.put("dimensionName", player.worldObj.provider.getDimensionName());
        out.put("position", position(player));
        out.put("health", player.getHealth() + " of " + player.getMaxHealth());
        out.put("armorPoints", player.getTotalArmorValue());
        out.put(
                "biome",
                biome(player.getServerForPlayer(), floor(player.posX), floor(player.posY), floor(player.posZ)));
        var effects = new ArrayList<Object>();
        for (Object each : player.getActivePotionEffects()) {
            var effect = (PotionEffect) each;
            var potion = Potion.potionTypes[effect.getPotionID()];
            effects.add(Map.of(
                    "name",
                    potion == null ? "" + effect.getPotionID() : StatCollector.translateToLocal(potion.getName()),
                    "level",
                    effect.getAmplifier() + 1,
                    "seconds",
                    effect.getDuration() / 20));
        }
        out.put("effects", effects);
        var target = target(player);
        if (target != null) {
            out.put(
                    "lookingAt",
                    Map.of(
                            "block",
                            name(player.getServerForPlayer(), target.blockX, target.blockY, target.blockZ),
                            "position",
                            List.of(target.blockX, target.blockY, target.blockZ)));
        }
        var tag = new NBTTagCompound();
        player.writeToNBT(tag);
        out.put("nbt", nbt(tag));
        return out;
    }

    private static MovingObjectPosition target(EntityPlayerMP player) {
        var eyes = Vec3.createVectorHelper(player.posX, player.posY + player.getEyeHeight(), player.posZ);
        var look = player.getLookVec();
        // Reading a block in a chunk that isn't loaded would load it.
        double far = 0;
        while (far < FURTHEST_LOOK
                && isLoaded(
                        player.getServerForPlayer(),
                        floor(eyes.xCoord + look.xCoord * (far + 1)),
                        floor(eyes.zCoord + look.zCoord * (far + 1)))) far++;
        var hit = player.worldObj.rayTraceBlocks(
                eyes, eyes.addVector(look.xCoord * far, look.yCoord * far, look.zCoord * far));
        return hit != null && hit.typeOfHit == MovingObjectPosition.MovingObjectType.BLOCK ? hit : null;
    }

    static boolean isLoaded(WorldServer world, int x, int z) {
        return world.getChunkProvider().chunkExists(x >> 4, z >> 4);
    }

    private static Object biome(WorldServer world, int x, int y, int z) {
        var biome = world.getBiomeGenForCoords(x, z);
        boolean dry = !biome.canSpawnLightningBolt() && !biome.getEnableSnow();
        float temperature = biome.getFloatTemperature(x, y, z);
        return Map.of(
                "name",
                biome.biomeName,
                "temperature",
                temperature,
                "humidity",
                biome.rainfall,
                "whenItRains",
                dry ? "stays dry" : temperature < 0.15f ? "snows" : "rains");
    }

    private static ItemStack stack(WorldServer world, int x, int y, int z) {
        Block block = world.getBlock(x, y, z);
        try {
            ItemStack picked = block.getPickBlock(
                    new MovingObjectPosition(x, y, z, 1, Vec3.createVectorHelper(x, y, z)), world, x, y, z, null);
            if (Stacks.isReal(picked)) return picked;
        } catch (Throwable needsMore) {
            // Some want a player or only work on the client.
        }
        var plain = new ItemStack(block, 1, world.getBlockMetadata(x, y, z));
        return Stacks.isReal(plain) ? plain : null;
    }

    static String name(WorldServer world, int x, int y, int z) {
        // Picking one gives the hull it's made of.
        if (world.getTileEntity(x, y, z) instanceof IGregTechTileEntity base && base.getMetaTileEntity() != null)
            return Stacks.plain(base.getMetaTileEntity().getLocalName());
        ItemStack stack = stack(world, x, y, z);
        return stack == null ? Block.blockRegistry.getNameForObject(world.getBlock(x, y, z)) : Stacks.name(stack);
    }

    record Spot(WorldServer world, int x, int y, int z) {
        /** Asking what's next to it would load their chunks. */
        boolean hasNeighbors() {
            return isLoaded(world, x - 1, z)
                    && isLoaded(world, x + 1, z)
                    && isLoaded(world, x, z - 1)
                    && isLoaded(world, x, z + 1);
        }
    }

    /** {@code position} and {@code dimension}, or the block the player is looking at. Its chunk is loaded. */
    static Spot spot(JsonObject request) throws Api.Refused {
        WorldServer world;
        int x, y, z;
        if (request.has("position")) {
            world = dimension(request);
            var at = request.getAsJsonArray("position");
            x = at.get(0).getAsInt();
            y = at.get(1).getAsInt();
            z = at.get(2).getAsInt();
        } else {
            EntityPlayerMP player = World.online(ServerHalf.text(request, "name"));
            var target = target(player);
            if (target == null)
                throw new Api.Refused(404, "They aren't looking at a block within " + FURTHEST_LOOK + " blocks");
            world = player.getServerForPlayer();
            x = target.blockX;
            y = target.blockY;
            z = target.blockZ;
        }
        if (y < 0 || y > 255) throw new Api.Refused(400, "y goes from 0 to 255");
        if (!isLoaded(world, x, z)) throw new Api.Refused(409, "That chunk isn't loaded");
        return new Spot(world, x, y, z);
    }

    /** The one with {@code id}, or the player. */
    static Entity someone(JsonObject request) throws Api.Refused {
        if (!request.has("id")) return World.online(ServerHalf.text(request, "name"));
        Entity entity = dimension(request).getEntityByID(request.get("id").getAsInt());
        if (entity == null)
            throw new Api.Refused(
                    404, "Nothing loaded there has the ID " + request.get("id").getAsInt());
        return entity;
    }

    private static Map<String, Object> block(JsonObject request) throws Api.Refused, IOException {
        var spot = spot(request);
        WorldServer world = spot.world;
        int x = spot.x, y = spot.y, z = spot.z;
        Block block = world.getBlock(x, y, z);
        int meta = world.getBlockMetadata(x, y, z);
        var out = new LinkedHashMap<String, Object>();
        out.put("dimension", world.provider.dimensionId);
        out.put("position", List.of(x, y, z));
        out.put("name", name(world, x, y, z));
        ItemStack stack = stack(world, x, y, z);
        if (stack != null) out.put("item", Stacks.key(stack));
        out.put("block", Block.blockRegistry.getNameForObject(block) + "@" + meta);
        out.put("hardness", block.getBlockHardness(world, x, y, z));
        if (block.getHarvestTool(meta) != null)
            out.put("harvest", block.getHarvestTool(meta) + " level " + block.getHarvestLevel(meta));
        // A solid block is dark inside, so this is the space above it.
        out.put(
                "lightAbove",
                Map.of(
                        "block",
                        world.getSavedLightValue(net.minecraft.world.EnumSkyBlock.Block, x, y + 1, z),
                        "sky",
                        world.getSavedLightValue(net.minecraft.world.EnumSkyBlock.Sky, x, y + 1, z)));
        out.put("openToSky", world.canBlockSeeTheSky(x, y + 1, z));
        if (spot.hasNeighbors()) out.put("redstonePower", world.getStrongestIndirectPower(x, y, z));
        out.put("biome", biome(world, x, y, z));
        TileEntity tile = world.getTileEntity(x, y, z);
        if (tile == null) return out;
        if (tile instanceof IGregTechDeviceInformation device) {
            try {
                // What the portable scanner shows.
                if (device.isGivingInformation())
                    out.put(
                            "scanner",
                            Arrays.stream(device.getInfoData())
                                    .filter(line -> line != null)
                                    .map(Stacks::plain)
                                    .toList());
            } catch (Throwable broken) {
                GtnhAssistant.log(Level.WARN, "A machine's scanner text can't be read", broken);
            }
        }
        var tag = new NBTTagCompound();
        tile.writeToNBT(tag);
        out.put("nbt", nbt(tag));
        return out;
    }

    /** The loaded ones around {@code position} or the player, or all about the one with {@code id}. */
    private static Map<String, Object> entities(JsonObject request) throws Api.Refused, IOException {
        WorldServer world = dimension(request);
        if (request.has("id")) {
            Entity entity = world.getEntityByID(request.get("id").getAsInt());
            if (entity == null) throw new Api.Refused(404, "That entity is gone, or in another dimension");
            var out = entity(entity);
            var tag = new NBTTagCompound();
            entity.writeToNBT(tag);
            out.put("nbt", nbt(tag));
            return out;
        }
        double x, z;
        if (request.has("position")) {
            x = request.getAsJsonArray("position").get(0).getAsDouble();
            z = request.getAsJsonArray("position").get(2).getAsDouble();
        } else {
            EntityPlayerMP player = World.online(ServerHalf.text(request, "name"));
            if (player.getServerForPlayer() != world)
                throw new Api.Refused(400, "The player is in another dimension, so this needs a position");
            x = player.posX;
            z = player.posZ;
        }
        int radius = request.has("radius") ? request.get("radius").getAsInt() : 32;
        if (radius < 1 || radius > WIDEST) throw new Api.Refused(400, "The radius goes up to " + WIDEST);
        var found = new ArrayList<Object>();
        for (Object each : world.loadedEntityList) {
            var entity = (Entity) each;
            if (entity.isDead || Math.abs(entity.posX - x) > radius || Math.abs(entity.posZ - z) > radius) continue;
            if (found.size() == MOST_ENTITIES) break;
            found.add(entity(entity));
        }
        return new LinkedHashMap<>(Map.of(
                "dimension",
                world.provider.dimensionId,
                "center",
                List.of(floor(x), floor(z)),
                "radius",
                radius,
                "entities",
                found));
    }

    private static Map<String, Object> entity(Entity entity) {
        var out = new LinkedHashMap<String, Object>();
        out.put("id", entity.getEntityId());
        out.put("type", type(entity));
        out.put("name", entity.getCommandSenderName());
        out.put("position", position(entity));
        String where = entity instanceof EntityLiving ? Mobs.where(entity) : null;
        if (where != null) out.put("where", where);
        if (entity instanceof EntityLivingBase living)
            out.put("health", living.getHealth() + " of " + living.getMaxHealth());
        if (entity instanceof EntityItem dropped && Stacks.isReal(dropped.getEntityItem())) {
            out.put("name", Stacks.name(dropped.getEntityItem()));
            out.put("item", Stacks.key(dropped.getEntityItem()));
            out.put("count", dropped.getEntityItem().stackSize);
        }
        return out;
    }

    /** What the game calls its kind, such as {@code Sheep} or {@code SpecialMobs.JumpingCreeper}. */
    static String type(Entity entity) {
        if (entity instanceof EntityPlayer) return "Player";
        String type = EntityList.getEntityString(entity);
        return type == null ? entity.getClass().getSimpleName() : type;
    }

    static List<Integer> position(Entity entity) {
        return List.of(floor(entity.posX), floor(entity.posY), floor(entity.posZ));
    }

    private static int floor(double value) {
        return (int) Math.floor(value);
    }
}
