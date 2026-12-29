package dev.gtnhassistant.playground;

import dev.gtnhassistant.Stacks;
import gregtech.api.enums.ItemList;
import gregtech.api.enums.MetaTileEntityIDs;
import java.util.ArrayList;
import java.util.List;
import java.util.Map;
import net.minecraft.init.Blocks;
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
 * }</pre>
 *
 * Nothing is there until {@link #build}. X and z are the world's, with the player's spawn at 0, 7, and heights go from
 * the ground up. The ground under it all is made level first.
 */
public final class Scene {
    private record Sign(int x, int z, String... lines) {}

    /** Room around the things for the blocks of a multiblock. */
    private static final int MARGIN = 8;

    private final WorldServer world;
    private final List<Room> rooms = new ArrayList<>();
    private final List<Thing<?>> things = new ArrayList<>();
    private final List<Sign> signs = new ArrayList<>();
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

    /** Puts everything in the world, and says where it is. */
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
        stores().forEach(Store::empty);
        stores().forEach(Store::fill);
        return describe();
    }

    private List<Store<?>> stores() {
        return things.stream().<Store<?>>mapMulti((thing, out) -> {
            if (thing instanceof Store<?> store) out.accept(store);
        }).toList();
    }

    /** Where it is, for the base in the assistant's config. */
    public Map<String, Object> describe() {
        int[] area = area();
        return Map.of("center", List.of((area[0] + area[2]) / 2, (area[1] + area[3]) / 2), "radius", (Math.max(area[2] - area[0], area[3] - area[1]) + 1) / 2);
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
