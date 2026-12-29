package dev.gtnhassistant.client;

import codechicken.nei.guihook.GuiContainerManager;
import com.google.gson.JsonArray;
import com.google.gson.JsonElement;
import com.google.gson.JsonObject;
import com.hfstudio.guidenh.guide.internal.structure.GuideTextNbtCodec;
import com.hfstudio.guidenh.guide.render.GuideIconCapture;
import com.hfstudio.guidenh.guide.scene.GuidebookSceneLayerSelection;
import com.hfstudio.guidenh.guide.scene.level.GuidebookLevel;
import com.hfstudio.guidenh.guide.scene.level.GuidebookPreviewBlockPlacer;
import com.hfstudio.guidenh.integration.structurelib.StructureLibImportRequest;
import com.hfstudio.guidenh.integration.structurelib.StructureLibImportResult;
import com.hfstudio.guidenh.integration.structurelib.StructureLibPreviewSelection;
import com.hfstudio.guidenh.integration.structurelib.StructureLibSceneImportService;
import com.hfstudio.structurelibexport.StructureLibExportBackground;
import com.hfstudio.structurelibexport.StructureLibExportView;
import com.hfstudio.structurelibexport.StructureLibSceneBuilder;
import com.hfstudio.structurelibexport.StructureLibSceneCameraFitter;
import com.hfstudio.structurelibexport.StructureLibSceneImageExporter;
import dev.gtnhassistant.Api;
import dev.gtnhassistant.GtnhAssistant;
import dev.gtnhassistant.Stacks;
import gregtech.api.GregTechAPI;
import gregtech.common.blocks.BlockFrameBox;
import gregtech.common.tileentities.machines.multi.MTEBrickedBlastFurnace;
import java.awt.image.BufferedImage;
import java.io.ByteArrayOutputStream;
import java.io.IOException;
import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.nio.file.Path;
import java.util.ArrayList;
import java.util.Base64;
import java.util.Collection;
import java.util.HashSet;
import java.util.LinkedHashMap;
import java.util.LinkedHashSet;
import java.util.List;
import java.util.Locale;
import java.util.Map;
import java.util.Set;
import java.util.TreeMap;
import java.util.function.ToIntFunction;
import javax.imageio.ImageIO;
import net.minecraft.block.Block;
import net.minecraft.client.renderer.RenderHelper;
import net.minecraft.init.Blocks;
import net.minecraft.item.Item;
import net.minecraft.item.ItemStack;
import net.minecraft.nbt.NBTTagCompound;
import net.minecraft.nbt.NBTTagList;
import net.minecraftforge.common.util.Constants;
import net.minecraftforge.common.util.ForgeDirection;
import net.minecraftforge.oredict.OreDictionary;
import org.apache.logging.log4j.Level;
import org.lwjgl.opengl.GL11;
import org.lwjgl.opengl.GL12;

/** Pictures the game draws off screen, with GuideNH's code for its guide pages. */
final class Pictures {
    /** Icons go into sheets this wide, as large as GuideNH's capture takes. */
    private static final int SHEET = 512;

    private static final int MOST_ICONS = 256;
    private static final int MOST_COPIES = 16;
    /** Just after joining, the game's first pictures can come out blank. They're fine a tick or two later. */
    private static final int TURNS = 3;

    private static final long MOST_PIXELS = 4096L * 4096L;
    /** Straight down, with north up as on a map. GuideNH's own view from the top is turned 45 degrees. */
    private static final StructureLibExportView ABOVE = new StructureLibExportView("above", 0f, 90f, 0f);

    private Pictures() {}

