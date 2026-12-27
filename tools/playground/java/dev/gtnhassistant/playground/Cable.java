package dev.gtnhassistant.playground;

import gregtech.api.interfaces.tileentity.IGregTechTileEntity;
import gregtech.api.metatileentity.MetaPipeEntity;
import java.util.ArrayList;
import java.util.List;
import net.minecraft.tileentity.TileEntity;
import net.minecraftforge.common.util.ForgeDirection;

/** A line of GregTech cable or pipe, joined to everything next to it that it can use. Too thin a cable burns, as it should. */
public final class Cable extends Thing<Cable> {
    /** Null for a single block. */
    private int[] end;

    Cable(Scene scene, String key) {
        super(scene, key);
    }

    public Cable from(int x, int z) {
        return at(x, z);
    }

    public Cable to(int x, int z) {
        end = new int[] {x, z};
        return this;
    }

    private List<int[]> places() {
        var out = new ArrayList<int[]>();
        int toX = end == null ? x : end[0], toZ = end == null ? z : end[1];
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
                TileEntity other = scene.world().getTileEntity(at[0] + side.offsetX, y + side.offsetY, at[1] + side.offsetZ);
                // Only its own kind: water and steam run side by side, and an item pipe would even join a cable.
                boolean isOther = other instanceof IGregTechTileEntity gregtech && gregtech.getMetaTileEntity() instanceof MetaPipeEntity && gregtech.getMetaTileID() != ((IGregTechTileEntity) tile).getMetaTileID();
                if (other != null && !isOther) cable.connect(side);
            }
        }
    }
}
