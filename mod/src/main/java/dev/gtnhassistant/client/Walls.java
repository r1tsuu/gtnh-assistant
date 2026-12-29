package dev.gtnhassistant.client;

import com.hfstudio.guidenh.guide.scene.level.GuidebookLevel;
import com.hfstudio.guidenh.integration.structurelib.StructureLibImportResult.PlacedBlock;
import dev.gtnhassistant.GtnhAssistant;
import dev.gtnhassistant.client.Pictures.Built;
import dev.gtnhassistant.client.Pictures.Place;
import dev.gtnhassistant.client.Pictures.Spot;
import gregtech.api.GregTechAPI;
import gregtech.api.interfaces.tileentity.IGregTechTileEntity;
import gregtech.api.metatileentity.implementations.MTEHatch;
import gregtech.api.metatileentity.implementations.MTEMultiBlockBase;
import gregtech.api.structure.error.StructureError;
import gregtech.common.blocks.BlockCasingsAbstract;
import java.util.ArrayList;
import java.util.Comparator;
import java.util.HashMap;
import java.util.HashSet;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Locale;
import java.util.Map;
import java.util.Set;
import net.minecraft.nbt.NBTTagCompound;
import net.minecraftforge.common.util.ForgeDirection;
import org.apache.logging.log4j.Level;

/** Machines that share walls: which ones can, their hatches kept out of those, and whether each still forms. */
final class Walls {
    /** Trying every place takes longer the larger they are, and the game waits for it. */
    private static final int MOST_BLOCKS = 3000;

    private Walls() {}

    /**
     * Moves the example hatches out of walls that two machines share, since both would use them. Each goes to another
     * casing of its own machine, in the same layer if it can, where it can be reached.
     */
    static void free(List<Place> places) {
        for (Place place : places) {
            var others = new HashSet<Spot>();
            for (Place other : places)
                if (other != place) others.addAll(other.own().keySet());
            for (Spot from : List.copyOf(place.own().keySet())) {
                Built hatch = place.own().get(from);
                if (!others.contains(from) || !isHatch(hatch)) continue;
                Built casing = casing(hatch, place.own().values());
                if (casing == null) continue;
                var facing =
                        ForgeDirection.getOrientation(hatch.block().getTileTag().getShort("mFacing"));
                place.own().entrySet().stream()
                        .filter(each -> each.getValue().key().equals(casing.key()) && !others.contains(each.getKey()))
                        .map(Map.Entry::getKey)
                        .sorted(Comparator.comparingInt((Spot spot) -> Math.abs(spot.y() - from.y()) * 1000
                                + (isOpen(spot.next(facing), place, others) ? 0 : 500)
                                + Math.abs(spot.x() - from.x())
                                + Math.abs(spot.z() - from.z())))
                        .filter(spot -> side(spot, facing, place, others) != null)
                        .findFirst()
                        .ifPresent(to -> {
                            place.own().put(to, facing(hatch, side(to, facing, place, others)));
                            place.own().put(from, casing);
                        });
            }
        }
    }

    /** Where a hatch there can face to be reached: as it did, or else to another side. */
    private static ForgeDirection side(Spot spot, ForgeDirection facing, Place place, Set<Spot> others) {
        if (isOpen(spot.next(facing), place, others)) return facing;
        if (facing.offsetY != 0) return null;
        for (var side : ForgeDirection.VALID_DIRECTIONS)
            if (side.offsetY == 0 && isOpen(spot.next(side), place, others)) return side;
        return null;
    }

    private static boolean isOpen(Spot spot, Place place, Set<Spot> others) {
        return !place.own().containsKey(spot) && !others.contains(spot);
    }

    private static Built facing(Built hatch, ForgeDirection side) {
        var block = hatch.block();
        var tag = (NBTTagCompound) block.getTileTag().copy();
        tag.setShort("mFacing", (short) side.ordinal());
        return new Built(
                new PlacedBlock(
                        block.getX(),
                        block.getY(),
                        block.getZ(),
                        block.getBlock(),
                        block.getMeta(),
                        tag,
                        block.getBlockId()),
                hatch.key());
    }

    private static boolean isHatch(Built built) {
        var tag = built.block().getTileTag();
        return tag != null
                && tag.hasKey("mID")
                && GregTechAPI.METATILEENTITIES[tag.getInteger("mID")] instanceof MTEHatch;
    }

    /** The casing a hatch stands in for. It looks like that one, since its machine has given it the texture. */
    private static Built casing(Built hatch, Iterable<Built> own) {
        var tag = hatch.block().getTileTag();
        int texture = tag.getInteger("texturePage") << 7 | tag.getInteger("textureIndex");
        for (Built built : own)
            if (built.block().getBlock() instanceof BlockCasingsAbstract casings
                    && casings.getTextureIndex(built.block().getMeta()) == texture) return built;
        return null;
    }

    /** How many blocks of one machine another can use too, and where its controller is from the first one's. */
    private record Way(int shared, Spot at) {}