    /** {@code {"items": ["minecraft:chest@0", "fluid:water"], "size": 64}}. Leaves out what can't be drawn. */
    static Object icons(Api api, JsonObject request) throws Exception {
        if (!request.has("items")) throw new Api.Refused(400, "Needs items");
        var items = request.getAsJsonArray("items");
        if (items.size() > MOST_ICONS) throw new Api.Refused(400, "At most " + MOST_ICONS + " icons at once");
        int size = Math.clamp(number(request, "size", 64), 16, 128);
        var left = new LinkedHashSet<String>();
        for (JsonElement element : items) left.add(element.getAsString());
        var out = new LinkedHashMap<String, String>();
        for (int turn = 0; turn < TURNS && !left.isEmpty(); turn++) {
            for (var icon : api.onGameThread(() -> drawIcons(left, size)).entrySet()) {
                if (isBlank(icon.getValue())) continue;
                out.put(icon.getKey(), encode(icon.getValue()));
                left.remove(icon.getKey());
            }
        }
        return Map.of("icons", out);
    }

    private static Map<String, BufferedImage> drawIcons(Collection<String> items, int size) throws Api.Refused {
        Nei.inWorld();
        var stacks = new LinkedHashMap<String, ItemStack>();
        for (String key : items) {
            ItemStack stack;
            try {
                stack = Nei.asked(key);
            } catch (Api.Refused unknown) {
                continue;
            }
            if (stack.getItemDamage() == OreDictionary.WILDCARD_VALUE) stack.setItemDamage(0);
            stacks.put(key, stack);
        }
        var out = new LinkedHashMap<String, BufferedImage>();
        var keys = new ArrayList<>(stacks.keySet());
        int across = SHEET / size;
        try (var capture = new GuideIconCapture()) {
            for (int from = 0; from < keys.size(); from += across * across) {
                var page = keys.subList(from, Math.min(keys.size(), from + across * across));
                BufferedImage sheet = capture.capture(SHEET, () -> {
                    for (int i = 0; i < page.size(); i++)
                        drawIcon(stacks.get(page.get(i)), i % across * size, i / across * size, size);
                });
                for (int i = 0; i < page.size(); i++)
                    out.put(page.get(i), sheet.getSubimage(i % across * size, i / across * size, size, size));
            }
        }
        return out;
    }

    private static void drawIcon(ItemStack stack, int x, int y, int size) {
        // Some items draw outside their slot.
        GL11.glEnable(GL11.GL_SCISSOR_TEST);
        GL11.glScissor(x, SHEET - y - size, size, size);
        GL11.glPushMatrix();
        try {
            GL11.glTranslatef(x, y, 0);
            GL11.glScalef(size / 16f, size / 16f, 1);
            RenderHelper.enableGUIStandardItemLighting();
            GL11.glEnable(GL12.GL_RESCALE_NORMAL);
            GL11.glColor4f(1, 1, 1, 1);
            GuiContainerManager.drawItem(0, 0, stack);
        } catch (RuntimeException broken) {
            GtnhAssistant.log(Level.INFO, "Can't draw " + Stacks.key(stack), broken);
        } finally {
            GL11.glPopMatrix();
            GL11.glDisable(GL11.GL_SCISSOR_TEST);
        }
    }

    record Spot(int x, int y, int z) {
        Spot next(ForgeDirection side) {
            return new Spot(x + side.offsetX, y + side.offsetY, z + side.offsetZ);
        }

        List<Integer> list() {
            return List.of(x, y, z);
        }

        @Override
        public String toString() {
            return x + "," + y + "," + z;
        }
    }

    record Built(StructureLibImportResult.PlacedBlock block, String key) {}

    /** All of the blocks, and the machines they're from. */
    private record Room(Map<Spot, Built> blocks, List<Place> places) {}

    private record Shot(String name, Path file) {}

    private record Scene(List<Shot> shots, Map<String, Object> facts) {}

