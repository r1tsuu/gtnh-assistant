package dev.gtnhassistant.server;

import com.google.gson.JsonArray;
import com.google.gson.JsonElement;
import com.google.gson.JsonObject;
import dev.gtnhassistant.Api;
import dev.gtnhassistant.GtnhAssistant;
import dev.gtnhassistant.Looks;
import dev.gtnhassistant.Stacks;
import java.util.ArrayList;
import java.util.Collection;
import java.util.HashMap;
import java.util.HashSet;
import java.util.IdentityHashMap;
import java.util.LinkedHashMap;
import java.util.LinkedHashSet;
import java.util.List;
import java.util.Map;
import java.util.Set;
import java.util.stream.Stream;
import net.minecraft.entity.player.EntityPlayerMP;
import net.minecraft.init.Blocks;
import net.minecraft.inventory.IInventory;
import net.minecraft.item.ItemStack;
import net.minecraft.tileentity.TileEntity;
import net.minecraft.tileentity.TileEntityChest;
import net.minecraft.world.WorldServer;
import net.minecraftforge.common.DimensionManager;
import org.apache.logging.log4j.Level;

/**
 * Moves and sorts what's in chests, barrels and drawers: the only code here that changes the world. A request happens
 * whole, within one tick, or not at all: it's worked out on copies, and written only when all of it works. It only
 * touches blocks that do nothing but hold items. A machine or crafting table can have slots that only show an item, and
 * taking from one would copy it. Everything here runs on the server thread.
 */
final class Storage {
    private static final int MOST_MOVES = 500;
    private static final String PLAYER = "player";
    /** Plain chests, with their subclasses, which only differ in size. By name, so the pack can drop a mod. */
    private static final Set<String> CHESTS = Set.of(
            "cpw.mods.ironchest.TileEntityIronChest",
            "ganymedes01.etfuturum.tileentities.TileEntityBarrel",
            "ganymedes01.etfuturum.tileentities.TileEntityShulkerBox",
            "wanion.avaritiaddons.block.chest.compressed.TileEntityCompressedChest");

    private static final String JABBA = "mcp.mobius.betterbarrels.common.blocks.TileEntityBarrel";
    /** Not the compacting ones, which show one amount as three items. GTNH turns those off. */
    private static final String DRAWERS = "com.jaquadro.minecraft.storagedrawers.block.tile.TileEntityDrawersStandard";

    private Storage() {}

    enum Kind {
        CHEST,
        JABBA,
        DRAWERS
    }

    /** One place to keep items. A double chest is one, at its north or west half. */
    private record Store(String id, Kind kind, List<TileEntity> blocks, List<Slot> slots) {
        boolean isChest() {
            return kind == Kind.CHEST;
        }

        /** Two barrels can be linked, and then keep the same items. */
        Object holder() {
            return slots.getFirst().holder();
        }
    }

    /** Null for a block this mustn't touch. */
    static Kind kind(TileEntity tile) {
        // Not its subclasses: some mods' chests refill themselves.
        if (tile.getClass() == TileEntityChest.class) return Kind.CHEST;
        for (Class<?> type = tile.getClass(); type != null; type = type.getSuperclass()) {
            if (CHESTS.contains(type.getName())) return Kind.CHEST;
            if (JABBA.equals(type.getName())) return Kind.JABBA;
            if (DRAWERS.equals(type.getName())) return Kind.DRAWERS;
        }
        return null;
    }

    /** Whether it gives items without end, as creative upgrades do. */
    static boolean isEndless(TileEntity tile, Kind kind) {
        return kind == Kind.JABBA ? Jabba.isEndless(tile) : kind == Kind.DRAWERS && Drawers.isEndless(tile);
    }

    static List<Slot> bulk(TileEntity tile, Kind kind) {
        return kind == Kind.JABBA ? Jabba.slots(tile) : Drawers.slots(tile);
    }

