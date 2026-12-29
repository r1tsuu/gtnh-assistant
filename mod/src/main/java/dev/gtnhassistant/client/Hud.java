package dev.gtnhassistant.client;

import com.github.lunatrius.ingameinfo.Alignment;
import com.github.lunatrius.ingameinfo.InGameInfoCore;
import com.github.lunatrius.ingameinfo.client.gui.InfoText;
import com.github.lunatrius.ingameinfo.handler.ConfigurationHandler;
import com.github.lunatrius.ingameinfo.parser.xml.XmlParser;
import com.github.lunatrius.ingameinfo.tag.Tag;
import com.github.lunatrius.ingameinfo.tag.registry.TagRegistry;
import com.github.lunatrius.ingameinfo.value.Value;
import com.github.lunatrius.ingameinfo.value.ValueComplex;
import com.github.lunatrius.ingameinfo.value.ValueSimple;
import com.google.gson.JsonArray;
import com.google.gson.JsonElement;
import com.google.gson.JsonObject;
import cpw.mods.fml.common.registry.GameData;
import cpw.mods.fml.relauncher.ReflectionHelper;
import dev.gtnhassistant.Api;
import java.io.ByteArrayInputStream;
import java.io.File;
import java.io.IOException;
import java.io.StringReader;
import java.io.StringWriter;
import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.nio.file.Path;
import java.nio.file.StandardCopyOption;
import java.util.ArrayList;
import java.util.EnumMap;
import java.util.HashSet;
import java.util.LinkedHashMap;
import java.util.LinkedHashSet;
import java.util.List;
import java.util.Locale;
import java.util.Map;
import java.util.Set;
import java.util.TreeMap;
import java.util.regex.Pattern;
import java.util.stream.IntStream;
import javax.xml.parsers.DocumentBuilderFactory;
import javax.xml.parsers.ParserConfigurationException;
import javax.xml.transform.OutputKeys;
import javax.xml.transform.TransformerException;
import javax.xml.transform.TransformerFactory;
import javax.xml.transform.dom.DOMSource;
import javax.xml.transform.stream.StreamResult;
import net.minecraft.client.Minecraft;
import net.minecraft.util.EnumChatFormatting;
import net.minecraft.util.ResourceLocation;
import org.w3c.dom.Document;
import org.w3c.dom.Element;
import org.w3c.dom.Node;
import org.xml.sax.InputSource;
import org.xml.sax.SAXException;
import org.xml.sax.helpers.DefaultHandler;

/**
 * The lines InGame Info XML draws over the game, from the player's own file. Only loaded when the pack has that mod.
 *
 * Each of its nine positions is a setting like the ones in {@link Graphics}, with the XML of its lines as the value. So
 * a card in the chat applies them and takes them back the same way, and no route changes one.
 */
final class Hud {
    /** In front of the ID of a setting that's in here, such as {@code HUD/topleft}. */
    static final String PREFIX = "HUD/";

    static final String SHOWN = PREFIX + "Shown", SCALE = PREFIX + "Scale";
    private static final String OFFSET = PREFIX + "Offset ";
    /** What a line says that has nothing to show for now. */
    static final String EMPTY = "(empty right now)";

    private static final int LARGEST_SCALE = 20;
    /** A card names this many lines that stay or go. With more, it only says how many. */
    private static final int FEW = 3;

    private static final Pattern XY = Pattern.compile("-?\\d{1,5} -?\\d{1,5}"),
            REF = Pattern.compile("[a-z]+ \\d{1,4}");
    private static final Pattern TAG = Pattern.compile("\\{([^{}]+)}"), ICON = Pattern.compile("\\{ICON\\|[^}]*}");

    private Hud() {}

    // The file

    /** The one that's in use, which can be a language's own or a second one the player switched to. */
    private static Path file() throws IOException, Api.Refused {
        File file = ReflectionHelper.getPrivateValue(InGameInfoCore.class, InGameInfoCore.INSTANCE, "configFile");
        String fix = "The player can type /igi save InGameInfo.xml and then /igi load InGameInfo.xml to get one";
        if (file == null || !file.isFile())
            throw new Api.Refused(409, "The HUD has no file, so the mod shows a layout of its own. " + fix);
        if (!file.getName().endsWith(".xml"))
            throw new Api.Refused(409, "Their HUD is in " + file.getName() + ", and this only knows XML files. " + fix);
        return file.toPath().toRealPath();
    }

