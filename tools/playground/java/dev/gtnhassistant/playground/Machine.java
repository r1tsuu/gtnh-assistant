package dev.gtnhassistant.playground;

import com.gtnewhorizon.structurelib.alignment.constructable.IConstructable;
import dev.gtnhassistant.Stacks;
import gregtech.api.interfaces.tileentity.IGregTechTileEntity;
import java.util.ArrayList;
import java.util.List;
import net.minecraft.init.Items;
import net.minecraft.item.ItemStack;
import net.minecraftforge.common.util.ForgeDirection;

/** A GregTech machine, single or multiblock. */
public final class Machine extends Thing<Machine> {
    private final List<ItemStack> inputs = new ArrayList<>();
    private boolean isMultiblock;

    Machine(Scene scene, String key) {
        super(scene, key);
    }

    /** Work for it. It gets used up, so the item is left out of the scene's totals. */
    public Machine input(ItemStack stack) {
        inputs.add(stack);
        scene.uses(Stacks.key(stack));
        return this;
    }

    /** With the blocks around it, as StructureLib builds them. Hatches and maintenance are still up to the player. */
    public Machine multiblock() {
        isMultiblock = true;
        return this;
    }

    @Override
    void place() {
        super.place();
        var machine = (IGregTechTileEntity) tile();
        if (isMultiblock) ((IConstructable) machine.getMetaTileEntity()).construct(new ItemStack(Items.stick), false);
        for (ItemStack each : inputs) {
            int slot = 0;
            while (slot < machine.getSizeInventory() && (machine.getStackInSlot(slot) != null || !machine.canInsertItem(slot, each, ForgeDirection.UP.ordinal()))) slot++;
            if (slot == machine.getSizeInventory()) throw new IllegalStateException(this + " takes no " + Stacks.name(each));
            machine.setInventorySlotContents(slot, each.copy());
        }
    }
}