    /**
     * {@code {"item": "gregtech:gt.blockmachines@140", "tier": 1, "view": "ne", "layers": false, "hatches": true,
     * "pixels": 48, "copies": [{"x": 0, "y": 0, "z": 0, "facing": "north"}]}}. A copy's place is its controller's. It
     * can have its own {@code item} and {@code tier}, for a room of several machines. What else is in the room goes in
     * {@code "around": {"structure": "...", "x": 0, "y": 0, "z": 0}}, in the same coordinates.
     * With {@code layers}, each layer from above comes after the whole. Set {@code pictures} to false for only the facts,
     * and {@code model} to true for the blocks as a structure GuideNH reads. With {@code structure}, which is one of
     * those, it's what gets drawn, and none of what says how to build it counts. Pipes that don't say what they
     * connect to are connected.
     */
    static Object multiblock(Api api, JsonObject request) throws Exception {
        Path folder = Files.createTempDirectory("gtnh-assistant");
        try {
            Scene scene = api.onGameThread(() -> drawMultiblock(request, folder));
            for (int turn = 1; turn < TURNS && anyBlank(scene); turn++) {
                GtnhAssistant.LOG.info("A multiblock picture came out blank, so it's drawn again");
                scene = api.onGameThread(() -> drawMultiblock(request, folder));
            }
            var images = new ArrayList<Object>();
            for (Shot shot : scene.shots)
                images.add(Map.of(
                        "name", shot.name, "png", Base64.getEncoder().encodeToString(Files.readAllBytes(shot.file))));
            scene.facts.put("images", images);
            return scene.facts;
        } finally {
            try (var files = Files.list(folder)) {
                for (Path file : files.toList()) Files.delete(file);
            }
            Files.delete(folder);
        }
    }

    private static boolean anyBlank(Scene scene) throws IOException {
        for (Shot shot : scene.shots) if (isBlank(ImageIO.read(shot.file.toFile()))) return true;
        return false;
    }

    private static boolean isBlank(BufferedImage image) {
        for (int y = 0; y < image.getHeight(); y++) {
            for (int x = 0; x < image.getWidth(); x++) if (image.getRGB(x, y) >>> 24 != 0) return false;
        }
        return true;
    }

    /** Spots inside a copy's own box that it leaves empty and another copy builds on. */
    private static long filled(List<Set<Spot>> copies, Set<Spot> all) {
        var found = new HashSet<Spot>();
        for (Set<Spot> copy : copies) {
            var x = copy.stream().mapToInt(Spot::x).summaryStatistics();
            var y = copy.stream().mapToInt(Spot::y).summaryStatistics();
            var z = copy.stream().mapToInt(Spot::z).summaryStatistics();
            for (Spot spot : all) {
                boolean inside = spot.x >= x.getMin()
                        && spot.x <= x.getMax()
                        && spot.y >= y.getMin()
                        && spot.y <= y.getMax()
                        && spot.z >= z.getMin()
                        && spot.z <= z.getMax();
                if (inside && !copy.contains(spot)) found.add(spot);
            }
        }
        return found.size();
    }

