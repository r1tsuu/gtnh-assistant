package dev.gtnhassistant.client;

import com.google.gson.JsonArray;
import com.google.gson.JsonElement;
import com.google.gson.JsonObject;
import com.gtnewhorizons.angelica.rendering.FpsReducer;
import com.gtnewhorizons.angelica.rendering.celeritas.CeleritasWorldRenderer;
import dev.gtnhassistant.Api;
import java.io.IOException;
import java.nio.file.FileSystem;
import java.nio.file.FileSystems;
import java.nio.file.Files;
import java.nio.file.Path;
import java.util.ArrayList;
import java.util.Collection;
import java.util.Comparator;
import java.util.EnumSet;
import java.util.LinkedHashMap;
import java.util.LinkedHashSet;
import java.util.List;
import java.util.Locale;
import java.util.Map;
import java.util.Properties;
import java.util.TreeMap;
import me.jellysquid.mods.sodium.client.gui.SodiumGameOptionPages;
import me.jellysquid.mods.sodium.client.gui.SodiumGameOptions;
import me.jellysquid.mods.sodium.client.gui.options.Option;
import me.jellysquid.mods.sodium.client.gui.options.OptionFlag;
import me.jellysquid.mods.sodium.client.gui.options.control.ControlElement;
import me.jellysquid.mods.sodium.client.gui.options.control.ControlValueFormatter;
import me.jellysquid.mods.sodium.client.gui.options.control.element.ControlElementFactory;
import me.jellysquid.mods.sodium.client.gui.options.storage.OptionStorage;
import me.jellysquid.mods.sodium.client.util.Dim2i;
import net.coderbot.iris.Iris;
import net.coderbot.iris.gl.shader.StandardMacros;
import net.coderbot.iris.pipeline.FixedFunctionWorldRenderingPipeline;
import net.coderbot.iris.shaderpack.ShaderPack;
import net.minecraft.client.Minecraft;
import net.minecraft.util.EnumChatFormatting;
import org.lwjgl.opengl.Display;
import org.lwjgl.opengl.GL11;

/**
 * The game's video settings and its shaders, the way Angelica's own screens have them. Only loaded when the pack has
 * Angelica. There's no route that changes one: that takes the player's click on a card in the chat.
 */
final class Graphics {
    private static final String SHADERS = "Shaders/", ON = SHADERS + "On", PACK = SHADERS + "Pack";
    private static final String PROFILE = SHADERS + "Profile";
    /** In front of an option of a pack, in what gets set: {@code pack:Name.zip:SHADOW_QUALITY}. */
    private static final String OPTION = "pack:";

    private static final int MOST_FOUND = 60;
    /** A slider with fewer steps than this has all of them listed. */
    private static final int FEW = 8;

    /** What a setting is set to, and what it was, so that it can go back. */
    static final class Set {
        String id, name, was, now;

        Set() {}

        Set(String id, String name, String was, String now) {
            this.id = id;
            this.name = name;
            this.was = was;
            this.now = now;
        }
    }

    private Graphics() {}

    // The video settings

    /** One of them. {@code names} has what each of its values is called, or is null for a slider. */
    private static final class Video implements ControlElementFactory {
        final String id;
        final Option<?> option;
        Map<String, String> names;
        Map<String, Object> values;
        ControlValueFormatter format;
        int min, max, step;

        Video(String id, Option<?> option) {
            this.id = id;
            this.option = option;
            // The control only tells what it allows to who draws it.
            option.getControl().createElement(new Dim2i(0, 0, 200, 20), this);
        }

        boolean isSetting() {
            return names != null || format != null;
        }

        @Override
        public <T extends Enum<T>> ControlElement<T> cyclingControlElement(
                Option<T> option, Dim2i dim, T[] allowed, String[] labels) {
            names = new LinkedHashMap<>();
            values = new LinkedHashMap<>();
            for (T each : allowed) {
                names.put(each.name(), plain(labels[each.ordinal()]));
                values.put(each.name(), each);
            }
            return null;
        }

        @Override
        public ControlElement<Integer> sliderControlElement(
                Option<Integer> option, Dim2i dim, int min, int max, int step, ControlValueFormatter format) {
            this.min = min;
            this.max = max;
            this.step = step;
            this.format = format;
            return null;
        }

