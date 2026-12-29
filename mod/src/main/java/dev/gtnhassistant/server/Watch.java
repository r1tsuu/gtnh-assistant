package dev.gtnhassistant.server;

import com.google.gson.JsonArray;
import com.google.gson.JsonObject;
import dev.gtnhassistant.Api;
import java.util.ArrayList;
import java.util.Collections;
import java.util.IdentityHashMap;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.Objects;
import java.util.concurrent.CompletableFuture;
import java.util.concurrent.CopyOnWriteArrayList;
import java.util.concurrent.TimeUnit;
import java.util.concurrent.TimeoutException;
import net.minecraft.block.Block;
import net.minecraft.entity.Entity;
import net.minecraft.entity.EntityLivingBase;
import net.minecraft.entity.player.EntityPlayer;
import net.minecraft.potion.PotionEffect;
import net.minecraft.server.MinecraftServer;
import net.minecraft.tileentity.TileEntity;

/**
 * Looks at blocks, players and mobs every tick for a while, and keeps what changed and when. Like {@link Fields}, it
 * only reads, and a chunk that unloads isn't brought back for it.
 */
final class Watch {
    private static final int MOST_THINGS = 6, LONGEST_SECONDS = 30, MOST_CHANGES = 60_000, MOST_AT_ONCE = 2;
    /** With more than this a tick, it looks less often. */
    private static final long MOST_NANOS = 2_500_000;

    private static final List<Watch> RUNNING = new CopyOnWriteArrayList<>();

    private record Change(int tick, Object value) {}

    private interface Look {
        /** @return false once it's gone */
        boolean at(Map<String, Object> out);
    }

    private static final class Thing {
        final String name;
        final Look look;
        final Map<String, List<Change>> changes = new LinkedHashMap<>();
        Integer gone;

        Thing(String name, Look look) {
            this.name = name;
            this.look = look;
        }
    }

    private final List<Thing> things = new ArrayList<>();
    private final List<Double> tickMs = new ArrayList<>();
    private final CompletableFuture<Void> done = new CompletableFuture<>();
    private final int length;
    private int ticks, every = 1, kept;
    private long spent;
    private int looks;

    private Watch(int length) {
        this.length = length;
    }

    /** {@code {"things": [{"of": "block" | "player" | "entity", ...}], "seconds"}}. The answer comes once it's over. */
    static Object start(Api api, JsonObject request) throws Exception {
        int seconds = Math.clamp(request.has("seconds") ? request.get("seconds").getAsInt() : 10, 1, LONGEST_SECONDS);
        var watch = api.onGameThread(() -> {
            if (RUNNING.size() >= MOST_AT_ONCE)
                throw new Api.Refused(429, "It's watching something already. Try again in a few seconds");
            var made = new Watch(seconds * 20);
            JsonArray asked = request.has("things") ? request.getAsJsonArray("things") : new JsonArray();
            if (asked.size() == 0 || asked.size() > MOST_THINGS)
                throw new Api.Refused(400, "Give 1 to " + MOST_THINGS + " things to watch");
            for (var each : asked) made.things.add(thing(each.getAsJsonObject()));
            RUNNING.add(made);
            return made;
        });
        // On a thread of its own, so that other questions still get their answers.
        return Api.later(() -> {
            try {
                watch.done.get(seconds + 20, TimeUnit.SECONDS);
            } catch (TimeoutException slow) {
                // The server is far behind or stopped. What there is may say why.
            } finally {
                RUNNING.remove(watch);
            }
            return api.onGameThread(watch::answer);
        });
    }

    /** The game calls this at the end of every tick. */
    static void tick() {
        for (Watch each : RUNNING) each.look();
    }

    static void clear() {
        RUNNING.clear();
    }

    private static Thing thing(JsonObject request) throws Api.Refused {
        if (!"block".equals(ServerHalf.text(request, "of"))) {
            Entity entity = Inspect.someone(request);
            String name = entity.getCommandSenderName();
            if (entity instanceof EntityPlayer)
                return new Thing(name, out -> {
                    try {
                        // After a death it's another object.
                        return someone(World.online(name), out);
                    } catch (Api.Refused left) {
                        return false;
                    }
                });
            return new Thing(
                    name, out -> entity.worldObj.getEntityByID(entity.getEntityId()) == entity && someone(entity, out));
        }
        var spot = Inspect.spot(request);
        String at = spot.x() + ", " + spot.y() + ", " + spot.z();
        return new Thing(
                Inspect.name(spot.world(), spot.x(), spot.y(), spot.z()) + " at " + at, out -> block(spot, out));
    }

