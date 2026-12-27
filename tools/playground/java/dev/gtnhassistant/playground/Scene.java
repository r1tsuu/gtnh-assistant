package dev.gtnhassistant.playground;

import com.google.gson.JsonObject;
import com.google.gson.JsonParser;
import dev.gtnhassistant.Stacks;
import gregtech.api.enums.ItemList;
import gregtech.api.enums.MetaTileEntityIDs;
import java.util.ArrayList;
import java.util.HashSet;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.Set;
import java.util.TreeMap;
import net.minecraft.init.Blocks;
import net.minecraft.item.ItemStack;
import net.minecraft.tileentity.TileEntitySign;
import net.minecraft.world.WorldServer;
import net.minecraftforge.common.util.ForgeDirection;

/**
 * A place to try the assistant in, described with builders:
 *
 * <pre>{@code
 * scene.room(-6, -5, 6, 5).door(SOUTH, 0, 1);
 * scene.chest("Chest", "minecraft:chest").at(0, -4).facing(SOUTH).holds(Goods.item(Blocks.cobblestone, 64));
 * scene.machine(ItemList.Machine_LV_Macerator).at(0, 2).input(Goods.item(Items.bone, 64));
 * scene.expect("It counts the cobblestone", "list_owned", "{}", "64 Cobblestone");
 * }</pre>
 *
 * Nothing is there until {@link #build}. X and z are the world's, with the player's spawn at 0, 7, and heights go from
 * the ground up. The ground under it all is made level first. The scene knows what everything holds, so it can check the assistant's totals and fill itself again.
 */
public final class Scene {
    /** Something the assistant's tool has to answer, as a regular expression to find in it. */
    private record Expected(String what, String tool, JsonObject arguments, String answer) {}

    /** Moves to try with storage that breaks: the item goes from the source to each of the others, and on to the spare. */
    public record Breaks(ItemStack item, Store<?> source, Store<?> spare, List<Store<?>> through) {}

    private record Sign(int x, int z, String... lines) {}

    /** Room around the things for the blocks of a multiblock. */
    private static final int MARGIN = 8;

    private final WorldServer world;
    private final List<Room> rooms = new ArrayList<>();
    private final List<Thing<?>> things = new ArrayList<>();
    private final List<Sign> signs = new ArrayList<>();
    private final List<Expected> expected = new ArrayList<>();
    private final Set<String> used = new HashSet<>();
    private Breaks breaks;
    /** The first air above the ground. */
    private int floor;

    public Scene(WorldServer world) {
        this.world = world;
        floor = world.getSpawnPoint().posY;
    }

    WorldServer world() {
        return world;
    }

    int floor() {
        return floor;
    }

    void uses(String item) {
        used.add(item);
    }

    private <T extends Thing<?>> T add(T thing) {
        things.add(thing);
        return thing;
    }

    // What a scene is made of.

    public Room room(int west, int north, int east, int south) {
        var room = new Room(this, west, north, east, south);
        rooms.add(room);
        return room;
    }

    /** Any block, by its key. */
    @SuppressWarnings("rawtypes")
    public Thing<?> block(String key) {
        return add(new Thing(this, key));
    }

    /** Anything with slots, by its key. */
    public Chest chest(String name, String key) {
        return add(new Chest(this, name, key));
    }

    /** @param drawers one, two or four in a block */
    public Drawers drawers(String name, int drawers) {
        return add(new Drawers(this, name, drawers));
    }

    public Barrel barrel(String name) {
        return add(new Barrel(this, name));
    }

    /** A super or quantum chest. */
    public DigitalChest digitalChest(String name, ItemList chest) {
        return add(new DigitalChest(this, name, Stacks.key(chest.get(1))));
    }

    public Machine machine(ItemList machine) {
        return add(new Machine(this, Stacks.key(machine.get(1))));
    }

    /** For the ones that ItemList lacks. */
    public Machine machine(MetaTileEntityIDs machine) {
        return add(new Machine(this, Goods.key(machine)));
    }

    /** By its ore dictionary name, such as {@code cableGt01Tin}, {@code pipeMediumPotin} for fluids, or {@code pipeMediumTin} for items. */
    public Cable cable(String name) {
        return add(new Cable(this, Goods.key(name)));
    }

    /** A chest for machines, by its key. */
    public Supply supply(String key) {
        return add(new Supply(this, key));
    }

    /** Endless water, for what's on top of it. */
    public Well well() {
        return add(new Well(this));
    }

    /** It empties what's above it into what it faces. */
    public Thing<?> hopper() {
        return block("minecraft:hopper");
    }

    /** Standing, and read from the north. */
    public Scene sign(int x, int z, String... lines) {
        signs.add(new Sign(x, z, lines));
        return this;
    }

    // What to check in it. Totals, a restart, random moves and sorting are checked in every scene.

    /** @param answer a regular expression to find in the tool's answer */
    public Scene expect(String what, String tool, String arguments, String answer) {
        expected.add(new Expected(what, tool, new JsonParser().parse(arguments).getAsJsonObject(), answer));
        return this;
    }