    private static Document read() throws IOException, Api.Refused {
        Path file = file();
        try (var in = Files.newInputStream(file)) {
            return parse(new InputSource(in));
        } catch (SAXException broken) {
            throw new Api.Refused(409, file + " is broken: " + broken.getMessage());
        }
    }

    private static Document parse(InputSource source) throws IOException, SAXException {
        try {
            var builder = DocumentBuilderFactory.newDefaultInstance().newDocumentBuilder();
            // The usual one prints to the console.
            builder.setErrorHandler(new DefaultHandler());
            return builder.parse(source);
        } catch (ParserConfigurationException never) {
            throw new IllegalStateException(never);
        }
    }

    private static String write(Node node) {
        try {
            var out = new StringWriter();
            var writer = TransformerFactory.newDefaultInstance().newTransformer();
            writer.setOutputProperty(OutputKeys.OMIT_XML_DECLARATION, node instanceof Document ? "no" : "yes");
            writer.transform(new DOMSource(node), new StreamResult(out));
            return out.toString();
        } catch (TransformerException never) {
            throw new IllegalStateException(never);
        }
    }

    private static List<Element> children(Node of) {
        var out = new ArrayList<Element>();
        for (Node each = of.getFirstChild(); each != null; each = each.getNextSibling())
            if (each instanceof Element element) out.add(element);
        return out;
    }

    /** The element with a position's lines, or null. The mod goes by the last one when there are more. */
    private static Element at(Document file, Alignment at) {
        Element out = null;
        for (var each : children(file.getDocumentElement()))
            if (each.getNodeName().equalsIgnoreCase("lines") && Alignment.parse(each.getAttribute("at")) == at)
                out = each;
        return out;
    }

    /** The XML of each line in an element. */
    private static List<String> lines(Element of) {
        if (of == null) return List.of();
        return children(of).stream()
                .filter(each -> each.getNodeName().equalsIgnoreCase("line"))
                .map(Hud::write)
                .toList();
    }

    /** The XML of each line in a setting's value. */
    private static List<String> lines(String value) throws IOException, Api.Refused {
        return lines(element("lines", value));
    }

    private static Element element(String name, String inside) throws IOException, Api.Refused {
        try {
            return parse(new InputSource(new StringReader("<" + name + ">" + inside + "</" + name + ">")))
                    .getDocumentElement();
        } catch (SAXException broken) {
            throw new Api.Refused(422, "This isn't right as XML: " + broken.getMessage() + "\n" + inside);
        }
    }

    private static void put(Document file, Alignment at, String value) throws IOException, Api.Refused {
        var lines = at(file, at);
        if (lines == null) {
            lines = file.createElement("lines");
            lines.setAttribute("at", id(at));
            var root = file.getDocumentElement();
            root.appendChild(file.createTextNode("    "));
            root.appendChild(lines);
            root.appendChild(file.createTextNode("\n"));
        }
        while (lines.hasChildNodes()) lines.removeChild(lines.getFirstChild());
        for (var each : children(element("lines", value))) {
            lines.appendChild(file.createTextNode("\n        "));
            lines.appendChild(file.importNode(each, true));
        }
        lines.appendChild(file.createTextNode("\n    "));
    }

    // What a line shows

    private static boolean isInWorld() {
        return Minecraft.getMinecraft().thePlayer != null;
    }

    /** What a line says right now, with its colors. Outside of a world, it's the text with the names of its tags. */
    private static String shows(Alignment at, String line) throws IOException, Api.Refused {
        if (!isInWorld()) {
            var text = new StringBuilder();
            var all = element("lines", line).getElementsByTagName("str");
            for (int i = 0; i < all.getLength(); i++) text.append(all.item(i).getTextContent());
            return text.toString().strip();
        }
        var values = values(at, line).getFirst();
        // Icons ask the line they're in where they go. The first time they leave a mark in the text that keeps the mod
        // from filling in all of it, so what counts is the second time, as in the game.
        var info = new InfoText(at, values);
        text(values);
        String text = ICON.matcher(text(values)).replaceAll("").strip();
        return hasIcon(info, values) ? text + EnumChatFormatting.GRAY + " (with icon)" : text;
    }