        @Override
        public ControlElement<Boolean> tickBoxElement(Option<Boolean> option, Dim2i dim) {
            names = new LinkedHashMap<>(Map.of("on", "On", "off", "Off"));
            values = Map.of("on", true, "off", false);
            return null;
        }

        String name() {
            return plain(option.getName());
        }

        String value() {
            Object now = option.getValue();
            return now instanceof Boolean on ? on ? "on" : "off" : now instanceof Enum<?> one ? one.name() : "" + now;
        }

        String label(String value) {
            if (format != null) return plain(format.format(Integer.parseInt(value)));
            return names.getOrDefault(value, value);
        }

        /** A slider can say 2x where it's at 1, so then it needs both. */
        String both(String value) {
            String label = label(value);
            return format == null || label.matches("(.*\\D)?" + value + "(\\D.*)?")
                    ? label
                    : value + " (" + label + ")";
        }

        /** @return the value as it's kept, or null when it isn't one */
        String read(String text) {
            if (names != null) return Graphics.read(text, names);
            try {
                int value = Integer.parseInt(text.strip());
                return value >= min && value <= max && (value - min) % step == 0 ? "" + value : null;
            } catch (NumberFormatException broken) {
                for (int value = min; value <= max; value += step)
                    if (label("" + value).equalsIgnoreCase(text.strip())) return "" + value;
                return null;
            }
        }

        @SuppressWarnings("unchecked")
        void set(String value) {
            ((Option<Object>) option).setValue(format != null ? (Object) Integer.valueOf(value) : values.get(value));
        }

        String allowed() {
            if (format == null) return String.join(", ", names.values());
            if ((max - min) / step >= FEW)
                return both("" + min) + " to " + both("" + max) + (step == 1 ? "" : " in steps of " + step);
            var all = new ArrayList<String>();
            for (int value = min; value <= max; value += step) all.add(both("" + value));
            return String.join(", ", all);
        }
    }

    /** As they are now. The ones that need a restart are left out, since nobody could see what they do. */
    private static Map<String, Video> videos() {
        var out = new TreeMap<String, Video>(String.CASE_INSENSITIVE_ORDER);
        for (var page : List.of(
                SodiumGameOptionPages.general(),
                SodiumGameOptionPages.quality(),
                SodiumGameOptionPages.performance(),
                SodiumGameOptionPages.advanced())) {
            for (Option<?> option : page.getOptions()) {
                // Some are the same object every time, and may still have what somebody didn't apply.
                option.reset();
                var video = new Video(plain(page.getName()) + "/" + plain(option.getName()), option);
                if (video.isSetting() && !option.getFlags().contains(OptionFlag.REQUIRES_GAME_RESTART))
                    out.putIfAbsent(video.id, video);
            }
        }
        return out;
    }

    // Shader packs

    /** An option of a pack. Switches have {@code true} and {@code false}. */
    private record Choice(String name, String label, String about, String usual, Map<String, String> values) {
        String label(String value) {
            return values.getOrDefault(value, value);
        }
    }

    /** What a pack lets players change, and its presets, the ones with the most in them first. */
    private record Pack(
            String name,
            Map<String, Choice> options,
            Map<String, Map<String, String>> profiles,
            Map<String, String> profileNames) {
        String profile(Map<String, String> now) {
            return profiles.entrySet().stream()
                    .sorted(Comparator.comparingInt(each -> -each.getValue().size()))
                    .filter(each -> each.getValue().entrySet().stream()
                            .allMatch(one -> !options.containsKey(one.getKey())
                                    || one.getValue().equals(now.get(one.getKey()))))
                    .map(Map.Entry::getKey)
                    .findFirst()
                    .orElse(null);
        }
    }

    /** The one that was read last, which takes a moment. */
    private static Pack read;