    /** Tries storage that breaks in the middle of a move. Only Iron Chests, JABBA barrels and drawers can break, one at a time. */
    public Scene breaks(ItemStack item, Store<?> source, Store<?> spare, Store<?>... through) {
        breaks = new Breaks(item, source, spare, List.of(through));
        return this;
    }

    public Breaks breaks() {
        return breaks;
    }

    // For the checks.

    public List<Store<?>> stores() {
        return things.stream().<Store<?>>mapMulti((thing, out) -> {
            if (thing instanceof Store<?> store) out.accept(store);
        }).toList();
    }

    public Store<?> store(List<Integer> position) {
        return stores().stream().filter(store -> store.position().equals(position)).findFirst().orElseThrow(() -> new IllegalArgumentException("No storage at " + position));
    }

    /** Puts everything in the world, and says what the assistant should find. */
    public Object build() {
        world.levelSaving = false;
        // A chunk that isn't loaded swallows whatever is put in it. Those around the spawn point then stay loaded.
        world.setSpawnLocation(0, floor, 7);
        int[] area = area();
        for (int x = (area[0] >> 4) - 1; x <= (area[2] >> 4) + 1; x++) for (int z = (area[1] >> 4) - 1; z <= (area[3] >> 4) + 1; z++) world.theChunkProviderServer.loadChunk(x, z);
        floor = Terrain.level(world, area[0], area[1], area[2], area[3]);
        world.setSpawnLocation(0, floor, 7);
        world.setWorldTime(6000);
        // Always clear, for solar boilers.
        world.getWorldInfo().setRaining(false);
        world.getWorldInfo().setThundering(false);
        world.getWorldInfo().setRainTime(Integer.MAX_VALUE);
        world.getWorldInfo().setThunderTime(Integer.MAX_VALUE);
        for (String rule : List.of("doDaylightCycle", "doMobSpawning", "doFireTick")) world.getGameRules().setOrCreateGameRule(rule, "false");
        rooms.forEach(Room::place);
        things.forEach(Thing::place);
        for (Store<?> store : stores()) label(store);
        for (Sign sign : signs) {
            world.setBlock(sign.x, floor, sign.z, Blocks.standing_sign, 8, 2);
            write(sign.x, floor, sign.z, sign.lines);
        }
        things.forEach(Thing::finish);
        var out = describe();
        out.put("stock", fill());
        return out;
    }

    /** Empties the storage and puts the scene's items back in. Says how many of each there are. */
    public Map<String, Long> fill() {
        var stock = new TreeMap<String, Long>();
        stores().forEach(Store::empty);
        stores().forEach(store -> store.fill(stock));
        stock.keySet().removeAll(used);
        return stock;
    }

    /** Where everything is, and what to expect. The base goes in the assistant's config. */
    public Map<String, Object> describe() {
        var out = new LinkedHashMap<String, Object>();
        int[] area = area();
        out.put("center", List.of((area[0] + area[2]) / 2, (area[1] + area[3]) / 2));
        out.put("radius", (Math.max(area[2] - area[0], area[3] - area[1]) + 1) / 2);
        out.put("spots", stores().stream().map(store -> {
            var row = new LinkedHashMap<String, Object>();
            row.put("name", store.name());
            row.put("position", store.position());
            row.put("usable", store.isUsable());
            row.put("chest", store.isChest());
            row.put("twin", store.isTwin());
            return row;
        }).toList());
        out.put("expected", expected);
        out.put("breaks", breaks != null);
        return out;
    }

    /** West, north, east and south of everything, with a margin. */
    private int[] area() {
        var out = new int[] {0, 0, 0, 7};
        for (Room room : rooms) grow(out, room.west, room.north, room.east, room.south);
        for (Thing<?> thing : things) grow(out, thing.x, thing.z, thing.x, thing.z);
        return new int[] {out[0] - MARGIN, out[1] - MARGIN, out[2] + MARGIN, out[3] + MARGIN};
    }

    private static void grow(int[] area, int west, int north, int east, int south) {
        area[0] = Math.min(area[0], west);
        area[1] = Math.min(area[1], north);
        area[2] = Math.max(area[2], east);
        area[3] = Math.max(area[3], south);
    }

    /** Its name on the wall behind it, two above the block. */
    private void label(Store<?> store) {
        int y = floor + store.up + 2;
        ForgeDirection front = store.front();
        world.setBlock(store.x, y, store.z, Blocks.wall_sign, front.ordinal(), 2);
        var lines = new String[] {"", "", "", store.isUsable() ? "" : "(count only)"};
        int line = 0;
        for (String word : store.name().split(" ")) {
            if (line < 2 && !lines[line].isEmpty() && lines[line].length() + word.length() > 14) line++;
            lines[line] += (lines[line].isEmpty() ? "" : " ") + word;
        }
        write(store.x, y, store.z, lines);
    }

    private void write(int x, int y, int z, String... lines) {
        if (world.getTileEntity(x, y, z) instanceof TileEntitySign sign) System.arraycopy(lines, 0, sign.signText, 0, Math.min(4, lines.length));
        world.markBlockForUpdate(x, y, z);
    }
}
