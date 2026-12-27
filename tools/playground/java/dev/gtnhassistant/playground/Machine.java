package dev.gtnhassistant.playground;

import com.gtnewhorizon.structurelib.alignment.constructable.IConstructable;
import dev.gtnhassistant.Stacks;
import gregtech.api.covers.CoverRegistry;
import gregtech.api.enums.ItemList;
import gregtech.api.enums.Materials;
import gregtech.api.enums.MetaTileEntityIDs;
import gregtech.api.interfaces.tileentity.IGregTechTileEntity;
import gregtech.api.metatileentity.implementations.MTEHatchInputBus;
import gregtech.api.metatileentity.implementations.MTEHatchOutputBus;
import gregtech.common.tileentities.boilers.MTEBoiler;
import gtPlusPlus.xmod.gregtech.api.metatileentity.implementations.base.MTEHatchCustomFluidBase;
import java.util.ArrayList;
import java.util.List;
import net.minecraft.init.Items;
import net.minecraft.item.ItemStack;
import net.minecraftforge.common.util.FakePlayerFactory;
import net.minecraftforge.common.util.ForgeDirection;

/** A GregTech machine, single or multiblock. */
public final class Machine extends Thing<Machine> {
    private final List<ItemStack> inputs = new ArrayList<>();
    private final List<Hatch> hatches = new ArrayList<>();
    private boolean isMultiblock, isHot;

    private record Hatch(String key, int east, int up, int south, ForgeDirection side, ItemStack... holds) {}

    Machine(Scene scene, String key) {
        super(scene, key);
    }

    /** Work for it. It gets used up, so the item is left out of the scene's totals. */
    public Machine input(ItemStack stack) {
        inputs.add(stack);
        scene.uses(Stacks.key(stack));
        return this;
    }

    /** With the blocks around it, as StructureLib builds them. It comes without {@link #hatch hatches}, and maintenance is up to the player. */
    public Machine multiblock() {
        isMultiblock = true;
        return this;
    }

    /**
     * A hatch or bus instead of one of the multiblock's casings, by how far it is from the controller, and with the side
     * that it's open on. An input bus only takes what the machine can use. A steam output bus doesn't empty itself, so
     * it gets a conveyor.
     */
    public Machine hatch(MetaTileEntityIDs hatch, int east, int up, int south, ForgeDirection side, ItemStack... holds) {
        return hatch(Goods.key(hatch), east, up, south, side, holds);
    }

    public Machine hatch(ItemList hatch, int east, int up, int south, ForgeDirection side, ItemStack... holds) {
        return hatch(Stacks.key(hatch.get(1)), east, up, south, side, holds);
    }

    private Machine hatch(String key, int east, int up, int south, ForgeDirection side, ItemStack... holds) {
        hatches.add(new Hatch(key, east, up, south, side, holds));
        for (ItemStack each : holds) scene.uses(Stacks.key(each));
        return this;
    }

    /** A boiler that has been on for a while: at full heat, with all the water and steam it can hold. */
    public Machine hot() {
        isHot = true;
        return this;
    }

    @Override
    void place() {
        super.place();
        var machine = (IGregTechTileEntity) tile();
        if (isHot) {
            var boiler = (MTEBoiler) machine.getMetaTileEntity();
            boiler.mTemperature = 500;
            boiler.mFluid = Materials.Water.getFluid(boiler.getCapacity());
            boiler.mSteam = Materials.Steam.getGas(boiler.getCapacity());
        }
        if (isMultiblock) ((IConstructable) machine.getMetaTileEntity()).construct(new ItemStack(Items.stick), false);
        for (Hatch each : hatches) add(each);
        for (ItemStack each : inputs) {
            int slot = 0;
            while (slot < machine.getSizeInventory() && (machine.getStackInSlot(slot) != null || !machine.canInsertItem(slot, each, ForgeDirection.UP.ordinal()))) slot++;
            if (slot == machine.getSizeInventory()) throw new IllegalStateException(this + " takes no " + Stacks.name(each));
            machine.setInventorySlotContents(slot, each.copy());
        }
    }

    private void add(Hatch hatch) {
        int[] at = {x + hatch.east, up + hatch.up, z + hatch.south};
        var block = new Thing<>(scene, hatch.key).at(at[0], at[1], at[2]).facing(hatch.side);
        block.place();
        var tile = (IGregTechTileEntity) block.tile();
        for (int slot = 0; slot < hatch.holds.length; slot++) tile.setInventorySlotContents(slot, hatch.holds[slot].copy());
        // Without steam at the start, a multiblock stops, and stays off.
        if (tile.getMetaTileEntity() instanceof MTEHatchCustomFluidBase steam) steam.mFluid = Materials.Steam.getGas(steam.getCapacity());
        if (tile.getMetaTileEntity() instanceof MTEHatchInputBus bus) bus.disableFilter = false;
        if (tile.getMetaTileEntity() instanceof MTEHatchOutputBus bus && !bus.pushOutputInventory()) {
            ItemStack conveyor = ItemList.Conveyor_Module_LV.get(1);
            CoverRegistry.getCoverPlacer(conveyor).placeCover(FakePlayerFactory.getMinecraft(scene.world()), conveyor, tile, hatch.side);
        }
    }
}
