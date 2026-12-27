package dev.gtnhassistant.playground;

import gregtech.api.interfaces.tileentity.IGregTechTileEntity;
import gregtech.api.metatileentity.MetaPipeEntity;
import java.util.ArrayList;
import java.util.List;
import net.minecraft.tileentity.TileEntity;
import net.minecraftforge.common.util.ForgeDirection;

/** A line of GregTech cable or pipe, joined to every machine and cable next to it. Too thin a cable burns, as it should. */
public final class Cable extends Thing<Cable> {
    private int toX, toZ;

    Cable(Scene scene, String key) {
        super(scene, key);
    }

    public Cable from(int x, int z) {
        toX = x;
        toZ = z;
        return at(x, z);
    }

    public Cable to(int x, int z) {
        toX = x;
        toZ = z;
        return this;
    }

    private List<int[]> places() {
        var out = new ArrayList<int[]>();
        for (int x = Math.min(this.x, toX); x <= Math.max(this.x, toX); x++) for (int z = Math.min(this.z, toZ); z <= Math.max(this.z, toZ); z++) out.add(new int[] {x, z});
        return out;
    }

    @Override
    void place() {
        for (int[] at : places()) put(at[0], at[1]);
    }

    @Override
    void finish() {
        int y = scene.floor() + up;
        for (int[] at : places()) {
            TileEntity tile = scene.world().getTileEntity(at[0], y, at[1]);
            var cable = (MetaPipeEntity) ((IGregTechTileEntity) tile).getMetaTileEntity();
            for (ForgeDirection side : ForgeDirection.VALID_DIRECTIONS) {
                if (scene.world().getTileEntity(at[0] + side.offsetX, y + side.offsetY, at[1] + side.offsetZ) instanceof IGregTechTileEntity) cable.connect(side);
            }
        }
    }
}