    private static Store store(TileEntity tile) {
        Kind kind = kind(tile);
        var blocks = new ArrayList<TileEntity>();
        if (tile instanceof TileEntityChest chest) {
            chest.checkForAdjacentChests();
            if (chest.adjacentChestXNeg != null) blocks.add(chest.adjacentChestXNeg);
            if (chest.adjacentChestZNeg != null) blocks.add(chest.adjacentChestZNeg);
            blocks.add(chest);
            if (chest.adjacentChestXPos != null) blocks.add(chest.adjacentChestXPos);
            if (chest.adjacentChestZPos != null) blocks.add(chest.adjacentChestZPos);
        } else {
            blocks.add(tile);
        }
        var slots = new ArrayList<Slot>();
        if (kind != Kind.CHEST) slots.addAll(bulk(tile, kind));
        else
            for (TileEntity block : blocks) {
                var inventory = (IInventory) block;
                for (int i = 0; i < inventory.getSizeInventory(); i++) slots.add(new Slot.Cell(inventory, i));
            }
        return new Store(position(blocks.getFirst()).toString(), kind, blocks, slots);
    }

    private static List<Integer> position(TileEntity tile) {
        return List.of(tile.xCoord, tile.yCoord, tile.zCoord);
    }

    private static WorldServer world(JsonObject request) throws Api.Refused {
        int dimension = request.get("dimension").getAsInt();
        WorldServer world = DimensionManager.getWorld(dimension);
        if (world == null)
            throw new Api.Refused(409, "Dimension " + dimension + " isn't loaded. Someone has to be there.");
        return world;
    }

    /** @param player whose request it is, by UUID, for drawers with an owner. Can be null. */
    private static Store at(WorldServer world, JsonElement place, String player) throws Api.Refused {
        var at = place.getAsJsonArray();
        int x = at.get(0).getAsInt(), y = at.get(1).getAsInt(), z = at.get(2).getAsInt();
        String where = x + ", " + y + ", " + z;
        if (!world.getChunkProvider().chunkExists(x >> 4, z >> 4)) {
            throw new Api.Refused(
                    409, "The chunk at " + where + " isn't loaded. Someone has to be near it. Nothing was changed.");
        }
        TileEntity tile = world.getTileEntity(x, y, z);
        Kind kind = tile == null || tile.isInvalid() ? null : kind(tile);
        if (kind == null)
            throw new Api.Refused(
                    409, "There's no chest, barrel, drawers or shulker box at " + where + ". Nothing was changed.");
        if (isEndless(tile, kind))
            throw new Api.Refused(
                    409,
                    "The storage at " + where
                            + " has a creative upgrade, so its items never end. Nothing was changed.");
        String refusal = kind == Kind.DRAWERS ? Drawers.refusal(tile, player) : null;
        if (refusal != null)
            throw new Api.Refused(409, "The drawers at " + where + " " + refusal + ". Nothing was changed.");
        return store(tile);
    }

    /** The main inventory, never armor. The hotbar comes last, so new items go there last. */
    private static List<Slot> carried(EntityPlayerMP player) {
        var slots = new ArrayList<Slot>();
        for (int i = 9; i < 36; i++) slots.add(new Slot.Cell(player.inventory, i));
        for (int i = 0; i < 9; i++) slots.add(new Slot.Cell(player.inventory, i));
        return slots;
    }

    /** Writes every changed slot, or puts them all back when one doesn't take what it was given. */
    private static void commit(Collection<List<Slot>> places) throws Api.Refused {
        // Three chests in a row, which the game doesn't allow, would make two double chests with one in both.
        var owners = new IdentityHashMap<Object, List<Slot>>();
        for (List<Slot> place : places) {
            for (Slot slot : place) {
                var owner = owners.putIfAbsent(slot.holder(), place);
                if (owner != null && owner != place)
                    throw new Api.Refused(409, "Two of these double chests share a chest. Nothing was changed.");
            }
        }
        var written = new ArrayList<Slot>();
        try {
            for (List<Slot> place : places) {
                for (Slot slot : place) {
                    if (!slot.changed()) continue;
                    written.add(slot);
                    slot.write(slot.now);
                }
            }
            for (Slot slot : written) {
                if (!ItemStack.areItemStacksEqual(slot.read(), slot.now))
                    throw new IllegalStateException(slot + " didn't keep what it got");
            }
        } catch (Throwable broken) {
            GtnhAssistant.log(Level.ERROR, "Changing containers failed, so they're put back", broken);
            boolean restored = true;
            for (Slot slot : written) {
                try {
                    slot.write(slot.before);
                    if (ItemStack.areItemStacksEqual(slot.read(), slot.before)) continue;
                    GtnhAssistant.LOG.error(slot + " couldn't be put back");
                    restored = false;
                } catch (Throwable worse) {
                    restored = false;
                    GtnhAssistant.log(Level.ERROR, slot + " couldn't be put back", worse);
                }
            }
            throw new Api.Refused(
                    500,
                    restored
                            ? "A container failed, so everything was put back: " + broken
                            : "A container failed, and not everything could be put back. The server's log has the details: "
                                    + broken);
        }
    }