    private static Scene drawMultiblock(JsonObject request, Path folder) throws Exception {
        Nei.inWorld();
        var facts = new LinkedHashMap<String, Object>();
        Room room = request.has("structure")
                ? new Room(read(request.get("structure").getAsString()), List.of())
                : build(request, facts);
        var blocks = room.blocks;
        if (blocks.isEmpty()) throw new Api.Refused(422, "The structure is empty");

        // GuideNH's own levels start at y 0, and copies may go below it.
        int lowest = blocks.keySet().stream().mapToInt(Spot::y).min().getAsInt();
        var level = new GuidebookLevel();
        try {
            var counts = new TreeMap<String, Integer>();
            var rows = new TreeMap<Integer, Map<String, Integer>>();
            for (var entry : blocks.entrySet()) {
                Spot spot = entry.getKey();
                place(level, spot, entry.getValue(), lowest);
                counts.merge(entry.getValue().key, 1, Integer::sum);
                rows.computeIfAbsent(spot.y - lowest, none -> new TreeMap<>())
                        .merge(entry.getValue().key, 1, Integer::sum);
            }
            facts.put("unmarked", new Pipes(level, blocks, lowest).join());
            facts.put(
                    "places",
                    room.places.stream()
                            .map(each -> each.facts(blocks, Walls.forms(level, each, lowest)))
                            .toList());
            boolean pictures =
                    !request.has("pictures") || request.get("pictures").getAsBoolean();
            if (pictures) level.prepareForStaticExport();

            var view = StructureLibExportView.parse(
                            request.has("view") ? request.get("view").getAsString() : "ne")
                    .withOverrides(degrees(request, "yaw"), degrees(request, "pitch"), null, null, null, null);
            int pixels = Math.clamp(number(request, "pixels", 48), 8, 128);
            var shots = new ArrayList<Shot>();
            if (pictures) shots.add(shoot(level, view, pixels, GuidebookSceneLayerSelection.all(), "all", folder));
            if (pictures && request.has("layers") && request.get("layers").getAsBoolean()) {
                for (int y : rows.keySet())
                    shots.add(shoot(
                            level,
                            ABOVE,
                            pixels,
                            GuidebookSceneLayerSelection.eachLayer(y),
                            String.valueOf(y),
                            folder));
            }

            int[] bounds = level.getBounds();
            facts.put("size", List.of(bounds[3] - bounds[0] + 1, bounds[4] - bounds[1] + 1, bounds[5] - bounds[2] + 1));
            facts.put("blocks", counts);
            facts.put("layers", rows);
            facts.put("pixels", pixels);
            // Controllers, hatches and buses sit in the walls, so a view from above doesn't show their faces.
            var machines = new ArrayList<Map<String, Object>>();
            blocks.forEach((spot, built) -> {
                if (built.key.startsWith("gregtech:gt.blockmachines@"))
                    machines.add(Map.of(
                            "item", built.key, "x", spot.x - bounds[0], "y", spot.y - lowest, "z", spot.z - bounds[2]));
            });
            facts.put("machines", machines);
            if (request.has("model") && request.get("model").getAsBoolean())
                facts.put("model", model(blocks, bounds, lowest));
            return new Scene(shots, facts);
        } finally {
            level.clear();
            level.close();
        }
    }

