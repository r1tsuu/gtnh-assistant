package dev.gtnhassistant.playground;

import java.util.ArrayList;
import java.util.List;
import net.minecraft.inventory.IInventory;
import net.minecraft.item.ItemStack;

/** A chest that machines take from or fill. It has no sign. */
public final class Supply extends Thing<Supply> {
    private final List<ItemStack> items = new ArrayList<>();

    Supply(Scene scene, String key) {
        super(scene, key);
    }

    public Supply holds(ItemStack stack, int stacks) {
        for (int i = 0; i < stacks; i++) items.add(stack);
        return this;
    }

    @Override
    void place() {
        super.place();
        for (int i = 0; i < items.size(); i++) ((IInventory) tile()).setInventorySlotContents(i, items.get(i).copy());
    }
}
