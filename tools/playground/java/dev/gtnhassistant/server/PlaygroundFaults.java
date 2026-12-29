package dev.gtnhassistant.server;

import com.google.gson.JsonArray;
import com.google.gson.JsonObject;
import com.jaquadro.minecraft.storagedrawers.block.tile.TileEntityDrawersStandard;
import cpw.mods.fml.common.registry.GameRegistry;
import cpw.mods.ironchest.TileEntityIronChest;
import dev.gtnhassistant.Api;
import dev.gtnhassistant.Stacks;
import dev.gtnhassistant.playground.Scene;
import dev.gtnhassistant.playground.Store;
import java.util.List;
import java.util.Map;
import mcp.mobius.betterbarrels.common.blocks.TileEntityBarrel;
import net.minecraft.item.ItemStack;
import net.minecraft.nbt.NBTTagCompound;
import net.minecraft.tileentity.TileEntity;

/** Storage that breaks while it's being written to. Everything has to go back to where it was. */
final class PlaygroundFaults {
    /** In singleplayer the world can open more than once. */
    private static boolean isRegistered;

    private PlaygroundFaults() {}

    /** A block without a name can't be saved, and that's how the playground looks into it. */
    static void register() {
        if (isRegistered) return;
        isRegistered = true;
        for (var broken : List.of(BrokenChest.class, BrokenBarrel.class, BrokenDrawers.class)) GameRegistry.registerTileEntity(broken, broken.getName());
    }

    /** Breaks at one write, counted down, and works again after it. Either it throws, or it quietly loses an item. */
    private static final class Fuse {
        int left;
        final boolean loud;

        Fuse(int left, boolean loud) {
            this.left = left;
            this.loud = loud;
        }

        /** Whether to lose an item now. */
        boolean blows() {
            if (--left != 0) return false;
            if (loud) throw new IllegalStateException("Broken on purpose");
            return true;
        }
    }

    public static final class BrokenChest extends TileEntityIronChest {
        Fuse fuse;

        @Override
        public void setInventorySlotContents(int slot, ItemStack stack) {
            if (fuse == null || !fuse.blows()) super.setInventorySlotContents(slot, stack);
        }
    }

    public static final class BrokenBarrel extends TileEntityBarrel {
        Fuse fuse;

        @Override
        public void setStoredItemCount(int amount) {
            super.setStoredItemCount(fuse != null && fuse.blows() ? Math.max(0, amount - 1) : amount);
        }
    }

    public static final class BrokenDrawers extends TileEntityDrawersStandard {
        Fuse fuse;

        @Override
        public void markDirty() {
            super.markDirty();
            if (fuse != null && fuse.blows()) getDrawer(0).setStoredItemCount(Math.max(0, getDrawer(0).getStoredItemCount() - 1));
        }
    }

    /** Moves the scene's item from one chest to several kinds of storage at once, once for each way that one can break. */
    static Object run(Scene scene, Playground playground) {
        scene.fill();
        int broke = 0;
        for (boolean loud : List.of(true, false)) for (Store<?> store : scene.breaks().through()) broke += each(scene, playground, store, loud);
        return Map.of("broke", broke);
    }

    /** A stand-in for the block that breaks at that write, or null when there's none of its kind. */
    private static Armed standIn(TileEntity real, Fuse fuse) {
        if (real instanceof TileEntityBarrel) {
            var tile = new BrokenBarrel();
            return new Armed(tile, () -> tile.fuse = fuse);
        }
        if (real instanceof TileEntityDrawersStandard) {
            var tile = new BrokenDrawers();
            return new Armed(tile, () -> tile.fuse = fuse);
        }
        if (real.getClass() == TileEntityIronChest.class) {
            var tile = new BrokenChest();
            return new Armed(tile, () -> tile.fuse = fuse);
        }
        return null;
    }

    private record Armed(TileEntity tile, Runnable light) {}

    private static int each(Scene scene, Playground playground, Store<?> store, boolean loud) {
        for (int write = 1;; write++) {
            Armed armed = standIn(store.tile(), new Fuse(write, loud));
            if (armed == null) return 0;
            var saved = new NBTTagCompound();
            store.tile().writeToNBT(saved);
            put(armed.tile, saved, store);
            var before = playground.census();
            armed.light.run();
            String refusal = null;
            try {
                Storage.move(request(scene.breaks()));
            } catch (Api.Refused no) {
                refusal = no.getMessage();
            }
            var after = playground.census();
            // Back to the real block, as it was.
            put(TileEntity.createAndLoadEntity(saved), saved, store);
            if (refusal == null) {
                // It took fewer writes than this, so every one of them has been tried. That last move worked.
                scene.fill();
                return write - 1;
            }
            if (!refusal.contains("everything was put back")) throw new IllegalStateException(store.name() + ", write " + write + ": " + refusal);
            if (!after.equals(before)) throw new IllegalStateException(store.name() + ", write " + write + ": not put back: " + Playground.difference(playground.total(before), playground.total(after)));
        }
    }

    private static void put(TileEntity tile, NBTTagCompound saved, Store<?> store) {
        tile.readFromNBT(saved);
        List<Integer> at = store.position();
        Playground.overworld().setTileEntity(at.get(0), at.get(1), at.get(2), tile);
    }

    /** Some to each, and a little of it on to the spare chest, so that there's always something to put back. */
    private static JsonObject request(Scene.Breaks breaks) {
        var moves = new JsonArray();
        for (Store<?> store : breaks.through()) {
            moves.add(move(breaks, breaks.source(), store, 70));
            moves.add(move(breaks, store, breaks.spare(), 5));
        }
        var body = new JsonObject();
        body.addProperty("dimension", 0);
        body.add("moves", moves);
        return body;
    }

    private static JsonObject move(Scene.Breaks breaks, Store<?> from, Store<?> to, int count) {
        var move = new JsonObject();
        move.add("from", Playground.json(from));
        move.add("to", Playground.json(to));
        move.addProperty("item", Stacks.key(breaks.item()));
        move.addProperty("count", count);
        return move;
    }
}