    /** {@code {"dimension", "x", "z", "radius"}}: the loaded storage blocks in the square, and what's in them. */
    static Object list(JsonObject request) throws Api.Refused {
        int x = request.get("x").getAsInt(),
                z = request.get("z").getAsInt(),
                radius = request.get("radius").getAsInt();
        if (radius < 0 || radius > 256) throw new Api.Refused(400, "The radius goes up to 256");
        WorldServer world = world(request);
        int unloaded = 0;
        var seen = new HashSet<String>();
        var linked = new IdentityHashMap<Object, Map<String, Object>>();
        var out = new ArrayList<Object>();
        for (int cx = (x - radius) >> 4; cx <= (x + radius) >> 4; cx++) {
            for (int cz = (z - radius) >> 4; cz <= (z + radius) >> 4; cz++) {
                if (!world.getChunkProvider().chunkExists(cx, cz)) {
                    unloaded++;
                    continue;
                }
                for (Object each : new ArrayList<>(
                        world.getChunkFromChunkCoords(cx, cz).chunkTileEntityMap.values())) {
                    var tile = (TileEntity) each;
                    if (tile.isInvalid()
                            || kind(tile) == null
                            || Math.abs(tile.xCoord - x) > radius
                            || Math.abs(tile.zCoord - z) > radius) continue;
                    var store = store(tile);
                    if (!seen.add(store.id)) continue;
                    var twin = linked.get(store.holder());
                    if (twin != null) {
                        twin.put("linked", true);
                        twin.merge(
                                "positions",
                                List.of(position(tile)),
                                (a, b) -> Stream.concat(((List<?>) a).stream(), ((List<?>) b).stream())
                                        .toList());
                        continue;
                    }
                    var row = describe(store);
                    linked.put(store.holder(), row);
                    out.add(row);
                }
            }
        }
        return Map.of("stores", out, "unloaded", unloaded);
    }

    private static Map<String, Object> describe(Store store) {
        var out = new LinkedHashMap<String, Object>();
        TileEntity first = store.blocks.getFirst();
        out.put("positions", store.blocks.stream().map(Storage::position).toList());
        out.put("name", Stacks.name(new ItemStack(first.getBlockType(), 1, first.getBlockMetadata())));
        out.put("slots", store.slots.size());
        if (isEndless(first, store.kind)) {
            out.put("endless", true);
            out.put("free", 0);
            out.put("items", List.of());
            return out;
        }
        for (TileEntity block : store.blocks) {
            var inventory = (IInventory) block;
            if (inventory.hasCustomInventoryName()) out.put("label", Stacks.plain(inventory.getInventoryName()));
        }
        var items = new LinkedHashMap<String, Map<String, Object>>();
        int free = 0;
        long room = 0;
        for (Slot slot : store.slots) {
            ItemStack stack = slot.now;
            if (stack == null) {
                free++;
                // As room for something ordinary. It's nothing when the slot is locked.
                if (!store.isChest()) room += slot.space(new ItemStack(Blocks.dirt)) / 64;
                continue;
            }
            var row = tally(items, stack, stack.stackSize);
            row.merge("slots", 1L, (a, b) -> (Long) a + (Long) b);
            if (!store.isChest()) row.merge("room", (long) slot.space(stack), (a, b) -> (Long) a + (Long) b);
        }
        if (!store.isChest()) {
            out.put("bulk", true);
            // In stacks, for the empty ones together.
            out.put("room", room);
        }
        out.put("free", free);
        out.put("items", items.values());
        return out;
    }