    /** Whether a line has one right now, since it can depend on something. */
    private static boolean hasIcon(InfoText line, List<Value> values) {
        return values.stream()
                .anyMatch(
                        each -> each instanceof ValueComplex.ValueIcon && line.getAttachedValue(each.getName()) != null
                                || hasIcon(line, each.values));
    }

    /** The lines in some XML, as the mod reads them. */
    private static List<List<Value>> values(Alignment at, String lines) {
        var parser = new XmlParser();
        var parsed = new EnumMap<Alignment, List<List<Value>>>(Alignment.class);
        String file = "<config><lines at=\"" + id(at) + "\">" + lines + "</lines></config>";
        parser.load(new ByteArrayInputStream(file.getBytes(StandardCharsets.UTF_8)));
        parser.parse(parsed);
        return parsed.getOrDefault(at, List.of());
    }

    /** The lines in a setting's value, ready to be drawn. */
    static List<InfoText> drawn(Alignment at, String value) {
        return values(at, value).stream().map(each -> new InfoText(at, each)).toList();
    }

    private static String text(List<Value> values) {
        var text = new StringBuilder();
        for (var each : values) {
            try {
                if (each.isValidSize()) text.append(each.getReplacedValue());
            } catch (RuntimeException broken) {
                text.append("<ERROR>");
            }
        }
        return text.toString();
    }

    private static String plain(String text) {
        return EnumChatFormatting.getTextWithoutFormattingCodes(text).strip();
    }

    /** The tags in a piece of XML, without the ones that only color it. */
    private static Set<String> tags(String line) throws IOException, Api.Refused {
        var out = new LinkedHashSet<String>();
        tags(element("lines", line), out);
        out.removeIf(each -> {
            Tag tag = TagRegistry.INSTANCE.getTag(each);
            return tag != null && tag.getCategory().equals("formatting");
        });
        return out;
    }

    private static void tags(Element of, Set<String> out) {
        var inside = children(of);
        for (var each : inside) tags(each, out);
        if (!inside.isEmpty()) return;
        String text = of.getTextContent();
        if (Value.fromString(type(of)) instanceof ValueSimple.ValueVariable) out.add(text.strip());
        else TAG.matcher(text).results().forEach(found -> out.add(found.group(1)));
    }

    private static String type(Element of) {
        return of.getNodeName().equalsIgnoreCase("value") ? of.getAttribute("type") : of.getNodeName();
    }

    /** What's wrong with a new line. The mod leaves out what it doesn't know, and only its log says so. */
    private static Value look(Element of, List<String> problems) {
        var value = Value.fromString(type(of));
        String name = "<" + type(of) + ">";
        if (!value.isValid()) {
            problems.add("There's no " + name);
            return value;
        }
        // It could show any file on the computer, and the assistant would see it.
        if (value instanceof ValueComplex.ValueFile) problems.add(name + " can only be put in by hand");
        if (value.isSimple()) {
            if (!children(of).isEmpty()) problems.add(name + " only takes text");
            return value;
        }
        for (var each : children(of)) value.values.add(look(each, problems));
        if (value instanceof ValueComplex.ValueIcon) icon(children(of), problems);
        if (hasText(of)) problems.add("Text in " + name + " has to be in a <str>");
        if (!value.isValidSize())
            problems.add(name + " doesn't work with this many elements in it: " + value.values.size());
        return value;
    }

    /** The mod draws nothing for one that isn't there. */
    private static void icon(List<Element> parts, List<String> problems) {
        String what = parts.isEmpty() ? "" : parts.getFirst().getTextContent();
        // A tag or something else decides which one.
        if (parts.isEmpty() || !children(parts.getFirst()).isEmpty() || what.contains("{")) return;
        if (Value.fromString(type(parts.getFirst())) instanceof ValueSimple.ValueVariable) return;
        if (!what.endsWith(".png")) {
            if (!GameData.getItemRegistry().containsKey(what)) problems.add("There's no item " + what);
            return;
        }
        try {
            Minecraft.getMinecraft().getResourceManager().getResource(new ResourceLocation(what));
        } catch (IOException missing) {
            problems.add("There's no texture " + what);
        }
    }