    /** What StructureLib builds, with each copy in its place. */
    private static Room build(JsonObject request, Map<String, Object> facts) throws Exception {
        var copies = request.has("copies") ? request.getAsJsonArray("copies") : new JsonArray();
        if (copies.size() == 0) copies.add(new JsonObject());
        if (copies.size() > MOST_COPIES) throw new Api.Refused(400, "At most " + MOST_COPIES + " copies");
        boolean hatches = !request.has("hatches") || request.get("hatches").getAsBoolean();
        boolean anyFillsItself = false;

        var importer = new StructureLibSceneImportService();
        var blocks = new LinkedHashMap<Spot, Built>();
        var clashes = new ArrayList<String>();
        var warnings = new ArrayList<String>();
        var footprints = new ArrayList<Set<Spot>>();
        var places = new ArrayList<Place>();
        for (JsonElement element : copies) {
            var copy = element.getAsJsonObject();
            var named = copy.has("item") ? copy : request;
            if (!named.has("item")) throw new Api.Refused(400, "Needs item");
            String key = named.get("item").getAsString();
            ItemStack controller = Stacks.stack(key);
            if (controller == null || controller.getItemDamage() == OreDictionary.WILDCARD_VALUE)
                throw new Api.Refused(404, "No item " + key);
            var machine = key.startsWith("gregtech:gt.blockmachines@")
                    ? GregTechAPI.METATILEENTITIES[controller.getItemDamage()]
                    : null;
            // It puts lava inside itself while it runs, and the structure has it too. Nobody builds with it.
            boolean fillsItself = machine instanceof MTEBrickedBlastFurnace;
            anyFillsItself |= fillsItself;
            int tier = Math.max(1, number(copy, "tier", number(request, "tier", 1)));
            var facing = copy.has("facing")
                    ? ForgeDirection.valueOf(copy.get("facing").getAsString().toUpperCase(Locale.ROOT))
                    : ForgeDirection.NORTH;
            boolean canFace = machine != null && machine.isFacingValid(facing);
            if (!canFace && facing != ForgeDirection.NORTH)
                warnings.add(key + " may not be able to face " + facing.name().toLowerCase(Locale.ROOT)
                        + ". Look at the model");
            // GuideNH takes east for north, so that one is built to the west and turned around.
            boolean turn = canFace && facing == ForgeDirection.EAST;
            String asked = (turn ? ForgeDirection.WEST : facing).name().toLowerCase(Locale.ROOT);
            var selection = new StructureLibPreviewSelection(tier, Map.of())
                    .withIntegrationOption(StructureLibSceneBuilder.GREGTECH_PLACE_HATCHES_OPTION, hatches)
                    .withIntegrationOption(StructureLibPreviewSelection.SURVIVAL_FILL_EMPTY_HATCHES_OPTION, !hatches);
            var result = importer.importScene(
                    new StructureLibImportRequest(key.replace('@', ':'), null, asked, null, null, tier, selection));
            if (!result.isSuccess())
                throw new Api.Refused(422, "No structure for " + key + ": " + String.join("; ", result.getErrors()));
            for (String warning : result.getWarnings()) if (!warnings.contains(warning)) warnings.add(warning);
            var placed = new ArrayList<Built>();
            for (var block : result.getBlocks()) {
                if (block.getBlock() == null
                        || block.getBlock() == Blocks.air
                        || (fillsItself && block.getBlock() == Blocks.lava)) continue;
                var one = turn ? turned(block) : block;
                String name = item(one);
                // GuideNH turns the structure, but leaves most controllers' fronts to the north.
                if (canFace && name.equals(key) && one.getTileTag() != null)
                    one.getTileTag().setShort("mFacing", (short) facing.ordinal());
                placed.add(new Built(one, name));
            }
            var origin = placed.stream()
                    .filter(each -> each.key.equals(key))
                    .findFirst()
                    .orElseThrow(() -> new Api.Refused(422, "The structure has no " + key + " in it"))
                    .block;
            int x = number(copy, "x", 0) - origin.getX();
            int y = number(copy, "y", 0) - origin.getY();
            int z = number(copy, "z", 0) - origin.getZ();
            var own = new LinkedHashMap<Spot, Built>();
            for (Built each : placed)
                own.put(new Spot(each.block.getX() + x, each.block.getY() + y, each.block.getZ() + z), each);
            places.add(new Place(
                    key,
                    new Spot(number(copy, "x", 0), number(copy, "y", 0), number(copy, "z", 0)),
                    canFace ? facing : ForgeDirection.NORTH,
                    own));
        }
        facts.put("sharing", copies.size() > 1 ? Walls.options(places) : List.of());
        Walls.free(places);
        for (Place place : places) {
            footprints.add(place.own.keySet());
            put(place.own, blocks, clashes);
        }
        if (request.has("around")) {
            var around = request.getAsJsonObject("around");
            int x = number(around, "x", 0), y = number(around, "y", 0), z = number(around, "z", 0);
            var own = new LinkedHashMap<Spot, Built>();
            read(around.get("structure").getAsString())
                    .forEach((spot, each) -> own.put(new Spot(spot.x + x, spot.y + y, spot.z + z), each));
            put(own, blocks, clashes);
        }
        facts.put("clashes", clashes);
        facts.put("filled", filled(footprints, blocks.keySet()));
        facts.put("warnings", warnings);
        facts.put("fillsItself", anyFillsItself);
        return new Room(blocks, places);
    }

