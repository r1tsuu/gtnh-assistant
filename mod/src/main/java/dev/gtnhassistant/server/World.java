package dev.gtnhassistant.server;

import com.google.gson.JsonObject;
import dev.gtnhassistant.Api;
import dev.gtnhassistant.Stacks;
import gregtech.api.interfaces.metatileentity.IMetaTileEntity;
import gregtech.api.interfaces.tileentity.IGregTechTileEntity;
import gregtech.common.tileentities.storage.MTEDigitalChestBase;
import java.util.ArrayList;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import net.minecraft.entity.player.EntityPlayerMP;
import net.minecraft.inventory.IInventory;
import net.minecraft.item.ItemStack;
import net.minecraft.server.MinecraftServer;
import net.minecraft.tileentity.TileEntity;
import net.minecraft.world.WorldServer;
import net.minecraftforge.common.DimensionManager;
import net.minecraftforge.common.util.ForgeDirection;
import net.minecraftforge.fluids.FluidTankInfo;
import net.minecraftforge.fluids.IFluidHandler;

/** Players and loaded blocks as they are now. Everything here runs on the server thread. */
final class World {
    private static final int MOST_SLOTS = 4096;

    private World() {}

    private record Held(int slot, String item, String name, int count) {}

    private static List<Held> contents(IInventory inventory) {
        var out = new ArrayList<Held>();
        int slots = Math.min(inventory.getSizeInventory(), MOST_SLOTS);
        for (int slot = 0; slot < slots; slot++) {
            ItemStack stack;
            try {
                stack = inventory.getStackInSlot(slot);
            } catch (IndexOutOfBoundsException end) {
                // An Infinity Chest says it has one more slot than it does.
                break;
            }
            if (Stacks.isReal(stack) && stack.stackSize > 0)
                out.add(new Held(slot, Stacks.key(stack), Stacks.name(stack), stack.stackSize));
        }
        return out;
    }

    /**
     * What a block holds. The slots of drawers, barrels and super chests show only part of it, and some show items that
     * aren't there. {@code shared} names what's kept once for several blocks, so that it's counted once.
     */
    private static void contents(TileEntity tile, Map<String, Object> out) {
        Storage.Kind kind = Storage.kind(tile);
        if (kind == Storage.Kind.JABBA || kind == Storage.Kind.DRAWERS) {
            boolean endless = Storage.isEndless(tile, kind);
            if (endless) out.put("endless", true);
            var held = new ArrayList<Held>();
            for (Slot slot : Storage.bulk(tile, kind)) {
                ItemStack stack = slot.now;
                if (!endless && stack != null)
                    held.add(new Held(held.size(), Stacks.key(stack), Stacks.name(stack), stack.stackSize));
            }
            out.put("items", held);
            Integer link = kind == Storage.Kind.JABBA ? Jabba.link(tile) : null;
            if (link != null) out.put("shared", "jabba:" + link);
            return;
        }
        String type = tile.getClass().getName();
        // These only show what's in the drawers around them.
        if (type.startsWith("com.jaquadro.minecraft.storagedrawers.")) return;
        if (tile instanceof IInventory inventory) {
            var held = contents(inventory);
            if (tile instanceof IGregTechTileEntity gregtech
                    && gregtech.getMetaTileEntity() instanceof MTEDigitalChestBase chest) {
                ItemStack stored = chest.getItemStack();
                // On top of its slots, which are for what goes in and out.
                if (Stacks.isReal(stored) && chest.getItemCount() > 0)
                    held.add(new Held(held.size(), Stacks.key(stored), Stacks.name(stored), chest.getItemCount()));
            }
            out.put("items", held);
            if (type.equals("codechicken.enderstorage.storage.item.TileEnderChest"))
                out.put("shared", Ender.link(tile));
        }
    }

    /** Without a name, the only player online. */
    static EntityPlayerMP online(String name) throws Api.Refused {
        var online = MinecraftServer.getServer().getConfigurationManager().playerEntityList;
        EntityPlayerMP player = null;
        for (Object each : online) {
            var candidate = (EntityPlayerMP) each;
            if (name == null
                    ? online.size() == 1
                    : candidate.getCommandSenderName().equalsIgnoreCase(name)) player = candidate;
        }
        if (player == null)
            throw new Api.Refused(
                    404, name == null ? online.size() + " players are online, so say which" : name + " isn't online");
        return player;
    }