    private static boolean hasText(Element of) {
        for (Node each = of.getFirstChild(); each != null; each = each.getNextSibling())
            if (each.getNodeType() == Node.TEXT_NODE && !each.getTextContent().isBlank()) return true;
        return false;
    }

    /** Refuses a line that wouldn't work. */
    private static void look(String line) throws IOException, Api.Refused {
        var problems = new ArrayList<String>();
        for (var each : children(element("lines", line))) {
            if (children(each).isEmpty() || hasText(each))
                problems.add("Everything in a line has to be in an element, such as <str>");
            for (var part : children(each)) look(part, problems);
        }
        for (String each : tags(line))
            if (TagRegistry.INSTANCE.getTag(each) == null) problems.add("There's no tag " + each);
        if (!problems.isEmpty()) throw new Api.Refused(422, String.join("\n", problems) + "\nin " + line);
    }

    // What the assistant asks for

    private static String id(Alignment at) {
        return at.name().toLowerCase(Locale.ROOT);
    }

    static String setting(Alignment at) {
        return PREFIX + id(at);
    }

    static String offset(Alignment at) {
        return OFFSET + id(at);
    }

    /** The position a setting has the lines of. */
    static Alignment at(String setting) {
        return Alignment.parse(setting.substring(PREFIX.length()));
    }

    private static Alignment position(String text) throws Api.Refused {
        for (var each : Alignment.VALUES) if (each.name().equalsIgnoreCase(text)) return each;
        throw new Api.Refused(422, "The HUD has no position " + text);
    }

    /**
     * What's on it. {@code {"xml": ["topleft 3"], "find": "warp"}}: the lines to give the XML of, and what to look for in
     * the tags. Only the ones that were looked for come with what they mean and what they're at.
     */
    static Object describe(JsonObject request) throws Exception {
        var file = read();
        if (isInWorld()) Tag.update();
        var out = new LinkedHashMap<String, Object>();
        out.put("file", file().getFileName().toString());
        out.put("shown", ConfigurationHandler.showHUD);
        out.put("scale", Integer.parseInt(now(SCALE)));
        out.put("inWorld", isInWorld());
        var positions = new ArrayList<Map<String, Object>>();
        for (var at : Alignment.VALUES) {
            var lines = new ArrayList<Map<String, Object>>();
            for (String each : lines(at(file, at)))
                lines.add(Map.of("text", plain(shows(at, each)), "tags", tags(each)));
            positions.add(Map.of("at", id(at), "offset", at.getXY(), "lines", lines));
        }
        out.put("positions", positions);
        if (request.has("xml")) {
            var xml = new LinkedHashMap<String, String>();
            for (var each : request.getAsJsonArray("xml")) xml.put(each.getAsString(), line(file, each.getAsString()));
            out.put("xml", xml);
        }
        out.put("tags", known(request.has("find") ? request.get("find").getAsString() : null));
        return out;
    }

    /** The XML of the line that something such as {@code topleft 3} means. */
    private static String line(Document file, String ref) throws Api.Refused {
        if (!REF.matcher(ref).matches())
            throw new Api.Refused(422, ref + " isn't a line. Give its position and number, such as topleft 3");
        String[] parts = ref.split(" ");
        var lines = lines(at(file, position(parts[0])));
        int number = Integer.parseInt(parts[1]);
        if (number < 1 || number > lines.size())
            throw new Api.Refused(422, "There's no line " + ref + ", since " + parts[0] + " has " + lines.size());
        return lines.get(number - 1);
    }

