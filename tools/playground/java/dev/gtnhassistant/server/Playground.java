package dev.gtnhassistant.server;

import com.google.gson.Gson;
import com.google.gson.JsonArray;
import com.google.gson.JsonElement;
import com.google.gson.JsonObject;
import com.google.gson.JsonParser;
import cpw.mods.fml.common.FMLCommonHandler;
import cpw.mods.fml.common.Mod;
import cpw.mods.fml.common.event.FMLLoadCompleteEvent;
import cpw.mods.fml.common.event.FMLServerStartedEvent;
import cpw.mods.fml.common.event.FMLServerStoppingEvent;
import cpw.mods.fml.common.eventhandler.SubscribeEvent;
import cpw.mods.fml.common.gameevent.PlayerEvent;
import cpw.mods.fml.common.gameevent.TickEvent;
import dev.gtnhassistant.Api;
import dev.gtnhassistant.PlaygroundReload;
import dev.gtnhassistant.Stacks;
import dev.gtnhassistant.client.PlaygroundHands;
import dev.gtnhassistant.playground.Digging;
import dev.gtnhassistant.playground.Goods;
import dev.gtnhassistant.playground.Scene;
import dev.gtnhassistant.playground.Scenes;
import dev.gtnhassistant.playground.Store;
import dev.gtnhassistant.playground.Terrain;
import java.io.File;
import java.util.ArrayList;
import java.util.Collections;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.Random;
import java.util.TreeMap;
import net.minecraft.entity.player.EntityPlayerMP;
import net.minecraft.inventory.IInventory;
import net.minecraft.item.ItemStack;
import net.minecraft.nbt.NBTTagCompound;
import net.minecraft.server.MinecraftServer;
import net.minecraft.tileentity.TileEntity;
import net.minecraft.world.WorldServer;
import net.minecraftforge.common.DimensionManager;

/**
 * Tries the assistant's storage code on a {@link Scene} made for it. It's a mod of its own, which only
 * {@code tools/playground/run.ts} installs, and it does nothing in any world but the playground.
 */
@Mod(modid = "gtnhassistantplayground", name = "GTNH Assistant playground", version = "1", dependencies = "required-after:gtnhassistant", acceptableRemoteVersions = "*")
public final class Playground {
    private static final String WORLD = "GTNHAssistantPlayground";
    private static final Gson GSON = new Gson();
    private Api api;
    private Scene scene;

    @Mod.EventHandler
    public void clientLoaded(FMLLoadCompleteEvent event) throws Exception {
        if (FMLCommonHandler.instance().getSide().isClient()) PlaygroundHands.start();
    }

    @Mod.EventHandler
    public void started(FMLServerStartedEvent event) throws Exception {
        File world = DimensionManager.getCurrentSaveRootDirectory();
        if (!world.getName().equals(WORLD)) return;
        PlaygroundFaults.register();
        api = new Api(Integer.getInteger("gtnhassistant.playground", 25592), new File("config/gtnh-assistant.token").toPath());
        api.route("/v1/play/ready", request -> Map.of());
        api.route("/v1/play/generate", request -> api.onGameThread(() -> Terrain.generate(overworld(), request.get("radius").getAsInt(), request.get("from").getAsInt())));
        api.route("/v1/play/build", request -> api.onGameThread(() -> {
            Object built = pick(request).build();
            // In singleplayer they're there before the base is.
            for (Object each : MinecraftServer.getServer().getConfigurationManager().playerEntityList) toSpawn((EntityPlayerMP) each);
            return built;
        }));
        api.route("/v1/play/find", request -> api.onGameThread(() -> pick(request).describe()));
        api.route("/v1/play/fuzz", request -> api.onGameThread(() -> fuzz(request)));
        api.route("/v1/play/break", request -> api.onGameThread(() -> PlaygroundFaults.run(scene, this)));
        api.route("/v1/play/slots", request -> api.onGameThread(() -> Map.of("slots", slots(inventories(request)))));
        api.route("/v1/play/shuffle", request -> api.onGameThread(() -> shuffle(request)));
        api.route("/v1/play/visit", request -> api.onGameThread(() -> visit(request)));
        api.route("/v1/play/forge", request -> api.onGameThread(() -> PlaygroundForge.run(request, overworld())));
        api.route("/v1/play/tool", request -> api.onGameThread(() -> tool(request)));
        api.route("/v1/play/veins", request -> api.onGameThread(() -> Digging.find(request, World.online(null))));
        api.route("/v1/play/biomes", request -> api.onGameThread(() -> biomes(request)));
        api.route("/v1/play/settle", request -> api.onGameThread(() -> PlaygroundClaims.settle(request)));
        api.route("/v1/play/dig", request -> api.onGameThread(() -> Digging.dig(request)));
        api.route("/v1/play/rates/build", request -> {
            var recipes = PlaygroundRates.recipes();
            return api.onGameThread(() -> PlaygroundRates.build(request, overworld(), recipes));
        });
        api.route("/v1/play/rates/machines", request -> PlaygroundRates.machines(request, PlaygroundRates.recipes()));
        api.route("/v1/play/rates", request -> api.onGameThread(() -> PlaygroundRates.read(request, overworld())));
        api.route("/v1/play/reload", request -> PlaygroundReload.take(request.get("jar").getAsString(), request.get("folder").getAsString()));
        api.route("/v1/play/reloaded", request -> PlaygroundReload.state());
        FMLCommonHandler.instance().bus().register(this);
        api.start();
    }

