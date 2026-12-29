package dev.gtnhassistant.server;

import com.jaquadro.minecraft.storagedrawers.api.storage.IDrawer;
import com.jaquadro.minecraft.storagedrawers.api.storage.attribute.LockAttribute;
import com.jaquadro.minecraft.storagedrawers.block.tile.TileEntityDrawers;
import java.util.ArrayList;
import java.util.List;
import java.util.UUID;
import net.minecraft.item.ItemStack;
import net.minecraft.tileentity.TileEntity;

/**
 * Storage Drawers. Their inventory slots show at most a stack, and a full drawer's input slot shows items that aren't
 * there, so this asks each drawer. Only loaded when the pack has the mod.
 */
final class Drawers {
    private Drawers() {}

    static List<Slot> slots(TileEntity tile) {
        var drawers = (TileEntityDrawers) tile;
        var out = new ArrayList<Slot>();
        for (int i = 0; i < drawers.getDrawerCount(); i++) out.add(new Drawer(drawers, drawers.getDrawer(i)));
        return out;
    }

    static boolean isEndless(TileEntity tile) {
        return ((TileEntityDrawers) tile).isVending();
    }

    /** Why this player can't use the drawers, or null. */
    static String refusal(TileEntity tile, String player) {
        var drawers = (TileEntityDrawers) tile;
        // Taped shut, or framed drawers without their frame.
        for (int i = 0; i < drawers.getDrawerCount(); i++)
            if (!drawers.isDrawerEnabled(i)) return "are taped shut or unfinished";
        UUID owner = drawers.getOwner();
        return owner == null || owner.toString().equals(player) ? null : "are locked to another player";
    }

    private static final class Drawer extends Slot {
        private final TileEntityDrawers tile;
        private final IDrawer drawer;

        Drawer(TileEntityDrawers tile, IDrawer drawer) {
            this.tile = tile;
            this.drawer = drawer;
            start();
        }

        @Override
        ItemStack read() {
            return drawer.isEmpty() ? null : sized(drawer.getStoredItemPrototype(), drawer.getStoredItemCount());
        }

        @Override
        int most(ItemStack stack) {
            // As with barrels, only the very same item. A void upgrade gets nothing to destroy.
            boolean locked = tile.isLocked(LockAttribute.LOCK_EMPTY) || tile.isLocked(LockAttribute.LOCK_POPULATED);
            if (locked && (drawer.isEmpty() || !same(drawer.getStoredItemPrototype(), stack))) return 0;
            return drawer.getMaxCapacity(stack);
        }

        @Override
        void write(ItemStack stack) {
            if (stack == null) drawer.setStoredItemCount(0);
            else if (!drawer.isEmpty() && same(drawer.getStoredItemPrototype(), stack))
                drawer.setStoredItemCount(stack.stackSize);
            else drawer.setStoredItem(stack, stack.stackSize);
            // This also brings the slots for pipes and hoppers up to date.
            tile.markDirty();
        }

        @Override
        Object holder() {
            return drawer;
        }

        @Override
        public String toString() {
            return "A drawer at " + tile.xCoord + ", " + tile.yCoord + ", " + tile.zCoord;
        }
    }
}