    private static Object known(String find) {
        var words = find == null ? null : find.strip().toLowerCase(Locale.ROOT).split("\\s+");
        // Some go by more than one name.
        var out = new TreeMap<String, Map<String, Object>>();
        for (var each : TagRegistry.INSTANCE.getRegisteredTags()) {
            var one = new LinkedHashMap<String, Object>();
            String name = each.getFormattedName(), kind = plain(each.getLocalizedCategory());
            one.put("name", name);
            one.put("kind", kind);
            if (words != null) {
                String about = plain(each.getLocalizedDescription());
                String all = (name + " " + kind + " " + about).toLowerCase(Locale.ROOT);
                if (!List.of(words).stream().allMatch(all::contains)) continue;
                one.put("about", about);
                if (isInWorld() && !each.isIndexed()) one.put("value", value(each));
            }
            out.put(name, one);
        }
        return out.values();
    }

    private static String value(Tag of) {
        try {
            String value = of.getValue();
            return value == null ? null : plain(value);
        } catch (RuntimeException broken) {
            return null;
        }
    }

    /**
     * What a card in the chat would change. It only looks. {@code {"positions": [{"at": "topleft", "lines": [1, "topright
     * 2", "<str>FPS: </str><var>fps</var>"]}], "offsets": [{"at": "topleft", "x": 2, "y": 50}], "shown": true, "scale":
     * 5}}: a position gets exactly these lines. A number is one it has, and the others are from elsewhere or new.
     */
    static List<Threads.Change> check(JsonObject request) throws Exception {
        if (isInWorld()) Tag.update();
        var asked = new LinkedHashMap<String, String>();
        if (request.has("positions")) {
            var file = read();
            for (var each : request.getAsJsonArray("positions")) {
                var one = each.getAsJsonObject();
                var at = position(one.get("at").getAsString());
                String value = String.join("\n", wanted(file, at, one.getAsJsonArray("lines")));
                if (asked.put(setting(at), value) != null)
                    throw new Api.Refused(422, "There's more than one " + id(at) + ". Put its lines together");
            }
        }
        if (request.has("offsets"))
            for (var each : request.getAsJsonArray("offsets")) {
                var one = each.getAsJsonObject();
                asked.put(
                        OFFSET + id(position(one.get("at").getAsString())),
                        one.get("x").getAsInt() + " " + one.get("y").getAsInt());
            }
        if (request.has("scale")) asked.put(SCALE, request.get("scale").getAsString());
        if (request.has("shown")) asked.put(SHOWN, request.get("shown").getAsString());
        var out = new ArrayList<Threads.Change>();
        for (var each : asked.entrySet()) {
            var change = change(each.getKey(), each.getValue());
            if (change != null) out.add(change);
        }
        return out;
    }

    private static List<String> wanted(Document file, Alignment at, JsonArray lines) throws Exception {
        var out = new ArrayList<String>();
        for (JsonElement each : lines) {
            String text = each.getAsString().strip();
            if (text.matches("\\d{1,4}")) out.add(line(file, id(at) + " " + text));
            else if (!text.startsWith("<")) out.add(line(file, text));
            else {
                var line = element("line", text);
                var inside = children(line);
                // With the <line> around it, or without.
                boolean isWhole =
                        inside.size() == 1 && inside.getFirst().getNodeName().equals("line");
                out.add(write(isWhole ? inside.getFirst() : line));
            }
        }
        return out;
    }

    // Setting it

    /** What one is at now. */
    static String now(String id) throws IOException, Api.Refused {
        if (id.equals(SHOWN)) return "" + ConfigurationHandler.showHUD;
        if (id.equals(SCALE)) return "" + Math.round(ConfigurationHandler.Scale);
        if (id.startsWith(OFFSET))
            return position(id.substring(OFFSET.length())).getXY();
        return String.join("\n", lines(at(read(), position(id.substring(PREFIX.length())))));
    }