    /** {@code {"dimension", "spots": [[x, z]]}}: the biome the game itself has at each. */
    private static Object biomes(JsonObject request) {
        var world = MinecraftServer.getServer().worldServerForDimension(request.get("dimension").getAsInt());
        var out = new ArrayList<String>();
        for (var each : request.getAsJsonArray("spots")) {
            var spot = each.getAsJsonArray();
            // Asking the chunk, since the world makes one up for land that isn't loaded.
            int x = spot.get(0).getAsInt(), z = spot.get(1).getAsInt();
            out.add(world.getChunkFromBlockCoords(x, z).getBiomeGenForWorldCoords(x & 15, z & 15, world.getWorldChunkManager()).biomeName);
        }
        return Map.of("biomes", out);
    }

    /** {@code {"scene"}}: the one that everything after this is about. */
    private Scene pick(JsonObject request) {
        scene = Scenes.make(request.get("scene").getAsString(), overworld());
        return scene;
    }

    @Mod.EventHandler
    public void stopping(FMLServerStoppingEvent event) throws Exception {
        // Also a build that came in later, which the game doesn't know about. In singleplayer the client goes on.
        if (FMLCommonHandler.instance().getSide().isServer()) PlaygroundReload.stop();
        else if (api != null) {
            FMLCommonHandler.instance().bus().unregister(this);
            api.stop();
            api = null;
        }
    }

    @SubscribeEvent
    public void tick(TickEvent.ServerTickEvent event) {
        if (event.phase != TickEvent.Phase.END) return;
        PlaygroundRates.tick();
        api.tick();
    }

    /** The first time, in the middle of the base and looking at the chests. The game would put them somewhere near, such as on the roof. */
    @SubscribeEvent
    public void joined(PlayerEvent.PlayerLoggedInEvent event) {
        var player = (EntityPlayerMP) event.player;
        if (player.getEntityData().getBoolean(WORLD)) return;
        player.getEntityData().setBoolean(WORLD, true);
        toSpawn(player);
    }

    private static void toSpawn(EntityPlayerMP player) {
        var spawn = overworld().getSpawnPoint();
        player.playerNetServerHandler.setPlayerLocation(spawn.posX + 0.5, spawn.posY, spawn.posZ + 0.5, 180, 10);
    }

    /**
     * What a block really holds, read in another way than the assistant does: from what the block would save. NBT is
     * part of an item's name here, so one that loses its enchantments counts as lost.
     */
    private Map<String, Long> holds(Store<?> store) {
        var out = new TreeMap<String, Long>();
        for (TileEntity half : store.tiles()) count(out, half);
        return out;
    }

    private static void count(Map<String, Long> out, TileEntity tile) {
        var saved = new NBTTagCompound();
        tile.writeToNBT(saved);
        if (saved.hasKey("storage") && saved.getCompoundTag("storage").hasKey("maxstacks")) {
            NBTTagCompound storage = saved.getCompoundTag("storage");
            count(out, ItemStack.loadItemStackFromNBT(storage.getCompoundTag("current_item")), storage.getInteger("amount"));
        } else if (saved.hasKey("Slots") && saved.hasKey("Cap")) {
            var slots = saved.getTagList("Slots", 10);
            for (int i = 0; i < slots.tagCount(); i++) {
                NBTTagCompound slot = slots.getCompoundTagAt(i);
                count(out, ItemStack.loadItemStackFromNBT(slot.getCompoundTag("ItemStack")), slot.getInteger("Count"));
            }
        } else {
            var inventory = (IInventory) tile;
            for (int i = 0; i < Store.size(inventory); i++) {
                ItemStack stack = inventory.getStackInSlot(i);
                if (stack != null) count(out, stack, stack.stackSize);
            }
        }
    }

    private static void count(Map<String, Long> out, ItemStack stack, long count) {
        if (stack != null && count != 0) out.merge(Stacks.key(stack) + (stack.hasTagCompound() ? stack.getTagCompound() : ""), count, Long::sum);
    }

    /** What every block of the storage hall holds, by position. */
    Map<String, Map<String, Long>> census() {
        var out = new LinkedHashMap<String, Map<String, Long>>();
        for (Store<?> store : scene.stores()) out.put(store.position().toString(), holds(store));
        return out;
    }

