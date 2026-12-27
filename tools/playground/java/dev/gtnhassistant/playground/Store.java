package dev.gtnhassistant.playground;

import dev.gtnhassistant.Stacks;
import java.util.List;
import java.util.Map;
import net.minecraft.inventory.IInventory;
import net.minecraft.item.ItemStack;
import net.minecraft.tileentity.TileEntity;

/** Storage with a sign over it. What it holds counts towards the totals that the assistant has to get right. */
public abstract class Store<T extends Store<T>> extends Thing<T> {
    private final String name;
    private boolean usable = true;

    Store(Scene scene, String name, String key) {
        super(scene, key);
        this.name = name;
    }

    /** The assistant may count what's in it, and has to refuse to change it. The sign says so. */
    public final T countOnly() {
        usable = false;
        return self();
    }

    public final String name() {
        return name;
    }

    public final boolean isUsable() {
        return usable;
    }

    /** Whether it shows what another one holds. That's counted once. */
    public boolean isTwin() {
        return false;
    }

    /** The one that its items are counted at. */
    public Store<?> main() {
        return this;
    }

    /** Whether it has slots in an order. */
    public boolean isChest() {
        return false;
    }

    /** Both blocks of a double chest. */
    public List<TileEntity> tiles() {
        return List.of(tile());
    }

    abstract void empty();

    /** Puts the scene's items in, and adds them to the totals. It's empty and unlocked before. */
    abstract void fill(Map<String, Long> stock);

    static void count(Map<String, Long> stock, ItemStack item, long count) {
        stock.merge(Stacks.key(item), count, Long::sum);
    }

    /** An Infinity Chest says it has one slot more than it does. */
    public static int size(IInventory inventory) {
        return inventory.getSizeInventory() == 244 ? 243 : inventory.getSizeInventory();
    }
}
