package dev.gtnhassistant.server;

import java.util.List;
import mcp.mobius.betterbarrels.common.blocks.IBarrelStorage;
import mcp.mobius.betterbarrels.common.blocks.TileEntityBarrel;
import net.minecraft.item.ItemStack;
import net.minecraft.tileentity.TileEntity;

/**
 * JABBA's barrels. Their inventory slots show at most a stack of what's inside, and a full barrel's input slot shows
 * items that aren't there, so this asks the barrel itself. Only loaded when the pack has JABBA.
 */
final class Jabba {
    private Jabba() {}

    static List<Slot> slots(TileEntity tile) {
        return List.of(new Barrel((TileEntityBarrel) tile));
    }

    static boolean isEndless(TileEntity tile) {
        return ((TileEntityBarrel) tile).getStorage().isCreative();
    }

    /** The barrel's number when it shares its items with others, or null. */
    static Integer link(TileEntity tile) {
        var barrel = (TileEntityBarrel) tile;
        return barrel.coreUpgrades.hasEnder && barrel.isLinked ? barrel.id : null;
    }

    private static final class Barrel extends Slot {
        private final TileEntityBarrel tile;
        private final IBarrelStorage storage;

        Barrel(TileEntityBarrel tile) {
            this.tile = tile;
            storage = tile.getStorage();
            start();
        }

        @Override
        ItemStack read() {
            return storage.hasItem() && storage.getAmount() > 0 ? sized(storage.getItem(), storage.getAmount()) : null;
        }

        @Override
        int most(ItemStack stack) {
            // A locked barrel keeps its item when it's empty. It would take what the ore dictionary calls the same and
            // turn it into its own, and with a void upgrade it would destroy what's too much. This does neither.
            if (storage.isGhosting() && !(storage.hasItem() && same(storage.getItem(), stack))) return 0;
            return Math.multiplyExact(storage.getMaxStacks(), stack.getMaxStackSize());
        }

        @Override
        void write(ItemStack stack) {
            if (stack != null && storage.hasItem() && same(storage.getItem(), stack)) {
                tile.setStoredItemCount(stack.stackSize);
                return;
            }
            // Emptied first: its output slot would keep the old item.
            tile.setStoredItemCount(0);
            if (stack != null) tile.setStoredItemType(stack, stack.stackSize);
        }

        @Override
        Object holder() {
            return storage;
        }

        @Override
        public String toString() {
            return "The barrel at " + tile.xCoord + ", " + tile.yCoord + ", " + tile.zCoord;
        }
    }
}