    /** All of it added up. Two linked barrels are one. */
    Map<String, Long> total(Map<String, Map<String, Long>> census) {
        var out = new TreeMap<String, Long>();
        for (Store<?> store : scene.stores()) {
            if (store.isTwin()) continue;
            census.get(store.position().toString()).forEach((item, count) -> out.merge(item, count, Long::sum));
        }
        return out;
    }

    private static void must(boolean right, String what, Object... details) {
        if (!right) throw new IllegalStateException(what + " " + java.util.Arrays.toString(details));
    }

    /** {@code {"seed", "count"}}: random moves and sorts. Throws at the first item that's lost, copied or misplaced. */
    private Object fuzz(JsonObject request) throws Exception {
        var random = new Random(request.get("seed").getAsLong());
        int moved = 0, refused = 0, sorted = 0;
        long items = 0;
        var why = new TreeMap<String, Integer>();
        var before = census();
        for (int turn = 0; turn < request.get("count").getAsInt(); turn++) {
            if (turn % 10 == 9) {
                sort(random, before);
                sorted++;
                before = census();
                continue;
            }
            JsonObject body = moves(random);
            Object answer;
            try {
                answer = Storage.move(body);
            } catch (Api.Refused no) {
                refused++;
                why.merge(no.getMessage().replaceAll("\\[?-?\\d+, -?\\d+, -?\\d+]?", "#").replaceAll("\\d+", "n").replaceAll("[\\w.]+:[\\w. ]+@n", "item").replaceAll(";.*", ""), 1, Integer::sum);
                must(census().equals(before), "A refused move changed something:", body);
                continue;
            }
            moved++;
            var after = census();
            must(total(after).equals(total(before)), "A move changed how much there is:", body, difference(total(before), total(after)));
            JsonArray done = new JsonParser().parse(GSON.toJson(answer)).getAsJsonObject().getAsJsonArray("moved");
            must(done.size() == body.getAsJsonArray("moves").size(), "Not every move was reported:", body, answer);
            for (JsonElement each : done) for (JsonElement row : each.getAsJsonArray()) items += row.getAsJsonObject().get("count").getAsLong();
            if (done.size() == 1) follow(body, done.get(0).getAsJsonArray(), before, after);
            before = after;
        }
        var out = new LinkedHashMap<String, Object>();
        out.put("moved", moved);
        out.put("items", items);
        out.put("refused", refused);
        out.put("sorted", sorted);
        out.put("why", why);
        return out;
    }

    /** For a single move: the source lost what was reported, the target got it, and nothing else changed. */
    private void follow(JsonObject body, JsonArray rows, Map<String, Map<String, Long>> before, Map<String, Map<String, Long>> after) {
        var move = body.getAsJsonArray("moves").get(0).getAsJsonObject();
        String from = main(move.get("from")), to = main(move.get("to"));
        long told = 0;
        for (JsonElement row : rows) told += row.getAsJsonObject().get("count").getAsLong();
        for (Store<?> store : scene.stores()) {
            if (store.isTwin()) continue;
            String at = store.position().toString();
            long change = sum(after.get(at)) - sum(before.get(at));
            must(change == (at.equals(from) ? -told : at.equals(to) ? told : 0), "Something went to the wrong place:", body, at, change, told);
        }
    }

    /** Linked storage is counted at the one that has the items. */
    private String main(JsonElement at) {
        return scene.store(position(at.getAsJsonArray())).main().position().toString();
    }

    private static long sum(Map<String, Long> counts) {
        return counts.values().stream().mapToLong(Long::longValue).sum();
    }

    static Map<String, Long> difference(Map<String, Long> before, Map<String, Long> after) {
        var out = new TreeMap<>(after);
        before.forEach((item, count) -> out.merge(item, -count, Long::sum));
        out.values().removeIf(count -> count == 0);
        return out;
    }

    private JsonObject moves(Random random) {
        var body = new JsonObject();
        body.addProperty("dimension", 0);
        var moves = new JsonArray();
        for (int i = random.nextInt(4) == 0 ? 1 + random.nextInt(4) : 1; i > 0; i--) {
            // Mostly between places it can use. Now and then one it must refuse.
            var from = pick(random);
            var to = pick(random);
            if (from == to) continue;
            var move = new JsonObject();
            move.add("from", json(from));
            move.add("to", json(to));
            var held = new ArrayList<>(holds(from).entrySet());
            if (!held.isEmpty() && random.nextInt(5) > 0) {
                var item = held.get(random.nextInt(held.size()));
                move.addProperty("item", item.getKey().replaceAll("(@\\d+)\\{.*", "$1"));
                // Sometimes a little more than there is.
                if (random.nextInt(4) > 0) move.addProperty("count", 1 + random.nextInt((int) Math.min(5000, item.getValue() + 3)));
            }
            moves.add(move);
        }
        body.add("moves", moves);
        return body;
    }

