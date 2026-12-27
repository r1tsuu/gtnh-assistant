package dev.gtnhassistant.playground;

import gregtech.api.interfaces.tileentity.IGregTechTileEntity;
import gregtech.common.tileentities.storage.MTEDigitalChestBase;
import java.util.Map;
import net.minecraft.item.ItemStack;

/** GregTech's super and quantum chests. The assistant only counts them. */
public final class DigitalChest extends Store<DigitalChest> {
    private ItemStack item;
    private int count;

    DigitalChest(Scene scene, String name, String key) {
        super(scene, name, key);
        countOnly();
    }

    public DigitalChest holds(ItemStack item, int count) {
        this.item = item;
        this.count = count;
        return this;
    }

    private MTEDigitalChestBase chest() {
        return (MTEDigitalChestBase) ((IGregTechTileEntity) tile()).getMetaTileEntity();
    }

    @Override
    void empty() {
        chest().setItemStack(null);
        chest().setItemCount(0);
    }

    @Override
    void fill(Map<String, Long> stock) {
        if (item == null) return;
        chest().setItemStack(item.copy());
        chest().setItemCount(count);
        count(stock, item, count);
    }
}