    /**
     * For each two kinds of machine here, as they're turned: the best place for the second against each side of the
     * first. Only walls count, not machines that reach into each other.
     */
    static List<Map<String, Object>> options(List<Place> places) {
        var kinds = new LinkedHashMap<List<Object>, Place>();
        for (Place place : places) kinds.putIfAbsent(List.of(place.item(), place.facing()), place);
        var all = new ArrayList<>(kinds.values());
        var out = new ArrayList<Map<String, Object>>();
        for (int i = 0; i < all.size(); i++)
            for (int j = i; j < all.size(); j++) {
                Place one = all.get(i), two = all.get(j);
                if (one.own().size() > MOST_BLOCKS || two.own().size() > MOST_BLOCKS) continue;
                var ways = new ArrayList<Map<String, Object>>();
                var a = new Shape(one);
                var b = new Shape(two);
                for (var side : ForgeDirection.VALID_DIRECTIONS) {
                    Way way = best(a, b, side);
                    if (way != null) ways.add(Map.of("shared", way.shared, "at", way.at.list()));
                }
                out.add(Map.of(
                        "one",
                        one.item(),
                        "oneFacing",
                        one.facing().name().toLowerCase(Locale.ROOT),
                        "two",
                        two.item(),
                        "twoFacing",
                        two.facing().name().toLowerCase(Locale.ROOT),
                        "ways",
                        ways));
            }
        return out;
    }

    /** A machine from its lowest corner, with casings where its hatches are. */
    private static final class Shape {
        final Map<Spot, String> blocks = new HashMap<>();
        final Spot size;
        final Spot controller;
        final Spot front;

        Shape(Place place) {
            var from = place.from();
            var to = place.to();
            size = new Spot(to.x() - from.x() + 1, to.y() - from.y() + 1, to.z() - from.z() + 1);
            place.own().forEach((spot, built) -> {
                Built casing = isHatch(built) ? casing(built, place.own().values()) : null;
                blocks.put(minus(spot, from), (casing == null ? built : casing).key());
            });
            controller = minus(place.controller(), from);
            front = controller.next(place.facing());
        }

        boolean holds(Spot spot) {
            return spot.x() >= 0
                    && spot.y() >= 0
                    && spot.z() >= 0
                    && spot.x() < size.x()
                    && spot.y() < size.y()
                    && spot.z() < size.z();
        }
    }

    private static Spot minus(Spot a, Spot b) {
        return new Spot(a.x() - b.x(), a.y() - b.y(), a.z() - b.z());
    }

    private static Way best(Shape one, Shape two, ForgeDirection side) {
        Way best = null;
        int nearest = 0;
        // The two overlap by one block to that side, and slide along each other in the other directions.
        int[] x = slide(side.offsetX, one.size.x(), two.size.x()),
                y = slide(side.offsetY, one.size.y(), two.size.y()),
                z = slide(side.offsetZ, one.size.z(), two.size.z());
        for (int dx = x[0]; dx <= x[1]; dx++)
            for (int dy = y[0]; dy <= y[1]; dy++)
                for (int dz = z[0]; dz <= z[1]; dz++) {
                    var by = new Spot(dx, dy, dz);
                    int shared = shared(one, two, by);
                    if (shared == 0) continue;
                    var at = minus(
                            new Spot(two.controller.x() + dx, two.controller.y() + dy, two.controller.z() + dz),
                            one.controller);
                    // Of two that are as good, the one that's more in line.
                    int off = Math.abs(at.y()) * 3 + Math.abs(at.x()) + Math.abs(at.z());
                    if (best == null || shared > best.shared || (shared == best.shared && off < nearest)) {
                        best = new Way(shared, at);
                        nearest = off;
                    }
                }
        return best;
    }

    private static int[] slide(int offset, int one, int two) {
        if (offset > 0) return new int[] {one - 1, one - 1};
        if (offset < 0) return new int[] {1 - two, 1 - two};
        return new int[] {1 - two, one - 1};
    }

    /** How many blocks are the same where the two overlap, or 0 when one needs something else or something empty there. */
    private static int shared(Shape one, Shape two, Spot by) {
        if (two.holds(minus(one.front, by))
                || one.holds(new Spot(two.front.x() + by.x(), two.front.y() + by.y(), two.front.z() + by.z())))
            return 0;
        int shared = 0;
        for (int x = Math.max(0, by.x()); x < Math.min(one.size.x(), by.x() + two.size.x()); x++)
            for (int y = Math.max(0, by.y()); y < Math.min(one.size.y(), by.y() + two.size.y()); y++)
                for (int z = Math.max(0, by.z()); z < Math.min(one.size.z(), by.z() + two.size.z()); z++) {
                    var spot = new Spot(x, y, z);
                    String here = one.blocks.get(spot), there = two.blocks.get(minus(spot, by));
                    if (here == null && there == null) continue;
                    if (here == null || !here.equals(there)) return 0;
                    shared++;
                }
        return shared;
    }

    /**
     * Whether a machine forms in the room, by its own check. Nothing when it can't be asked, or when the example doesn't
     * form by itself either: some need a hatch or an item it doesn't have.
     */
    static Boolean forms(GuidebookLevel level, Place place, int lowest) {
        Boolean here = check(level, place.controller(), lowest);
        if (here == null || here) return here;
        var alone = new GuidebookLevel();
        try {
            int from = place.from().y();
            place.example().forEach((spot, built) -> Pictures.place(alone, spot, built, from));
            return Boolean.TRUE.equals(check(alone, place.controller(), from)) ? false : null;
        } finally {
            alone.clear();
            alone.close();
        }
    }

    private static Boolean check(GuidebookLevel level, Spot controller, int lowest) {
        if (!(level.getTileEntity(controller.x(), controller.y() - lowest, controller.z())
                        instanceof IGregTechTileEntity tile)
                || !(tile.getMetaTileEntity() instanceof MTEMultiBlockBase machine)) return null;
        try {
            var errors = new ArrayList<StructureError>();
            machine.clearHatches();
            machine.checkMachine(tile, machine.mInventory[1], errors);
            return errors.isEmpty();
        } catch (RuntimeException | LinkageError needsMore) {
            GtnhAssistant.log(Level.INFO, "Can't check whether a machine forms", needsMore);
            return null;
        }
    }
}