    /** Counts a stack under its key and name. A key alone won't do: a Tinkers' part's material is in its NBT. */
    private static Map<String, Object> tally(Map<String, Map<String, Object>> items, ItemStack stack, long count) {
        String key = Stacks.key(stack), name = Stacks.name(stack);
        var row = items.computeIfAbsent(
                key + " " + name, made -> new LinkedHashMap<>(Map.of("item", key, "name", name, "count", 0L)));
        row.merge("count", count, (a, b) -> (Long) a + (Long) b);
        return row;
    }

    /**
     * {@code {"dimension", "player": optional, "uuid": optional, "moves": [{"from", "to", "item": optional, "count": optional}]}}, where
     * {@code from} and {@code to} are a position or {@code "player"}. Without an item, everything but the hotbar. Without
     * a count, all of it. When any move can't be done in full, none are.
     */
    static Object move(JsonObject request) throws Api.Refused {
        var moves = request.getAsJsonArray("moves");
        if (moves.size() > MOST_MOVES) throw new Api.Refused(400, "At most " + MOST_MOVES + " moves at once");
        WorldServer world = world(request);
        // Each place once, so that a move sees what the ones before it did.
        var places = new HashMap<String, List<Slot>>();
        var done = new ArrayList<Collection<Map<String, Object>>>();
        var problems = new ArrayList<String>();
        for (JsonElement each : moves) {
            var move = each.getAsJsonObject();
            String from = open(world, request, move.get("from"), places),
                    to = open(world, request, move.get("to"), places);
            if (from.equals(to))
                throw new Api.Refused(
                        400, "A move goes to the place it comes from: " + move + ". Nothing was changed.");
            String item = ServerHalf.text(move, "item");
            int count = move.has("count") ? move.get("count").getAsInt() : 0;
            if (move.has("count") && (count <= 0 || item == null))
                throw new Api.Refused(
                        400, "A count has to be above 0 and needs an item: " + move + ". Nothing was changed.");
            List<Slot> source = places.get(from);
            if (item == null && from.equals(PLAYER)) source = source.subList(0, 27);

            long there = 0;
            for (Slot slot : source) if (fits(slot, item)) there += slot.now.stackSize;
            long wanted = count > 0 ? count : there;
            String what = "Move " + (done.size() + 1) + " (" + from + " to " + to + "): ";
            if (item != null && there < Math.max(1, wanted))
                problems.add(what + "only " + there + " of " + item + " there" + (count > 0 ? ", not " + count : ""));
            var moved = new LinkedHashMap<String, Map<String, Object>>();
            long left = Math.min(wanted, there), full = left;
            for (Slot slot : source) {
                if (left == 0) break;
                if (!fits(slot, item)) continue;
                ItemStack stack = slot.now;
                int went = put(slot, places.get(to), (int) Math.min(left, stack.stackSize));
                if (went > 0) tally(moved, stack, went);
                left -= went;
            }
            if (left > 0) problems.add(what + "no room for " + left + " of " + full + " items");
            done.add(moved.values());
        }
        if (!problems.isEmpty()) throw new Api.Refused(409, "Nothing was changed. " + String.join("; ", problems));
        commit(places.values());
        GtnhAssistant.LOG.info("Moved items: " + request + " -> " + done);
        return Map.of("moved", done);
    }

    private static boolean fits(Slot slot, String item) {
        ItemStack now = slot.now;
        return now != null && (item == null || Stacks.key(now).equals(item));
    }

    /** Adds one end of a move to the places, and says which it is. */
    private static String open(WorldServer world, JsonObject request, JsonElement end, Map<String, List<Slot>> places)
            throws Api.Refused {
        if (end.isJsonArray()) {
            var store = at(world, end, ServerHalf.text(request, "uuid"));
            // A linked barrel can be here already, by its other position.
            for (var each : places.entrySet())
                if (each.getValue().getFirst().holder() == store.holder()) return each.getKey();
            places.put(store.id, store.slots);
            return store.id;
        }
        if (!end.getAsString().equals(PLAYER)) throw new Api.Refused(400, "A place is [x, y, z] or \"player\"");
        if (!places.containsKey(PLAYER)) {
            EntityPlayerMP player = World.online(ServerHalf.text(request, "player"));
            if (player.dimension != world.provider.dimensionId || player.isDead) {
                throw new Api.Refused(
                        409,
                        player.getCommandSenderName() + " isn't in that dimension, or is dead. Nothing was changed.");
            }
            places.put(PLAYER, carried(player));
        }
        return PLAYER;
    }