    /** Half a turn around the first block, with what its hatches face. */
    private static StructureLibImportResult.PlacedBlock turned(StructureLibImportResult.PlacedBlock block) {
        var tag = block.getTileTag();
        if (tag != null && tag.hasKey("mFacing")) {
            var side = ForgeDirection.getOrientation(tag.getShort("mFacing"));
            tag = (NBTTagCompound) tag.copy();
            if (side.offsetY == 0)
                tag.setShort("mFacing", (short) side.getOpposite().ordinal());
        }
        return new StructureLibImportResult.PlacedBlock(
                -block.getX(), block.getY(), -block.getZ(), block.getBlock(), block.getMeta(), tag, block.getBlockId());
    }

    static void place(GuidebookLevel level, Spot spot, Built built, int lowest) {
        var block = built.block;
        GuidebookPreviewBlockPlacer.place(
                level,
                spot.x,
                spot.y - lowest,
                spot.z,
                block.getBlock(),
                block.getMeta(),
                block.getTileTag(),
                block.getBlockId());
    }

    /** What's there already stays. */
    private static void put(Map<Spot, Built> own, Map<Spot, Built> blocks, List<String> clashes) {
        own.forEach((spot, each) -> {
            Built there = blocks.putIfAbsent(spot, each);
            if (there != null && !there.key.equals(each.key)) clashes.add(spot + ": " + there.key + " and " + each.key);
        });
    }

    /** One machine of a room: the box it takes, and what its controller and hatches face. */
    record Place(String item, Spot controller, ForgeDirection facing, Map<Spot, Built> own, Map<Spot, Built> example) {
        /** The example is as it came, and the machine's own blocks can have hatches moved. */
        Place(String item, Spot controller, ForgeDirection facing, Map<Spot, Built> own) {
            this(item, controller, facing, own, Map.copyOf(own));
        }

        Spot from() {
            return new Spot(least(Spot::x), least(Spot::y), least(Spot::z));
        }

        Spot to() {
            return new Spot(-least(spot -> -spot.x), -least(spot -> -spot.y), -least(spot -> -spot.z));
        }

        private int least(ToIntFunction<Spot> of) {
            return own.keySet().stream().mapToInt(of).min().orElseThrow();
        }

        Map<String, Object> facts(Map<Spot, Built> all, Boolean forms) {
            var parts = new ArrayList<Map<String, Object>>();
            own.forEach((spot, built) -> {
                var tag = built.block.getTileTag();
                if (tag == null || !tag.hasKey("mID")) return;
                var part = new LinkedHashMap<String, Object>();
                part.put("item", built.key);
                part.put("at", spot.list());
                if (tag.hasKey("mFacing")) {
                    var side = ForgeDirection.getOrientation(tag.getShort("mFacing"));
                    Built front = all.get(spot.next(side));
                    part.put("facing", side.name().toLowerCase(Locale.ROOT));
                    if (front != null) {
                        part.put("front", front.key);
                        var pipe = front.block.getTileTag();
                        if (pipe != null && pipe.hasKey("mConnections"))
                            part.put("joined", (pipe.getByte("mConnections") & side.getOpposite().flag) != 0);
                    }
                }
                parts.add(part);
            });
            var out = new LinkedHashMap<String, Object>();
            out.put("item", item);
            out.put("from", from().list());
            out.put("to", to().list());
            out.put("parts", parts);
            if (forms != null) out.put("forms", forms);
            return out;
        }
    }