    /** What setting one does, or null when it's that way already. Refuses what the mod couldn't show. */
    static Threads.Change change(String id, String value) throws IOException, Api.Refused {
        String was = now(id);
        if (id.equals(SHOWN)) {
            if (!value.equals("true") && !value.equals("false"))
                throw new Api.Refused(422, SHOWN + " is true or false");
            return was.equals(value) ? null : new Threads.Change(id, value, "HUD", on(was), on(value));
        }
        if (id.equals(SCALE)) {
            if (!value.matches("\\d{1,2}") || Integer.parseInt(value) < 1 || Integer.parseInt(value) > LARGEST_SCALE)
                throw new Api.Refused(422, "The scale goes from 1 to " + LARGEST_SCALE);
            return was.equals(value) ? null : new Threads.Change(id, value, "HUD size", was, value);
        }
        if (id.startsWith(OFFSET)) {
            if (!XY.matcher(value).matches()) throw new Api.Refused(422, "An offset is x and y, such as 2 50");
            String name = name(position(id.substring(OFFSET.length()))) + " offset";
            return was.equals(value) ? null : new Threads.Change(id, value, name, was, value);
        }
        var at = position(id.substring(PREFIX.length()));
        List<String> before = lines(was), after = lines(value);
        var known = new HashSet<String>();
        var file = read();
        for (var each : Alignment.VALUES) known.addAll(lines(at(file, each)));
        for (String each : after) if (!known.contains(each)) look(each);
        if (before.equals(after)) return null;

        var gone = new ArrayList<>(before);
        List<String> kept = new ArrayList<>(), added = new ArrayList<>();
        for (String each : after) (gone.remove(each) ? kept : added).add(each);
        boolean isOrder = gone.isEmpty() && added.isEmpty();
        var out = new Threads.Change(
                id, String.join("\n", after), name(at), count(before), isOrder ? "another order" : count(after));
        out.lines = new ArrayList<>();
        some(out.lines, "  ", kept, at, " stay");
        for (String each : added) out.lines.add("+ " + shown(at, each));
        some(out.lines, "- ", gone, at, " go");
        out.added = IntStream.range(0, after.size())
                .filter(each -> added.contains(after.get(each)))
                .boxed()
                .toList();
        return out;
    }

    private static void some(List<String> out, String mark, List<String> lines, Alignment at, String many)
            throws IOException, Api.Refused {
        if (lines.size() > FEW) out.add(mark + count(lines) + many);
        else for (String each : lines) out.add(mark + shown(at, each));
    }

    private static String shown(Alignment at, String line) throws IOException, Api.Refused {
        String text = shows(at, line);
        return plain(text).isEmpty() ? EMPTY : text;
    }

    private static String on(String value) {
        return value.equals("true") ? "On" : "Off";
    }

    private static String count(List<String> lines) {
        return lines.size() == 1 ? "1 line" : lines.size() + " lines";
    }

    private static String name(Alignment at) {
        String id = id(at);
        int side = id.startsWith("top") ? 3 : 6;
        return id.substring(0, 1).toUpperCase(Locale.ROOT) + id.substring(1, side) + " " + id.substring(side);
    }

    /** Sets them all, and has the mod load them. @return what didn't work, or null */
    static String set(List<Graphics.Set> all) throws IOException, Api.Refused {
        Document file = null;
        for (var each : all) {
            if (each.id.equals(SHOWN)) ConfigurationHandler.propShowHUD.set(each.now.equals("true"));
            else if (each.id.equals(SCALE)) ConfigurationHandler.propscale.set(Integer.parseInt(each.now));
            else if (each.id.startsWith(OFFSET))
                ConfigurationHandler.propAlignments
                        .get(position(each.id.substring(OFFSET.length())))
                        .set(each.now);
            else {
                if (file == null) file = read();
                put(file, position(each.id.substring(PREFIX.length())), each.now);
            }
        }
        ConfigurationHandler.reload();
        if (file == null) return null;

        Path path = file(), first = path.resolveSibling(path.getFileName() + ".bak");
        // Only the first time, so it's what the player had before any of this.
        if (!Files.exists(first)) Files.copy(path, first);
        byte[] before = Files.readAllBytes(path);
        // Java puts it all behind the first line.
        String text = write(file).replaceFirst("\\?>\\s*<", "?>\n<") + "\n";
        replace(path, text.getBytes(StandardCharsets.UTF_8));
        if (InGameInfoCore.INSTANCE.reloadConfig()) return null;
        replace(path, before);
        InGameInfoCore.INSTANCE.reloadConfig();
        return "The HUD didn't take it, so it's back to what it was. The game's log says why.";
    }

    private static void replace(Path file, byte[] with) throws IOException {
        Path half = file.resolveSibling(file.getFileName() + ".part");
        Files.write(half, with);
        Files.move(half, file, StandardCopyOption.REPLACE_EXISTING);
    }
}
