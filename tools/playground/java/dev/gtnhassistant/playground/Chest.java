package dev.gtnhassistant.playground;

import java.util.List;
import java.util.Map;
import java.util.TreeMap;
import net.minecraft.inventory.IInventory;
import net.minecraft.item.ItemStack;
import net.minecraft.tileentity.TileEntity;
import net.minecraftforge.common.util.ForgeDirection;

/** Anything with slots: a chest of any mod, or a shulker box. */
public final class Chest extends Store<Chest> {
    private final TreeMap<Integer, ItemStack> items = new TreeMap<>();
    private boolean isDouble;
    private Chest other;

    Chest(Scene scene, String name, String key) {
        super(scene, name, key);
    }

    /** With a second one to the east of it, or to the south. */
    public Chest twoWide() {
        isDouble = true;
        return this;
    }

    /** An ender chest shows the same items as every other one with its colors. This is the one that has them. */
    public Chest twinOf(Chest other) {
        this.other = other;
        return this;
    }

    public Chest holds(int slot, ItemStack stack) {
        if (items.putIfAbsent(slot, stack) != null) throw new IllegalArgumentException(name() + " already has something in slot " + slot);
        return this;
    }

    /** In the first slots that are still free in the scene. */
    public Chest holds(ItemStack... stacks) {
        int slot = 0;
        for (ItemStack stack : stacks) {
            while (items.containsKey(slot)) slot++;
            items.put(slot, stack);
        }
        return this;
    }

    @Override
    public boolean isTwin() {
        return other != null;
    }

    @Override
    public Store<?> main() {
        return other == null ? this : other;
    }

    @Override
    public boolean isChest() {
        return true;
    }

    @Override
    void place() {
        super.place();
        if (isDouble) put(x + (isAcross() ? 1 : 0), z + (isAcross() ? 0 : 1));
    }

    private boolean isAcross() {
        return front == ForgeDirection.NORTH || front == ForgeDirection.SOUTH;
    }

    @Override
    public List<TileEntity> tiles() {
        if (!isDouble) return super.tiles();
        return List.of(tile(), scene.world().getTileEntity(x + (isAcross() ? 1 : 0), scene.floor() + up, z + (isAcross() ? 0 : 1)));
    }

    @Override
    void empty() {
        for (TileEntity half : tiles()) for (int i = 0; i < size((IInventory) half); i++) ((IInventory) half).setInventorySlotContents(i, null);
    }

    @Override
    void fill(Map<String, Long> stock) {
        List<TileEntity> halves = tiles();
        int size = size((IInventory) halves.getFirst());
        items.forEach((slot, stack) -> {
            ((IInventory) halves.get(slot / size)).setInventorySlotContents(slot % size, stack.copy());
            count(stock, stack, stack.stackSize);
        });
    }
}