    private static Pack pack(String name) throws Api.Refused {
        if (read != null && read.name.equals(name)) return read;
        if (name.equals(Iris.getCurrentPackName()) && Iris.getCurrentPack().isPresent())
            return read = pack(name, Iris.getCurrentPack().get());
        Path file = Iris.getShaderpacksDirectory().resolve(name);
        try {
            if (Files.isDirectory(file)) return read = pack(name, parse(file.resolve("shaders")));
            try (FileSystem zip = FileSystems.newFileSystem(file, Graphics.class.getClassLoader());
                    var folders = Files.walk(zip.getPath("/"))) {
                Path shaders = folders.filter(each -> each.endsWith("shaders") && Files.isDirectory(each))
                        .min(Comparator.comparingInt(Path::getNameCount))
                        .orElseThrow(() -> new IOException("It has no shaders folder"));
                return read = pack(name, parse(shaders));
            }
        } catch (IOException | RuntimeException broken) {
            throw new Api.Refused(422, "The shader pack " + name + " can't be read: " + broken.getMessage());
        }
    }

    private static ShaderPack parse(Path shaders) throws IOException {
        return new ShaderPack(shaders, Map.of(), StandardMacros.createStandardEnvironmentDefines());
    }

    private static Pack pack(String name, ShaderPack from) {
        var words = new LinkedHashMap<String, String>();
        var languages = from.getLanguageMap();
        for (String each : List.of("en_us", language())) {
            var more = languages.getTranslations(each);
            if (more != null) words.putAll(more);
        }
        var options = new TreeMap<String, Choice>();
        var set = from.getShaderPackOptions().getOptionSet();
        set.getBooleanOptions().forEach((id, merged) -> {
            var option = merged.getOption();
            options.put(
                    id,
                    choice(
                            id,
                            words,
                            option.getComment().orElse(""),
                            "" + option.getDefaultValue(),
                            List.of("true", "false")));
        });
        set.getStringOptions().forEach((id, merged) -> {
            var option = merged.getOption();
            options.put(
                    id,
                    choice(
                            id,
                            words,
                            option.getComment().orElse(""),
                            option.getDefaultValue(),
                            option.getAllowedValues()));
        });
        var profiles = new LinkedHashMap<String, Map<String, String>>();
        var profileNames = new LinkedHashMap<String, String>();
        from.getMenuContainer().getProfiles().forEach((id, profile) -> {
            profiles.put(id, Map.copyOf(profile.optionValues));
            profileNames.put(id, plain(words.getOrDefault("profile." + id, id)));
        });
        return new Pack(name, options, profiles, profileNames);
    }

    private static Choice choice(
            String id, Map<String, String> words, String comment, String usual, Collection<String> allowed) {
        var values = new LinkedHashMap<String, String>();
        for (String each : allowed) {
            String label = each.equals("true") ? "On" : each.equals("false") ? "Off" : each;
            values.put(
                    each,
                    plain(words.getOrDefault("prefix." + id, "")
                            + words.getOrDefault("value." + id + "." + each, label)
                            + words.getOrDefault("suffix." + id, "")));
        }
        return new Choice(
                id,
                plain(words.getOrDefault("option." + id, id)),
                plain(words.getOrDefault("option." + id + ".comment", comment)),
                usual,
                values);
    }

    private static String language() {
        return Minecraft.getMinecraft()
                .getLanguageManager()
                .getCurrentLanguage()
                .getLanguageCode()
                .toLowerCase(Locale.ROOT);
    }

    /** Where Angelica keeps what the player changed in a pack. Right after loading one, it writes down what it uses. */
    private static Path changes(String pack) {
        return Iris.getShaderpacksDirectory().resolve(pack + ".txt");
    }

    private static Properties changed(String pack) throws IOException {
        var out = new Properties();
        if (!Files.exists(changes(pack))) return out;
        try (var in = Files.newInputStream(changes(pack))) {
            out.load(in);
        }
        return out;
    }

    /** What every option of a pack is at. */
    private static Map<String, String> values(Pack pack) throws IOException {
        var changed = changed(pack.name);
        var out = new LinkedHashMap<String, String>();
        for (var each : pack.options.values()) out.put(each.name, changed.getProperty(each.name, each.usual));
        return out;
    }