    private Store<?> pick(Random random) {
        List<Store<?>> from = scene.stores();
        if (random.nextInt(25) > 0) from = usable();
        return from.get(random.nextInt(from.size()));
    }

    private List<Store<?>> usable() {
        return scene.stores().stream().<Store<?>>filter(Store::isUsable).toList();
    }

    static List<Integer> position(JsonArray at) {
        return List.of(at.get(0).getAsInt(), at.get(1).getAsInt(), at.get(2).getAsInt());
    }

    static JsonArray json(Store<?> store) {
        return new JsonParser().parse(store.position().toString()).getAsJsonArray();
    }

    /** Sorts a few chests. Each keeps its items, and a second sort finds nothing to do. */
    private void sort(Random random, Map<String, Map<String, Long>> before) throws Exception {
        var body = new JsonObject();
        body.addProperty("dimension", 0);
        var places = new JsonArray();
        List<Store<?>> usable = usable();
        for (int i = 0; i < 3; i++) places.add(json(usable.get(random.nextInt(usable.size()))));
        body.add("containers", places);
        Storage.sort(body);
        must(census().equals(before), "Sorting changed what a chest holds:", body);
        must(!GSON.toJson(Storage.sort(body)).contains("\"changed\":true"), "A second sort changed something:", body);
    }

    /** Both halves of a double chest, as the player sees them. */
    private List<IInventory> inventories(JsonObject request) {
        return scene.store(position(request.getAsJsonArray("position"))).tiles().stream().map(each -> (IInventory) each).toList();
    }

    private static List<String> slots(List<IInventory> inventories) {
        var out = new ArrayList<String>();
        for (IInventory inventory : inventories) {
            for (int i = 0; i < Store.size(inventory); i++) {
                ItemStack stack = inventory.getStackInSlot(i);
                out.add(stack == null ? "" : stack.stackSize + " " + Stacks.key(stack) + (stack.hasTagCompound() ? stack.getTagCompound() : ""));
            }
        }
        return out;
    }

    /** {@code {"position", "seed"}}: a mess with some of everything in it. The same seed makes the same mess. */
    private Object shuffle(JsonObject request) {
        var random = new Random(request.get("seed").getAsLong());
        List<IInventory> inventories = inventories(request);
        int size = inventories.stream().mapToInt(Store::size).sum();
        var stacks = new ArrayList<ItemStack>();
        List<ItemStack> kinds = Goods.oddments();
        while (stacks.size() < size * 3 / 4) {
            ItemStack stack = kinds.get(random.nextInt(kinds.size())).copy();
            stack.stackSize = 1 + random.nextInt(stack.getMaxStackSize());
            stacks.add(stack);
        }
        while (stacks.size() < size) stacks.add(null);
        Collections.shuffle(stacks, random);
        int next = 0;
        for (IInventory inventory : inventories) for (int i = 0; i < Store.size(inventory); i++) inventory.setInventorySlotContents(i, stacks.get(next++));
        return Map.of("slots", slots(inventories));
    }

    /** {@code {"slot", "give"}}: what's in the player's slot, after putting a used pickaxe there if asked. */
    private static Object tool(JsonObject request) throws Api.Refused {
        var inventory = World.online(null).inventory;
        int slot = request.get("slot").getAsInt();
        if (request.get("give").getAsBoolean()) inventory.setInventorySlotContents(slot, Goods.usedPickaxe());
        ItemStack stack = inventory.getStackInSlot(slot);
        return Map.of("stack", stack == null ? "nothing" : Stacks.key(stack) + stack.getTagCompound());
    }

    /** {@code {"position"}}: puts the player in front of some storage, so that they can open it. {@code {"to": [x, y, z, yaw, pitch]}}: anywhere. */
    private Object visit(JsonObject request) throws Api.Refused {
        EntityPlayerMP player = World.online(null);
        player.closeScreen();
        if (request.has("to")) {
            var to = request.getAsJsonArray("to");
            player.playerNetServerHandler.setPlayerLocation(to.get(0).getAsDouble(), to.get(1).getAsDouble(), to.get(2).getAsDouble(), to.get(3).getAsFloat(), to.get(4).getAsFloat());
            return Map.of();
        }
        List<Integer> at = position(request.getAsJsonArray("position"));
        Store<?> store = scene.store(at);
        player.playerNetServerHandler.setPlayerLocation(at.get(0) + 0.5 + store.front().offsetX * 2, at.get(1), at.get(2) + 0.5 + store.front().offsetZ * 2, store.yaw(), 40);
        return Map.of("side", store.front().ordinal());
    }

    static WorldServer overworld() {
        return DimensionManager.getWorld(0);
    }
}
