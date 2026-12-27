package dev.gtnhassistant.playground;

import java.util.ArrayList;
import java.util.List;
import net.minecraft.init.Blocks;
import net.minecraft.world.WorldServer;
import net.minecraftforge.common.util.ForgeDirection;

/** A wooden hall with windows and lamps. Its walls are inside the corners it's given. */
public final class Room {
    private record Door(ForgeDirection side, int from, int to) {}

    final int west, north, east, south;
    private final Scene scene;
    private final List<Door> doors = new ArrayList<>();
    private int height = 5, lamps = 4;

    Room(Scene scene, int west, int north, int east, int south) {
        this.scene = scene;
        this.west = west;
        this.north = north;
        this.east = east;
        this.south = south;
    }

    public Room height(int blocks) {
        height = blocks;
        return this;
    }

    /** A lamp in the ceiling at every so many blocks. */
    public Room lamps(int apart) {
        lamps = apart;
        return this;
    }

    /** An opening in a wall, from one x or z to another. */
    public Room door(ForgeDirection side, int from, int to) {
        doors.add(new Door(side, from, to));
        return this;
    }

    private boolean isDoor(int x, int z) {
        for (Door door : doors) {
            boolean here = switch (door.side) {
                case NORTH -> z == north;
                case SOUTH -> z == south;
                case WEST -> x == west;
                default -> x == east;
            };
            int along = door.side.offsetX == 0 ? x : z;
            if (here && along >= door.from && along <= door.to) return true;
        }
        return false;
    }

    void place() {
        WorldServer world = scene.world();
        int floor = scene.floor();
        for (int x = west; x <= east; x++) for (int z = north; z <= south; z++) {
            world.setBlock(x, floor - 1, z, Blocks.stonebrick);
            boolean lamp = Math.floorMod(x, lamps) == 0 && Math.floorMod(z, lamps) == 0;
            world.setBlock(x, floor + height, z, lamp ? Blocks.glowstone : Blocks.planks, lamp ? 0 : 1, 2);
            boolean xWall = x == west || x == east, zWall = z == north || z == south;
            for (int y = floor; y < floor + height; y++) {
                if (!xWall && !zWall || isDoor(x, z) && y < floor + 3) world.setBlockToAir(x, y, z);
                else if (xWall && zWall) world.setBlock(x, y, z, Blocks.log, 1, 2);
                // Above the signs.
                else if (y >= floor + 3 && Math.floorMod(x + z, 4) != 0) world.setBlock(x, y, z, Blocks.glass_pane);
                else world.setBlock(x, y, z, Blocks.planks);
            }
        }
    }
}