    /** The pack that's picked, also while shaders are off, or null. */
    private static String picked() {
        return Iris.getIrisConfig()
                .getShaderPackName()
                .filter(name -> Files.exists(Iris.getShaderpacksDirectory().resolve(name)))
                .orElse(null);
    }

    private static Collection<String> packs() throws IOException {
        return Iris.getShaderpacksDirectoryManager().enumerate();
    }

    // What the assistant asks for

    /**
     * What there is to change, and what it's at. {@code {"pack": "Name.zip", "find": "water"}}: the shader pack to read,
     * which is the picked one when it's left out, and what to look for in its options. Without {@code find}, those are
     * the ones that its presets differ in and the ones the player changed.
     */
    static Object describe(JsonObject request, Tuner tuner) throws Exception {
        var game = Minecraft.getMinecraft();
        var out = new LinkedHashMap<String, Object>();
        var machine = new LinkedHashMap<String, Object>();
        machine.put("gpu", GL11.glGetString(GL11.GL_RENDERER));
        machine.put("driver", GL11.glGetString(GL11.GL_VERSION));
        machine.put("heap", Runtime.getRuntime().maxMemory() >> 20);
        machine.put("screen", List.of(game.displayWidth, game.displayHeight));
        machine.put("hertz", Display.getDesktopDisplayMode().getFrequency());
        out.put("machine", machine);
        out.put("fps", tuner.fps());
        out.put("limit", limit());
        out.put("tried", tuner.tried());
        var settings = new ArrayList<Map<String, Object>>();
        for (var each : videos().values()) {
            var one = new LinkedHashMap<String, Object>();
            one.put("id", each.id);
            one.put("value", each.both(each.value()));
            one.put("allowed", each.allowed());
            one.put("about", plain(each.option.getTooltip()));
            if (each.option.getImpact() != null)
                one.put("impact", each.option.getImpact().name().toLowerCase(Locale.ROOT));
            if (!each.option.isAvailable()) one.put("off", true);
            settings.add(one);
        }
        out.put("settings", settings);
        if (Iris.enabled) out.put("shaders", shaders(request));
        return out;
    }

    private static Object shaders(JsonObject request) throws Exception {
        var out = new LinkedHashMap<String, Object>();
        out.put("on", Iris.getIrisConfig().areShadersEnabled());
        out.put("picked", picked());
        out.put("packs", packs());
        String name = request.has("pack") ? packNamed(request.get("pack").getAsString()) : picked();
        if (name == null) return out;
        var pack = pack(name);
        var now = values(pack);
        out.put("pack", name);
        out.put("profile", pack.profileNames.get(pack.profile(now)));
        out.put("profiles", pack.profileNames.values());
        String find =
                request.has("find") ? request.get("find").getAsString().strip().toLowerCase(Locale.ROOT) : null;
        var shown = new LinkedHashSet<String>();
        if (find == null) {
            for (var profile : pack.profiles.values()) shown.addAll(profile.keySet());
            for (var each : pack.options.values()) if (!each.usual.equals(now.get(each.name))) shown.add(each.name);
        } else {
            for (var each : pack.options.values())
                if ((each.name + " " + each.label + " " + each.about)
                        .toLowerCase(Locale.ROOT)
                        .contains(find)) shown.add(each.name);
        }
        shown.retainAll(pack.options.keySet());
        var options = new ArrayList<Map<String, Object>>();
        for (String each : shown.stream().limit(MOST_FOUND).toList()) {
            var option = pack.options.get(each);
            var one = new LinkedHashMap<String, Object>();
            one.put("id", SHADERS + each);
            one.put("name", option.label);
            one.put("value", option.label(now.get(each)));
            one.put("allowed", String.join(", ", option.values.values()));
            one.put("about", option.about);
            options.add(one);
        }
        out.put("options", options);
        out.put("found", shown.size());
        out.put("total", pack.options.size());
        return out;
    }

    /**
     * What a card in the chat would change, from {@code [{"setting": "General/Render Distance", "value": "10"}]}. It only
     * looks: everything has to be a setting there is, and a value it can have. What's that way already is left out.
     */
    static List<Threads.Change> check(JsonArray wanted) throws Exception {
        var out = new ArrayList<Threads.Change>();
        plan(wanted, out);
        return out;
    }