    /** {@code {"name": optional}} */
    static Object player(JsonObject request) throws Api.Refused {
        EntityPlayerMP player = online(ServerHalf.text(request, "name"));
        var out = new LinkedHashMap<String, Object>();
        out.put("name", player.getCommandSenderName());
        out.put("uuid", player.getUniqueID().toString());
        out.put("dimension", player.dimension);
        out.put("position", List.of(Math.floor(player.posX), Math.floor(player.posY), Math.floor(player.posZ)));
        out.put("inventory", contents(player.inventory));
        return out;
    }

    /** {@code {"name"}}: who that is. */
    static JsonObject identity(JsonObject request) throws Api.Refused {
        EntityPlayerMP player = online(ServerHalf.text(request, "name"));
        var out = new JsonObject();
        out.addProperty("name", player.getCommandSenderName());
        out.addProperty("uuid", player.getUniqueID().toString());
        return out;
    }

    /**
     * {@code {"dimension", "x", "z", "radius"}}: every loaded inventory and machine in the square, and the chunks in it
     * that are loaded, so the caller knows what this doesn't cover.
     */
    static Object containers(JsonObject request) throws Api.Refused {
        int dimension = request.get("dimension").getAsInt();
        int x = request.get("x").getAsInt(),
                z = request.get("z").getAsInt(),
                radius = request.get("radius").getAsInt();
        if (radius < 0 || radius > 256) throw new Api.Refused(400, "The radius goes up to 256");
        WorldServer world = DimensionManager.getWorld(dimension);
        var chunks = new ArrayList<List<Integer>>();
        var out = new ArrayList<Object>();
        if (world != null) {
            for (int cx = (x - radius) >> 4; cx <= (x + radius) >> 4; cx++) {
                for (int cz = (z - radius) >> 4; cz <= (z + radius) >> 4; cz++) {
                    // chunkExists never loads one.
                    if (!world.getChunkProvider().chunkExists(cx, cz)) continue;
                    chunks.add(List.of(cx, cz));
                    for (Object each : new ArrayList<>(world.getChunkFromChunkCoords(cx, cz)
                            .chunkTileEntityMap
                            .values())) {
                        var tile = (TileEntity) each;
                        if (tile.isInvalid()
                                || Math.abs(tile.xCoord - x) > radius
                                || Math.abs(tile.zCoord - z) > radius) continue;
                        Object row = tile(tile);
                        if (row != null) out.add(row);
                    }
                }
            }
        }
        return Map.of("chunks", chunks, "containers", out);
    }

    private static Object tile(TileEntity tile) {
        var out = new LinkedHashMap<String, Object>();
        out.put("position", List.of(tile.xCoord, tile.yCoord, tile.zCoord));
        try {
            var block = new ItemStack(tile.getBlockType(), 1, tile.getBlockMetadata());
            if (tile instanceof IGregTechTileEntity gregtech && gregtech.getMetaTileEntity() != null) {
                IMetaTileEntity machine = gregtech.getMetaTileEntity();
                block = machine.getStackForm(1);
                if (gregtech.getMaxProgress() > 0 || gregtech.isActive()) {
                    out.put("running", Map.of("ticks", gregtech.getProgress(), "of", gregtech.getMaxProgress()));
                }
            }
            if (Stacks.isReal(block)) {
                out.put("block", Stacks.key(block));
                out.put("name", Stacks.name(block));
            }
            contents(tile, out);
            if (tile instanceof IFluidHandler handler) {
                var fluids = new ArrayList<Object>();
                FluidTankInfo[] tanks = handler.getTankInfo(ForgeDirection.UNKNOWN);
                if (tanks != null)
                    for (FluidTankInfo tank : tanks) {
                        if (tank != null
                                && tank.fluid != null
                                && tank.fluid.getFluid() != null
                                && tank.fluid.amount > 0) {
                            fluids.add(Map.of(
                                    "item", "fluid:" + tank.fluid.getFluid().getName(), "count", tank.fluid.amount));
                        }
                    }
                if (!fluids.isEmpty()) out.put("fluids", fluids);
            }
        } catch (Throwable broken) {
            out.put("unreadable", broken.toString());
        }
        return out.containsKey("items")
                        || out.containsKey("fluids")
                        || out.containsKey("running")
                        || out.containsKey("unreadable")
                ? out
                : null;
    }
}
