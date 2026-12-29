package dev.gtnhassistant;

import java.io.ByteArrayInputStream;
import java.io.ByteArrayOutputStream;
import java.io.DataOutputStream;
import java.io.IOException;
import java.util.Base64;
import net.minecraft.item.ItemStack;
import net.minecraft.nbt.CompressedStreamTools;
import net.minecraft.nbt.NBTTagCompound;

/** Whole items as text, NBT and all, for the server to ask the client how each looks. Without the count. */
public final class Looks {
    private Looks() {}

    public static String write(ItemStack stack) {
        ItemStack one = stack.copy();
        one.stackSize = 1;
        var bytes = new ByteArrayOutputStream();
        try {
            CompressedStreamTools.write(one.writeToNBT(new NBTTagCompound()), new DataOutputStream(bytes));
        } catch (IOException impossible) {
            throw new IllegalStateException(impossible);
        }
        return Base64.getEncoder().encodeToString(bytes.toByteArray());
    }

    public static ItemStack read(String text) throws IOException {
        return ItemStack.loadItemStackFromNBT(CompressedStreamTools.read(new java.io.DataInputStream(
                new ByteArrayInputStream(Base64.getDecoder().decode(text)))));
    }
}
