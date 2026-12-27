package dev.gtnhassistant.playground;

import net.minecraft.init.Blocks;
import net.minecraftforge.common.util.ForgeDirection;

/**
 * A Water Reservoir under the ground, with water on its sides, which it needs. It never runs out, and fills whatever is
 * on top of it. Keep it covered: when the water freezes, it stops.
 */
public final class Well extends Thing<Well> {
    Well(Scene scene) {
        super(scene, "RIO:tile.machine@0");
    }

    @Override
    void place() {
        super.place();
        for (ForgeDirection side : new ForgeDirection[] {ForgeDirection.NORTH, ForgeDirection.SOUTH, ForgeDirection.WEST, ForgeDirection.EAST}) {
            scene.world().setBlock(x + side.offsetX, scene.floor() + up, z + side.offsetZ, Blocks.water);
        }
    }
}