    private static boolean block(Inspect.Spot spot, Map<String, Object> out) {
        if (!Inspect.isLoaded(spot.world(), spot.x(), spot.z())) return false;
        out.put(
                "is",
                Block.blockRegistry.getNameForObject(spot.world().getBlock(spot.x(), spot.y(), spot.z())) + "@"
                        + spot.world().getBlockMetadata(spot.x(), spot.y(), spot.z()));
        if (spot.hasNeighbors())
            out.put("redstonePower", spot.world().getStrongestIndirectPower(spot.x(), spot.y(), spot.z()));
        TileEntity tile = spot.world().getTileEntity(spot.x(), spot.y(), spot.z());
        if (tile == null) return true;
        var seen = Collections.<Object>newSetFromMap(new IdentityHashMap<>());
        for (var each : Fields.of(tile).entrySet()) {
            seen.add(each.getValue());
            Fields.scalars(each.getValue(), each.getKey(), 2, seen, out);
        }
        return true;
    }

    /** @return true, since it's still there */
    private static boolean someone(Entity entity, Map<String, Object> out) {
        out.put("x", Math.round(entity.posX * 10) / 10.0);
        out.put("y", Math.round(entity.posY * 10) / 10.0);
        out.put("z", Math.round(entity.posZ * 10) / 10.0);
        out.put("dimension", entity.dimension);
        out.put("onGround", entity.onGround);
        out.put("inWater", entity.isInWater());
        out.put("burning", entity.isBurning());
        out.put("air", entity.getAir());
        if (entity instanceof EntityLivingBase living) {
            out.put("health", living.getHealth());
            out.put("armor", living.getTotalArmorValue());
            for (Object each : living.getActivePotionEffects())
                out.put("effect/" + ((PotionEffect) each).getEffectName(), ((PotionEffect) each).getAmplifier() + 1);
        }
        if (entity instanceof EntityPlayer player) {
            out.put("food", player.getFoodStats().getFoodLevel());
            out.put("saturation", player.getFoodStats().getSaturationLevel());
            out.put("xpLevel", player.experienceLevel);
        }
        return true;
    }

    private void look() {
        var server = MinecraftServer.getServer();
        tickMs.add(Math.round(server.tickTimeArray[server.getTickCounter() % server.tickTimeArray.length] / 10_000.0)
                / 100.0);
        if (ticks % every == 0) {
            long from = System.nanoTime();
            for (Thing each : things) if (each.gone == null) look(each);
            spent += System.nanoTime() - from;
            // The first ones are slow for any code.
            if (++looks % 10 == 0) {
                if (looks > 20 && spent / 10 > MOST_NANOS * every && every < 20) every *= 2;
                spent = 0;
            }
        }
        if (++ticks >= length) {
            RUNNING.remove(this);
            done.complete(null);
        }
    }

    private void look(Thing thing) {
        var now = new LinkedHashMap<String, Object>();
        try {
            if (!thing.look.at(now)) {
                thing.gone = ticks;
                return;
            }
        } catch (RuntimeException | LinkageError changing) {
            // Another thread was at it. The next tick is soon enough.
            return;
        }
        for (var each : thing.changes.entrySet()) if (!now.containsKey(each.getKey())) now.put(each.getKey(), null);
        for (var each : now.entrySet()) {
            var changes = thing.changes.computeIfAbsent(each.getKey(), key -> new ArrayList<>());
            // New later on, such as an effect or an item in a slot that had none.
            if (changes.isEmpty() && ticks > 0) changes.add(new Change(0, null));
            if (!changes.isEmpty() && Objects.equals(changes.getLast().value, each.getValue()) || kept >= MOST_CHANGES)
                continue;
            changes.add(new Change(ticks, each.getValue()));
            kept++;
        }
    }

    private Object answer() {
        var out = new LinkedHashMap<String, Object>();
        out.put("ticks", ticks);
        out.put("asked", length);
        out.put("every", every);
        out.put("tickMs", tickMs);
        if (kept >= MOST_CHANGES) out.put("cut", true);
        var all = new ArrayList<Object>();
        for (Thing thing : things) {
            var row = new LinkedHashMap<String, Object>();
            row.put("name", thing.name);
            if (thing.gone != null) row.put("gone", thing.gone);
            var values = new LinkedHashMap<String, Object>();
            thing.changes.forEach((key, changes) -> values.put(
                    key,
                    changes.stream()
                            .map(each -> java.util.Arrays.asList(each.tick, each.value))
                            .toList()));
            row.put("values", values);
            all.add(row);
        }
        out.put("things", all);
        return out;
    }
}
