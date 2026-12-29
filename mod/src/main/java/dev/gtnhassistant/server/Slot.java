package dev.gtnhassistant.server;

import dev.gtnhassistant.Stacks;
import net.minecraft.inventory.IInventory;
import net.minecraft.item.ItemStack;

/**
 * One place for one kind of item, and what a request wants in it: a chest's slot, a whole barrel or a drawer. The game
 * doesn't see {@code now} until {@link #write}. Its count can be far over a stack.
 */
abstract class Slot {
    ItemStack before, now;

    /** For a constructor, once {@link #read} works. */
    final void start() {
        before = read();
        now = ItemStack.copyItemStack(before);
    }

    /** A copy of what the game has there, or null. */
    abstract ItemStack read();

    abstract void write(ItemStack stack);

    /** The most of this item it can have. Only asked for the item that's there, or when it's empty. */
    abstract int most(ItemStack stack);

    /** The object that really keeps the items. Two blocks can share one. */
    abstract Object holder();

    /** How many more of this fit. */
    final int space(ItemStack stack) {
        if (now != null && !same(now, stack)) return 0;
        return Math.max(0, most(stack) - (now == null ? 0 : now.stackSize));
    }

    final void add(ItemStack stack, int count) {
        now = sized(stack, (now == null ? 0 : now.stackSize) + count);
    }

    final void take(int count) {
        now = sized(now, now.stackSize - count);
    }

    final boolean changed() {
        return !ItemStack.areItemStacksEqual(before, now);
    }

    static boolean same(ItemStack a, ItemStack b) {
        return a.getItem() == b.getItem()
                && a.getItemDamage() == b.getItemDamage()
                && ItemStack.areItemStackTagsEqual(a, b);
    }

    static ItemStack sized(ItemStack stack, int count) {
        if (count == 0) return null;
        ItemStack out = stack.copy();
        out.stackSize = count;
        return out;
    }

    /** A slot of an ordinary inventory. */
    static final class Cell extends Slot {
        private final IInventory inventory;
        private final int index;

        Cell(IInventory inventory, int index) {
            this.inventory = inventory;
            this.index = index;
            start();
        }

        @Override
        ItemStack read() {
            ItemStack stack = inventory.getStackInSlot(index);
            return Stacks.isReal(stack) && stack.stackSize > 0 ? stack.copy() : null;
        }

        @Override
        void write(ItemStack stack) {
            inventory.setInventorySlotContents(index, ItemStack.copyItemStack(stack));
        }

        @Override
        int most(ItemStack stack) {
            return inventory.isItemValidForSlot(index, stack) ? room(stack) : 0;
        }

        int room(ItemStack stack) {
            return Math.min(stack.getMaxStackSize(), inventory.getInventoryStackLimit());
        }

        @Override
        Object holder() {
            return inventory;
        }

        @Override
        public String toString() {
            return "Slot " + index + " of " + inventory;
        }
    }
}