    /** The other way around from {@link #model}. */
    private static Map<Spot, Built> read(String structure) throws Exception {
        NBTTagCompound root = GuideTextNbtCodec.readStructureNbt(structure.getBytes(StandardCharsets.UTF_8));
        NBTTagList palette = root.getTagList("palette", Constants.NBT.TAG_COMPOUND),
                placed = root.getTagList("blocks", Constants.NBT.TAG_COMPOUND);
        var blocks = new LinkedHashMap<Spot, Built>();
        for (int i = 0; i < placed.tagCount(); i++) {
            var entry = placed.getCompoundTagAt(i);
            int[] at = entry.getIntArray("pos");
            String name = palette.getCompoundTagAt(entry.getInteger("state")).getString("Name");
            Block block = Block.getBlockFromName(name);
            if (at.length != 3 || block == null || block == Blocks.air) continue;
            var one = new StructureLibImportResult.PlacedBlock(
                    at[0],
                    at[1],
                    at[2],
                    block,
                    entry.getInteger("meta"),
                    entry.hasKey("nbt") ? entry.getCompoundTag("nbt") : null,
                    name);
            blocks.put(new Spot(at[0], at[1], at[2]), new Built(one, item(one)));
        }
        return blocks;
    }

    private static String model(Map<Spot, Built> blocks, int[] bounds, int lowest) {
        var states = new LinkedHashMap<String, Integer>();
        var placed = new NBTTagList();
        blocks.forEach((spot, built) -> {
            var entry = new NBTTagCompound();
            entry.setIntArray("pos", new int[] {spot.x - bounds[0], spot.y - lowest, spot.z - bounds[2]});
            entry.setInteger("state", states.computeIfAbsent(built.block.getBlockId(), next -> states.size()));
            entry.setInteger("meta", built.block.getMeta());
            if (built.block.getTileTag() != null)
                entry.setTag("nbt", built.block.getTileTag().copy());
            placed.appendTag(entry);
        });
        var palette = new NBTTagList();
        for (String name : states.keySet()) {
            var state = new NBTTagCompound();
            state.setString("Name", name);
            palette.appendTag(state);
        }
        var root = new NBTTagCompound();
        root.setIntArray(
                "size", new int[] {bounds[3] - bounds[0] + 1, bounds[4] - bounds[1] + 1, bounds[5] - bounds[2] + 1});
        root.setTag("palette", palette);
        root.setTag("blocks", placed);
        return GuideTextNbtCodec.writeStructureSnbt(root);
    }

    private static Shot shoot(
            GuidebookLevel level,
            StructureLibExportView view,
            int pixels,
            GuidebookSceneLayerSelection layers,
            String name,
            Path folder)
            throws Exception {
        var camera = new StructureLibSceneCameraFitter().fit(level, pixels, 1f, view);
        Path file = folder.resolve(name + ".png");
        new StructureLibSceneImageExporter()
                .export(
                        level,
                        camera.camera(),
                        layers,
                        StructureLibExportBackground.transparent(),
                        file,
                        camera.width(),
                        camera.height(),
                        MOST_PIXELS);
        return new Shot(name, file);
    }

    /** The item a placed block is. A GregTech machine's is in its tile, not its metadata. */
    private static String item(StructureLibImportResult.PlacedBlock placed) {
        var tag = placed.getTileTag();
        if (tag != null && tag.hasKey("mID")) return "gregtech:gt.blockmachines@" + tag.getInteger("mID");
        // It says it drops one without a material.
        if (placed.getBlock() instanceof BlockFrameBox frame)
            return Stacks.key(frame.getStackForm(1, placed.getMeta()));
        Item item = Item.getItemFromBlock(placed.getBlock());
        if (item == null) return placed.getBlockId() + "@" + placed.getMeta();
        return Stacks.key(new ItemStack(item, 1, placed.getBlock().damageDropped(placed.getMeta())));
    }

    private static int number(JsonObject from, String name, int fallback) {
        return from.has(name) ? from.get(name).getAsInt() : fallback;
    }

    private static Float degrees(JsonObject from, String name) {
        return from.has(name) ? from.get(name).getAsFloat() : null;
    }

    private static String encode(BufferedImage image) throws IOException {
        var out = new ByteArrayOutputStream();
        ImageIO.write(image, "png", out);
        return Base64.getEncoder().encodeToString(out.toByteArray());
    }
}
