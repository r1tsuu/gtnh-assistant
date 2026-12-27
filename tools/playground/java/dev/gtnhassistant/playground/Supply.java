package dev.gtnhassistant.playground;

import dev.gtnhassistant.Stacks;
import java.util.ArrayList;
import java.util.List;
import net.minecraft.inventory.IInventory;
import net.minecraft.item.ItemStack;

/** A chest that machines take from or fill. What's in it changes all the time, so it's no part of the scene's totals. */
public final class Supply extends Thing<Supply> {
    private final List<ItemStack> items = new ArrayList<>();

    Supply(Scene scene, String key) {
        super(scene, key);
    }

    public Supply holds(ItemStack stack, int stacks) {
        for (int i = 0; i < stacks; i++) items.add(stack);
        scene.uses(Stacks.key(stack));
        return this;
    }

    @Override
    void place() {
        super.place();
        for (int i = 0; i < items.size(); i++) ((IInventory) tile()).setInventorySlotContents(i, items.get(i).copy());
    }
}