    /** Everything that has to be set for it, with presets as the options they stand for. */
    static List<Set> plan(JsonArray wanted, List<Threads.Change> shown) throws Exception {
        var problems = new ArrayList<String>();
        var asked = new LinkedHashMap<String, String>();
        for (JsonElement each : wanted) {
            var one = each.getAsJsonObject();
            asked.put(
                    one.get("setting").getAsString().strip(),
                    one.get("value").getAsString().strip());
        }
        var out = new LinkedHashMap<String, Set>();
        var videos = videos();
        var touched = new ArrayList<Video>();
        for (var each : asked.entrySet()) {
            if (isShaders(each.getKey())) continue;
            if (each.getKey().startsWith(Hud.PREFIX)) {
                var change = Hud.change(each.getKey(), each.getValue());
                if (change == null) continue;
                out.put(change.setting, new Set(change.setting, change.name, Hud.now(change.setting), change.value));
                shown.add(change);
                continue;
            }
            var video = videos.get(each.getKey());
            if (video == null) {
                problems.add("There's no setting " + each.getKey());
                continue;
            }
            String value = video.read(each.getValue());
            if (value == null) {
                problems.add(video.id + " can't be " + each.getValue() + ". It takes " + video.allowed());
                continue;
            }
            String was = video.value();
            if (was.equals(value)) continue;
            video.set(value);
            touched.add(video);
            out.put(video.id, new Set(video.id, video.name(), was, value));
            shown.add(new Threads.Change(video.id, value, video.name(), video.label(was), video.label(value)));
        }
        // Only now, since one can depend on another.
        for (var each : touched)
            if (!each.option.isAvailable())
                problems.add(each.id + " can't be changed while another setting it depends on is off");
        for (var each : touched) each.option.reset();
        shaders(asked, out, shown, problems);
        if (!problems.isEmpty()) throw new Api.Refused(422, String.join("\n", problems));
        return List.copyOf(out.values());
    }

    private static boolean isShaders(String id) {
        return id.regionMatches(true, 0, SHADERS, 0, SHADERS.length());
    }

    private static void shaders(
            Map<String, String> all, Map<String, Set> out, List<Threads.Change> shown, List<String> problems)
            throws Exception {
        var asked = new TreeMap<String, String>(String.CASE_INSENSITIVE_ORDER);
        for (var each : all.entrySet()) if (isShaders(each.getKey())) asked.put(each.getKey(), each.getValue());
        if (asked.isEmpty()) return;
        if (!Iris.enabled) {
            problems.add("Shaders are turned off in config/angelica-modules.cfg, and turning them on takes a restart");
            return;
        }
        String on = asked.remove(ON), wantedPack = asked.remove(PACK), profile = asked.remove(PROFILE);
        boolean wasOn = Iris.getIrisConfig().areShadersEnabled(), isOn = wasOn;
        if (on != null) {
            String value = read(on, Map.of("true", "On", "false", "Off"));
            if (value == null) problems.add(ON + " is On or Off");
            else isOn = value.equals("true");
        }
        String before = picked(), name = wantedPack == null ? before : packNamed(wantedPack);
        if (isOn && name == null) {
            problems.add("No shader pack is picked. Say which, with " + PACK);
            return;
        }
        if (!isOn && (wantedPack != null || profile != null || !asked.isEmpty())) {
            problems.add("Shaders would be off, so nobody would see that. Turn them on in the same card, with " + ON);
            return;
        }
        if (isOn != wasOn) {
            out.put(ON, new Set(ON, "Shaders", "" + wasOn, "" + isOn));
            shown.add(new Threads.Change(ON, "" + isOn, "Shaders", wasOn ? "On" : "Off", isOn ? "On" : "Off"));
        }
        if (name != null && !name.equals(before)) {
            out.put(PACK, new Set(PACK, "Shader pack", before == null ? "" : before, name));
            shown.add(new Threads.Change(PACK, name, "Shader pack", before == null ? "None" : before, name));
        }
        if (profile == null && asked.isEmpty()) return;
        var pack = pack(name);
        var now = values(pack);
        var next = new LinkedHashMap<String, String>();
        if (profile != null) {
            String value = read(profile, pack.profileNames);
            if (value == null) {
                problems.add(PROFILE + " can't be " + profile + ". "
                        + (pack.profiles.isEmpty()
                                ? name + " has none"
                                : "It takes " + String.join(", ", pack.profileNames.values())));
                return;
            }
            next.putAll(pack.profiles.get(value));
            next.keySet().retainAll(pack.options.keySet());
            String current = pack.profile(now);
            if (!value.equals(current))
                shown.add(new Threads.Change(
                        PROFILE,
                        value,
                        "Shader preset",
                        current == null ? "Custom" : pack.profileNames.get(current),
                        pack.profileNames.get(value)));
        }
        for (var each : asked.entrySet()) {
            String id = each.getKey().substring(SHADERS.length());
            var option = pack.options.values().stream()
                    .filter(one -> one.name.equalsIgnoreCase(id))
                    .findFirst()
                    .orElse(null);
            if (option == null) {
                problems.add(name + " has no option " + id);
                continue;
            }
            String value = read(each.getValue(), option.values);
            if (value == null) {
                problems.add(SHADERS + option.name + " can't be " + each.getValue() + ". It takes "
                        + String.join(", ", option.values.values()));
                continue;
            }
            next.put(option.name, value);
            String was = now.get(option.name);
            if (!value.equals(was))
                shown.add(new Threads.Change(
                        SHADERS + option.name, value, option.label, option.label(was), option.label(value)));
        }
        next.forEach((id, value) -> {
            String was = now.get(id);
            if (value.equals(was)) return;
            String key = OPTION + name + ":" + id;
            out.put(key, new Set(key, pack.options.get(id).label, was, value));
        });
    }

