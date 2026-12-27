package dev.gtnhassistant.playground;

import dev.gtnhassistant.Stacks;
import gregtech.api.interfaces.tileentity.IGregTechTileEntity;
import java.util.List;
import net.minecraft.entity.player.EntityPlayer;
import net.minecraft.item.ItemBlock;
import net.minecraft.item.ItemStack;
import net.minecraft.tileentity.TileEntity;
import net.minecraft.tileentity.TileEntityHopper;
import net.minecraft.world.WorldServer;
import net.minecraftforge.common.util.FakePlayerFactory;
import net.minecraftforge.common.util.ForgeDirection;

/** A block in a scene, put down as a player who stands in front of it would. */
public class Thing<T extends Thing<T>> {
    protected final Scene scene;
    protected final String key;
    int x, up, z;
    protected ForgeDirection front = ForgeDirection.NORTH;

    Thing(Scene scene, String key) {
        this.scene = scene;
        this.key = key;
    }

    @SuppressWarnings("unchecked")
    protected final T self() {
        return (T) this;
    }

    /** On the ground. */
    public final T at(int x, int z) {
        return at(x, 0, z);
    }

    /** @param up how far above the ground */
    public final T at(int x, int up, int z) {
        this.x = x;
        this.up = up;
        this.z = z;
        return self();
    }

    public final T facing(ForgeDirection front) {
        this.front = front;
        return self();
    }

    public final ForgeDirection front() {
        return front;
    }

    public final List<Integer> position() {
        return List.of(x, scene.floor() + up, z);
    }

    public final TileEntity tile() {
        return scene.world().getTileEntity(x, scene.floor() + up, z);
    }

    /** How a player who looks at its front is turned. */
    public final float yaw() {
        return switch (front) {
            case NORTH -> 0;
            case EAST -> 90;
            case WEST -> -90;
            default -> 180;
        };
    }

    void place() {
        put(x, z);
    }

    /** Once every block of the scene is there. */
    void finish() {}

    protected final TileEntity put(int x, int z) {
        WorldServer world = scene.world();
        int y = scene.floor() + up;
        ItemStack stack = Goods.item(key, 1);
        EntityPlayer player = FakePlayerFactory.getMinecraft(world);
        player.setPositionAndRotation(x + 0.5 + front.offsetX * 2, y, z + 0.5 + front.offsetZ * 2, yaw(), 0);
        world.setBlockToAir(x, y, z);
        var item = (ItemBlock) stack.getItem();
        if (!item.placeBlockAt(stack, player, world, x, y, z, 1, 0.5f, 0, 0.5f, item.getMetadata(stack.getItemDamage()))) throw new IllegalStateException("Couldn't place " + key + " at " + x + ", " + y + ", " + z);
        TileEntity tile = world.getTileEntity(x, y, z);
        if (tile instanceof IGregTechTileEntity machine) machine.setFrontFacing(front);
        if (tile instanceof TileEntityHopper) world.setBlockMetadataWithNotify(x, y, z, front.ordinal(), 2);
        return tile;
    }

    @Override
    public String toString() {
        return Stacks.name(Goods.item(key, 1)) + " at " + position();
    }
}
