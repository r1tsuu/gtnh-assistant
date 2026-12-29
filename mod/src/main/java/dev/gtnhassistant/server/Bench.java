package dev.gtnhassistant.server;

import gregtech.api.GregTechAPI;
import gregtech.common.GTMockWorld;
import java.util.LinkedHashSet;
import java.util.List;
import java.util.Set;
import net.minecraft.block.Block;
import net.minecraft.entity.Entity;
import net.minecraft.init.Blocks;
import net.minecraft.nbt.NBTTagCompound;
import net.minecraft.tileentity.TileEntity;
import net.minecraft.world.Explosion;
import net.minecraft.world.WorldServer;
import net.minecraft.world.chunk.Chunk;
import net.minecraft.world.chunk.EmptyChunk;

/**
 * A world that's only in memory, to try a machine in. Nothing in it ticks, no player is in it, and nothing is saved.
 *
 * <p>Over a real world, it copies each block the first time something looks at it. Changes stay in the copy.
 *
 * <p>It also remembers where a structure check looked, which says where hatches can go. See {@link Trial}.
 */
final class Bench extends GTMockWorld {
    static {
        // GregTech tells players nothing about the machines in here.
        GregTechAPI.addDummyWorld(Bench.class);
    }

    record Spot(int x, int y, int z) {}

    private final WorldServer real;
    /** Where something asked for a machine and there was none, in that order. */
    private final Set<Spot> wanting = new LinkedHashSet<>();
    /** The blocks StructureLib went to, once something asks for them. */
    private Set<Spot> seen;

    private int visits;
    private Spot last;

    /** @param real the world to copy from, or null for an empty one */
    Bench(WorldServer real) {
        this.real = real;
        // Not a dimension that a player can be in.
        provider.dimensionId = real == null ? Integer.MIN_VALUE + 7 : real.provider.dimensionId;
    }

    // What a check looks at

    void forget() {
        wanting.clear();
        visits = 0;
        last = null;
    }

    /** How many blocks StructureLib went to. It stops at the first wrong one. */
    int visits() {
        return visits;
    }

    /** The last block StructureLib went to. */
    Spot last() {
        return last;
    }

    /** From here on it remembers every block that a check goes to. */
    void watch() {
        seen = new LinkedHashSet<>();
    }

    Set<Spot> seen() {
        return seen;
    }

    /** Everywhere something was put. */
    Set<Spot> spots() {
        var out = new LinkedHashSet<Spot>();
        for (var each : blocks.fastEntryIterable())
            out.add(new Spot(each.getBlockX(), each.getBlockY(), each.getBlockZ()));
        return out;
    }

    List<Spot> wanting() {
        return List.copyOf(wanting);
    }

    @Override
    public boolean blockExists(int x, int y, int z) {
        visits++;
        last = new Spot(x, y, z);
        if (seen != null) seen.add(last);
        return chunkExists(x >> 4, z >> 4);
    }

    // Blocks

    BlockData take(Spot at) {
        return at(at.x, at.y, at.z);
    }

    /** Puts back what {@link #take} gave. */
    void put(Spot at, BlockData data) {
        blocks.put(at.x, at.y, at.z, data == null ? new BlockData() : data);
    }

    private BlockData at(int x, int y, int z) {
        BlockData data = blocks.get(x, y, z);
        if (data != null || real == null || !chunkExists(x >> 4, z >> 4)) return data;
        data = new BlockData();
        data.block = real.getBlock(x, y, z);
        data.meta = real.getBlockMetadata(x, y, z);
        blocks.put(x, y, z, data);
        TileEntity tile = real.getTileEntity(x, y, z);
        if (tile != null) {
            var saved = new NBTTagCompound();
            tile.writeToNBT(saved);
            data.tile = own(TileEntity.createAndLoadEntity(saved), x, y, z);
        }
        return data;
    }

    private TileEntity own(TileEntity tile, int x, int y, int z) {
        if (tile == null) return null;
        tile.setWorldObj(this);
        tile.xCoord = x;
        tile.yCoord = y;
        tile.zCoord = z;
        tile.validate();
        return tile;
    }

    @Override
    public Block getBlock(int x, int y, int z) {
        BlockData data = at(x, y, z);
        return data == null ? Blocks.air : data.block;
    }

    @Override
    public int getBlockMetadata(int x, int y, int z) {
        BlockData data = at(x, y, z);
        return data == null ? 0 : data.meta;
    }

    @Override
    public TileEntity getTileEntity(int x, int y, int z) {
        BlockData data = at(x, y, z);
        if (data != null && data.tile != null) return data.tile;
        wanting.add(new Spot(x, y, z));
        return null;
    }

    /** What was there is dropped, and not told: a copied machine could sign itself off from something real. */
    @Override
    public boolean setBlock(int x, int y, int z, Block block, int meta, int flags) {
        var data = new BlockData();
        data.block = block;
        data.meta = meta;
        blocks.put(x, y, z, data);
        if (block.hasTileEntity(meta)) data.tile = own(block.createTileEntity(this, meta), x, y, z);
        return true;
    }

    @Override
    public boolean setBlockMetadataWithNotify(int x, int y, int z, int meta, int flags) {
        BlockData data = at(x, y, z);
        if (data == null) return false;
        data.meta = meta;
        return true;
    }

    @Override
    public void setTileEntity(int x, int y, int z, TileEntity tile) {
        BlockData data = at(x, y, z);
        if (data == null) blocks.put(x, y, z, data = new BlockData());
        data.tile = own(tile, x, y, z);
    }

    // The rest of a world

    @Override
    protected boolean chunkExists(int x, int z) {
        return real == null || real.getChunkProvider().chunkExists(x, z);
    }

    @Override
    public Chunk getChunkFromChunkCoords(int x, int z) {
        return new EmptyChunk(this, x, z);
    }

    /** One takes itself away first, which is enough to tell. */
    @Override
    public Explosion newExplosion(
            Entity by, double x, double y, double z, float strength, boolean burns, boolean breaks) {
        return new Explosion(this, by, x, y, z, strength);
    }

    @Override
    public boolean spawnEntityInWorld(Entity entity) {
        return false;
    }
}