    private static String packNamed(String text) throws Exception {
        var packs = packs();
        for (String each : packs) if (each.equalsIgnoreCase(text) || each.equalsIgnoreCase(text + ".zip")) return each;
        throw new Api.Refused(
                422,
                "There's no shader pack " + text + ". "
                        + (packs.isEmpty() ? "None are installed" : "Installed are " + String.join(", ", packs)));
    }

    /** The key of a value that's given by its key or its name, or null. */
    private static String read(String text, Map<String, String> names) {
        for (var each : names.entrySet()) if (each.getValue().equalsIgnoreCase(text.strip())) return each.getKey();
        for (String each : names.keySet()) if (each.equalsIgnoreCase(text.strip())) return each;
        return null;
    }

    // Setting them

    /** What a setting is at now, or null when there's no such setting anymore. */
    static String now(Set one) throws IOException, Api.Refused {
        return now(one.id, videos());
    }

    private static String now(String id, Map<String, Video> videos) throws IOException, Api.Refused {
        if (id.startsWith(Hud.PREFIX)) return Hud.now(id);
        if (id.equals(ON)) return "" + Iris.getIrisConfig().areShadersEnabled();
        if (id.equals(PACK)) return picked() == null ? "" : picked();
        if (!id.startsWith(OPTION))
            return videos.containsKey(id) ? videos.get(id).value() : null;
        String pack = packOf(id), option = id.substring(OPTION.length() + pack.length() + 1);
        try {
            return values(pack(pack)).get(option);
        } catch (Api.Refused gone) {
            return null;
        }
    }

    private static String packOf(String id) {
        return id.substring(OPTION.length(), id.lastIndexOf(':'));
    }

