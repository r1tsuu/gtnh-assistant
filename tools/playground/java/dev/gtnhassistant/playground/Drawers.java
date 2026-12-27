package dev.gtnhassistant.playground;

import com.jaquadro.minecraft.storagedrawers.api.storage.attribute.LockAttribute;
import com.jaquadro.minecraft.storagedrawers.block.tile.TileEntityDrawers;
import java.util.ArrayList;
import java.util.List;
import java.util.Map;
import java.util.TreeMap;
import java.util.UUID;
import net.minecraft.item.ItemStack;

/** Storage Drawers, with one, two or four in a block. */
public final class Drawers extends Store<Drawers> {
    private static final int FULL = -1;

    private record Held(ItemStack item, int count) {}

    private final TreeMap<Integer, Held> items = new TreeMap<>();
    private final List<String> upgrades = new ArrayList<>();
    private boolean isLocked, isCreative;
    private UUID owner;

    Drawers(Scene scene, String name, int drawers) {
        super(scene, name, "StorageDrawers:fullDrawers" + drawers);
    }

    public Drawers holds(int drawer, ItemStack item, int count) {
        items.put(drawer, new Held(item, count));
        return this;
    }

    public Drawers isFullOf(int drawer, ItemStack item) {
        return holds(drawer, item, FULL);
    }

    /** By its key. */
    public Drawers upgrade(String key) {
        upgrades.add(key);
        return this;
    }

    /** Whatever goes in when it's full is destroyed. */
    public Drawers voids() {
        return upgrade("StorageDrawers:upgradeVoid");
    }

    /** Its items never end, so they count as nothing. */
    public Drawers creative() {
        isCreative = true;
        return upgrade("StorageDrawers:upgradeCreative@1").countOnly();
    }

    /** Keeps its item when it's emptied. When it's empty now, nothing goes in. */
    public Drawers locked() {
        isLocked = true;
        return this;
    }

    public Drawers ownedBy(UUID owner) {
        this.owner = owner;
        return countOnly();
    }

    private TileEntityDrawers drawers() {
        return (TileEntityDrawers) tile();
    }

    @Override
    void finish() {
        for (String upgrade : upgrades) drawers().addUpgrade(Goods.item(upgrade, 1));
        if (owner != null) drawers().setOwner(owner);
    }

    @Override
    void empty() {
        for (LockAttribute lock : LockAttribute.values()) drawers().setLocked(lock, false);
        for (int i = 0; i < drawers().getDrawerCount(); i++) drawers().getDrawer(i).setStoredItem(null, 0);
    }

    @Override
    void fill(Map<String, Long> stock) {
        items.forEach((index, held) -> {
            var drawer = drawers().getDrawer(index);
            int count = held.count;
            if (count == FULL) {
                drawer.setStoredItem(held.item, 0);
                count = drawer.getMaxCapacity(held.item);
            }
            drawer.setStoredItem(held.item, count);
            if (!isCreative) count(stock, held.item, count);
        });
        if (isLocked) for (LockAttribute lock : LockAttribute.values()) drawers().setLocked(lock, true);
    }
}
