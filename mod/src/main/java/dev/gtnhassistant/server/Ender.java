package dev.gtnhassistant.server;

import codechicken.enderstorage.common.TileFrequencyOwner;
import net.minecraft.tileentity.TileEntity;

/** Only loaded when the pack has EnderStorage. */
final class Ender {
    private Ender() {}

    /** The same for every ender chest that opens on the same items. It's EnderStorage's own name for them. */
    static String link(TileEntity tile) {
        var chest = (TileFrequencyOwner) tile;
        return "ender:" + chest.freq + "|" + chest.owner + "|item";
    }
}