    /**
     * Sets them all to {@code now}, as Angelica's screens would. The game stands still while it loads shaders or
     * textures. @return what didn't work, or null
     */
    static String set(List<Set> all) throws IOException, Api.Refused {
        var videos = videos();
        var flags = EnumSet.noneOf(OptionFlag.class);
        var stores = new LinkedHashSet<OptionStorage<?>>();
        for (var each : all) {
            var video = videos.get(each.id);
            if (video == null) continue;
            video.set(each.now);
            video.option.applyChanges();
            flags.addAll(video.option.getFlags());
            stores.add(video.option.getStorage());
        }
        var game = Minecraft.getMinecraft();
        if (flags.contains(OptionFlag.REQUIRES_ASSET_RELOAD)) {
            SodiumGameOptions.applyAtlasSettings();
            game.refreshResources();
        } else if (flags.contains(OptionFlag.REQUIRES_RENDERER_RELOAD)) game.renderGlobal.loadRenderers();
        for (var each : stores) each.save();
        String problem = setShaders(all);
        if (problem != null) return problem;
        var hud = all.stream().filter(each -> each.id.startsWith(Hud.PREFIX)).toList();
        if (!hud.isEmpty()) problem = Hud.set(hud);
        if (problem != null) return problem;
        var after = videos();
        var stuck = new ArrayList<String>();
        for (var each : all) if (!each.now.equals(now(each.id, after))) stuck.add(each.name);
        return stuck.isEmpty() ? null : "The game didn't take " + String.join(", ", stuck) + ".";
    }

    private static String setShaders(List<Set> all) throws IOException, Api.Refused {
        var options = new LinkedHashMap<String, Map<String, String>>();
        boolean isChanged = false;
        var config = Iris.enabled ? Iris.getIrisConfig() : null;
        for (var each : all) {
            if (each.id.equals(ON)) config.setShadersEnabled(each.now.equals("true"));
            else if (each.id.equals(PACK)) config.setShaderPackName(each.now.isEmpty() ? null : each.now);
            else if (each.id.startsWith(OPTION))
                options.computeIfAbsent(packOf(each.id), pack -> new LinkedHashMap<>())
                        .put(each.id.substring(each.id.lastIndexOf(':') + 1), each.now);
            else continue;
            isChanged = true;
        }
        if (!isChanged) return null;
        for (var each : options.entrySet()) {
            var changed = changed(each.getKey());
            var known = pack(each.getKey()).options;
            each.getValue().forEach((option, value) -> {
                // Angelica only keeps what isn't as the pack has it.
                if (known.containsKey(option) && known.get(option).usual.equals(value)) changed.remove(option);
                else changed.setProperty(option, value);
            });
            if (changed.isEmpty()) {
                Files.deleteIfExists(changes(each.getKey()));
                continue;
            }
            try (var file = Files.newOutputStream(changes(each.getKey()))) {
                changed.store(file, null);
            }
        }
        config.save();
        // What the player left unapplied in Angelica's own screen would go along.
        Iris.clearShaderPackOptionQueue();
        Iris.reload();
        if (!config.areShadersEnabled()) return null;
        // Angelica draws without shaders when a pack doesn't load, and only its log says so.
        var pipeline = Iris.getPipelineManager().getPipelineNullable();
        return pipeline == null || pipeline instanceof FixedFunctionWorldRenderingPipeline
                ? "The shaders didn't start, so the game draws without them. Its log says why."
                : null;
    }

    // For measuring

    /** The most frames a second there can be now, or 0 without a limit. */
    static int limit() {
        var settings = Minecraft.getMinecraft().gameSettings;
        int cap = FpsReducer.effectiveCap(settings.limitFramerate, false);
        int hertz = settings.enableVsync ? Display.getDesktopDisplayMode().getFrequency() : 0;
        return hertz <= 0 ? cap : cap == 0 ? hertz : Math.min(cap, hertz);
    }

    /** Whether the FPS reducer holds the game back, since nobody has touched it for a while. */
    static boolean isReduced() {
        int limit = Minecraft.getMinecraft().gameSettings.limitFramerate;
        // It's 0 when nothing does, also with the slider at its highest.
        int cap = FpsReducer.effectiveCap(limit, false);
        return cap != 0 && cap < limit;
    }

    /** Whether all the land in view is drawn, which takes a while after some changes. */
    static boolean isDrawn() {
        var renderer = CeleritasWorldRenderer.getInstanceOrNull();
        return renderer == null || renderer.isTerrainRenderComplete();
    }

    /** Without colors, and without the marks shader packs use for footnotes, such as [*]. */
    private static String plain(String text) {
        return text == null
                ? ""
                : EnumChatFormatting.getTextWithoutFormattingCodes(text)
                        .replace("\\n", " ")
                        .replaceAll("\\[[-*+]]", "")
                        .replaceAll("\\s+", " ")
                        .strip();
    }
}
