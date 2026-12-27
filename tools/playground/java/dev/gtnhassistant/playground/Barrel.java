package dev.gtnhassistant.playground;

import java.util.Map;
import mcp.mobius.betterbarrels.bspace.BSpaceStorageHandler;
import mcp.mobius.betterbarrels.common.blocks.TileEntityBarrel;
import mcp.mobius.betterbarrels.common.items.upgrades.UpgradeCore;
import net.minecraft.item.ItemStack;
import net.minecraft.nbt.NBTTagCompound;

/** A JABBA barrel. */
public final class Barrel extends Store<Barrel> {
    private ItemStack item;
    private int count, storageUpgrades;
    private boolean isLocked, isVoid, isCreative, isLinked;
    private Barrel other;

    Barrel(Scene scene, String name) {
        super(scene, name, "JABBA:barrel");
    }

    public Barrel holds(ItemStack item, int count) {
        this.item = item;
        this.count = count;
        return this;
    }

    /** @param cores how many storage cores of the third size */
    public Barrel bigger(int cores) {
        storageUpgrades = cores;
        return this;
    }

    /** Keeps its item when it's emptied. */
    public Barrel locked() {
        isLocked = true;
        return this;
    }

    /** Whatever goes in when it's full is destroyed. */
    public Barrel voids() {
        isVoid = true;
        return this;
    }

    /** Its items never end, so they count as nothing. */
    public Barrel creative() {
        isCreative = true;
        return countOnly();
    }

    /** Shows the same items as the other one, which has them. */
    public Barrel linkedTo(Barrel other) {
        this.other = other;
        isLinked = other.isLinked = true;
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

    private TileEntityBarrel barrel() {
        return (TileEntityBarrel) tile();
    }

    @Override
    void finish() {
        var barrel = barrel();
        // Gives the barrel its number, as its first save would.
        barrel.writeToNBT(new NBTTagCompound());
        barrel.coreUpgrades.levelStructural = 3;
        if (storageUpgrades > 0) {
            for (int i = 0; i < storageUpgrades; i++) barrel.coreUpgrades.upgradeList.add(UpgradeCore.STORAGE3);
            barrel.coreUpgrades.nStorageUpg = 3 * storageUpgrades;
            for (int i = 0; i < 3 * storageUpgrades; i++) barrel.getStorage().addStorageUpgrade();
        }
        if (isVoid) {
            barrel.coreUpgrades.upgradeList.add(UpgradeCore.VOID);
            barrel.setVoid(true);
        }
        if (isCreative) {
            barrel.coreUpgrades.upgradeList.add(UpgradeCore.CREATIVE);
            barrel.setCreative(true);
        }
        if (!isLinked) return;
        var own = barrel.getStorage();
        barrel.coreUpgrades.upgradeList.add(UpgradeCore.ENDER);
        barrel.coreUpgrades.hasEnder = true;
        BSpaceStorageHandler.instance().registerEnderBarrel(barrel.id, own);
        // The other one comes first in the scene, so it's ready.
        if (other != null) BSpaceStorageHandler.instance().linkStorages(other.barrel().id, barrel.id);
    }

    @Override
    void empty() {
        if (other != null) return;
        barrel().getStorage().setGhosting(false);
        barrel().setStoredItemCount(0);
    }

    @Override
    void fill(Map<String, Long> stock) {
        if (item == null) return;
        barrel().setStoredItemType(item, count);
        if (isLocked) barrel().getStorage().setGhosting(true);
        if (!isCreative) count(stock, item, count);
    }
}