    /** Fills up matching stacks, then empty slots, and says how many went. */
    private static int put(Slot source, List<Slot> to, int wanted) {
        int left = wanted;
        for (boolean empty : new boolean[] {false, true}) {
            for (Slot target : to) {
                if (left == 0) return wanted;
                if (empty != (target.now == null)) continue;
                ItemStack stack = source.now;
                int step = Math.min(left, target.space(stack));
                if (step <= 0) continue;
                target.add(stack, step);
                source.take(step);
                left -= step;
            }
        }
        return wanted - left;
    }

    /** Those to sort. Barrels and drawers have no order, so they're left out, even ones that can't be used. */
    private static Collection<Store> chests(JsonObject request) throws Api.Refused {
        WorldServer world = world(request);
        var stores = new LinkedHashMap<String, Store>();
        for (JsonElement place : request.getAsJsonArray("containers")) {
            if (isBulk(world, place.getAsJsonArray())) continue;
            var store = at(world, place, ServerHalf.text(request, "uuid"));
            stores.putIfAbsent(store.id, store);
        }
        return stores.values();
    }

    private static boolean isBulk(WorldServer world, JsonArray at) {
        int x = at.get(0).getAsInt(), y = at.get(1).getAsInt(), z = at.get(2).getAsInt();
        if (!world.getChunkProvider().chunkExists(x >> 4, z >> 4)) return false;
        TileEntity tile = world.getTileEntity(x, y, z);
        return tile != null && kind(tile) != null && kind(tile) != Kind.CHEST;
    }

    /** {@code {"dimension", "containers"}}: the different items in the chests, for the client to say how each looks. */
    static Object kinds(JsonObject request) throws Api.Refused {
        var out = new LinkedHashSet<String>();
        for (Store store : chests(request)) {
            for (Slot slot : store.slots) if (slot.now != null) out.add(Looks.write(slot.now));
        }
        return Map.of("stacks", out);
    }

    /**
     * {@code {"dimension", "containers": [position], "rules": optional}}: merges stacks and puts them in the order that
     * {@link Order} gives. Barrels and drawers have no order, so they stay as they are. When one container can't be
     * sorted, none are.
     */
    static Object sort(JsonObject request) throws Api.Refused {
        var order = Order.of(request.has("rules") ? request.getAsJsonObject("rules") : null);
        var chests = chests(request);
        var out = new ArrayList<Object>();
        for (Store store : chests) {
            int freed = sort(store, order);
            out.add(Map.of(
                    "position",
                    position(store.blocks.getFirst()),
                    "changed",
                    store.slots.stream().anyMatch(Slot::changed),
                    "freed",
                    freed));
        }
        commit(chests.stream().map(Store::slots).toList());
        GtnhAssistant.LOG.info("Sorted containers: " + out);
        return Map.of("sorted", out, "order", order.name());
    }

    /** Lays the items out again, and says how many slots that frees. */
    private static int sort(Store store, Order order) throws Api.Refused {
        var kinds = new ArrayList<ItemStack>();
        int before = 0;
        for (Slot slot : store.slots) {
            ItemStack stack = slot.now;
            if (stack == null) continue;
            before++;
            ItemStack kind = null;
            if (!order.keepsWhole(stack)) for (ItemStack each : kinds) if (Slot.same(each, stack)) kind = each;
            if (kind == null) kinds.add(stack.copy());
            else kind.stackSize += stack.stackSize;
        }
        order.sort(kinds);
        var layout = new ArrayList<ItemStack>();
        var first = (Slot.Cell) store.slots.getFirst();
        for (ItemStack kind : kinds) {
            int room = order.keepsWhole(kind) ? kind.stackSize : Math.max(1, first.room(kind));
            for (int left = kind.stackSize; left > 0; left -= room) layout.add(Slot.sized(kind, Math.min(left, room)));
        }
        // Only with stacks bigger than the game allows.
        if (layout.size() > store.slots.size())
            throw new Api.Refused(
                    409, "The items at " + store.id + " don't fit when laid out again. Nothing was changed.");
        for (int i = 0; i < store.slots.size(); i++) store.slots.get(i).now = i < layout.size() ? layout.get(i) : null;
        return before - layout.size();
    }
}
