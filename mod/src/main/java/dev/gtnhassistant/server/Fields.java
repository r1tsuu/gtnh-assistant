package dev.gtnhassistant.server;

import com.google.gson.JsonObject;
import dev.gtnhassistant.Api;
import dev.gtnhassistant.Stacks;
import gregtech.api.interfaces.metatileentity.IMetaTileEntity;
import gregtech.api.interfaces.tileentity.IGregTechTileEntity;
import java.lang.ref.Reference;
import java.lang.reflect.Array;
import java.lang.reflect.Field;
import java.lang.reflect.Method;
import java.lang.reflect.Modifier;
import java.util.ArrayDeque;
import java.util.ArrayList;
import java.util.Collection;
import java.util.Collections;
import java.util.IdentityHashMap;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Locale;
import java.util.Map;
import java.util.Set;
import java.util.UUID;
import java.util.concurrent.ConcurrentHashMap;
import java.util.concurrent.atomic.AtomicBoolean;
import java.util.concurrent.atomic.AtomicReference;
import java.util.regex.Pattern;
import net.minecraft.entity.Entity;
import net.minecraft.item.ItemStack;
import net.minecraft.nbt.NBTBase;
import net.minecraft.tileentity.TileEntity;
import net.minecraft.world.World;
import net.minecraftforge.fluids.FluidStack;

/**
 * What's in a mod's own objects right now, also what it never saves. It only reads fields, and never calls the mods'
 * methods, since even a getter can change something. It runs on the server thread.
 */
final class Fields {
    private static final int LONGEST = 300,
            MOST_IN_LIST = 40,
            MOST_SHOWN = 1200,
            MOST_FOUND = 60,
            MOST_SEARCHED = 20_000,
            MOST_WATCHED = 500;
    /** A search gives up after this, so that nobody notices it in the game. */
    private static final long SEARCH_NANOS = 25_000_000;
    /** Nothing in these says how the game plays, and some hold keys, addresses and logins. */
    private static final List<String> CLOSED = List.of(
            "java.",
            "javax.",
            "sun.",
            "jdk.",
            "com.sun.",
            "io.netty.",
            "com.mojang.",
            "org.apache.",
            "net.minecraft.server.",
            "net.minecraft.network.",
            "cpw.mods.fml.common.network.",
            "dev.gtnhassistant.");

    private static final Pattern SECRET = Pattern.compile(
            "token|passw|secret|session|credential|api_?key|private_?key|webhook|oauth", Pattern.CASE_INSENSITIVE);

    private static final Map<Class<?>, Map<String, Field>> OWN = new ConcurrentHashMap<>(),
            SHARED = new ConcurrentHashMap<>();

    private Fields() {}

    /** {@code {"of": "block" | "player" | "entity" | "class"}} and what each takes, with {@code path} or {@code find}. */
    static Object live(JsonObject request) throws Api.Refused {
        Object at = root(request);
        String path = ServerHalf.text(request, "path"), find = ServerHalf.text(request, "find");
        String walked = "";
        if (path != null)
            for (String step : path.split("/")) {
                if (step.isEmpty()) continue;
                at = step(at, step, walked);
                walked += (walked.isEmpty() ? "" : "/") + step;
            }
        var out = new LinkedHashMap<String, Object>();
        if (at != null && !(at instanceof Roots))
            out.put(
                    "class",
                    at instanceof Class<?> type ? type.getName() : at.getClass().getName());
        if (find != null) search(at, find.toLowerCase(Locale.ROOT).split("\\s+"), out);
        else {
            int depth = request.has("depth")
                    ? Math.clamp(request.get("depth").getAsInt(), 1, 4)
                    : at instanceof Roots ? 2 : 1;
            var left = new int[] {MOST_SHOWN};
            out.put("value", view(at, depth, left));
            if (left[0] <= 0) out.put("cut", true);
        }
        return out;
    }

    /** Objects a look starts at, by a name that says what they are. */
    static final class Roots extends LinkedHashMap<String, Object> {}

    /** What a block has. For a GregTech machine, that's the machine itself next to the block it sits in. */
    static Roots of(TileEntity tile) {
        var out = new Roots();
        if (tile instanceof IGregTechTileEntity base && base.getMetaTileEntity() != null)
            out.put("machine", base.getMetaTileEntity());
        out.put("block", tile);
        return out;
    }

    private static Object root(JsonObject request) throws Api.Refused {
        String of = ServerHalf.text(request, "of");
        switch (of == null ? "" : of) {
            case "block" -> {
                var spot = Inspect.spot(request);
                TileEntity tile = spot.world().getTileEntity(spot.x(), spot.y(), spot.z());
                if (tile != null) return of(tile);
                var out = new Roots();
                out.put("type", spot.world().getBlock(spot.x(), spot.y(), spot.z()));
                return out;
            }
            case "player", "entity" -> {
                Entity entity = Inspect.someone(request);
                var out = new Roots();
                out.put("entity", entity);
                return out;
            }
            case "class" -> {
                return loaded(ServerHalf.text(request, "class"));
            }
            default -> throw new Api.Refused(400, "of is block, player, entity or class");
        }
    }

    /** Only one that's in use already. Loading it would run its code. */
    private static Class<?> loaded(String name) throws Api.Refused {
        if (name == null) throw new Api.Refused(400, "Give the class's full name");
        if (isClosed(name)) throw new Api.Refused(403, "Nothing in " + name + " can be read");
        Class<?> found;
        try {
            Method lookup = ClassLoader.class.getDeclaredMethod("findLoadedClass", String.class);
            lookup.setAccessible(true);
            found = (Class<?>) lookup.invoke(Fields.class.getClassLoader(), name);
        } catch (ReflectiveOperationException | RuntimeException locked) {
            throw new Api.Refused(501, "This Java doesn't let the mod look for classes: " + locked);
        }
        if (found == null)
            throw new Api.Refused(
                    404,
                    "The server has no " + name
                            + " loaded. Either the name is wrong (one class inside another goes as Outer$Inner), or nothing has used it, or only the client has it");
        return found;
    }

    private static boolean isClosed(String type) {
        for (String each : CLOSED) if (type.startsWith(each)) return true;
        return false;
    }

    /**
     * By name, the nearest class first. A mod's object leaves out what it has from Minecraft's own classes: those names are
     * scrambled, and other tools show what's in them.
     */
    private static Map<String, Field> fields(Class<?> type, boolean shared) {
        return (shared ? SHARED : OWN).computeIfAbsent(type, key -> {
            var out = new LinkedHashMap<String, Field>();
            boolean vanilla = key.getName().startsWith("net.minecraft.");
            for (Class<?> each = key;
                    each != null && each != Object.class && !isClosed(each.getName());
                    each = each.getSuperclass()) {
                if (!vanilla && each.getName().startsWith("net.minecraft.")) break;
                try {
                    for (Field field : each.getDeclaredFields()) {
                        if (field.isSynthetic() || Modifier.isStatic(field.getModifiers()) != shared) continue;
                        if (field.trySetAccessible()) out.putIfAbsent(field.getName(), field);
                    }
                } catch (LinkageError missing) {
                    // It names a class from a mod that isn't here.
                }
                if (shared) break;
            }
            return Collections.unmodifiableMap(out);
        });
    }

    private static Object get(Field field, Object from) {
        if (SECRET.matcher(field.getName()).find() && !field.getType().isPrimitive()) return "(hidden)";
        try {
            return field.get(from);
        } catch (IllegalAccessException | LinkageError unreadable) {
            return "(can't be read)";
        }
    }

    /** Whether Java's own code goes through it. A mod's could do anything on the way. */
    private static boolean isPlain(Object holder, String method) {
        try {
            String by = holder.getClass().getMethod(method).getDeclaringClass().getName();
            return by.startsWith("java.")
                    || by.startsWith("it.unimi.dsi.")
                    || by.startsWith("com.google.common.collect.") && !by.contains("Transform");
        } catch (ReflectiveOperationException | LinkageError odd) {
            return false;
        }
    }

    /** What a list, set or array has in it, or null when it's none of those. */
    private static List<Object> entries(Object value) {
        if (value.getClass().isArray()) {
            int length = Array.getLength(value);
            var out = new ArrayList<Object>(Math.min(length, 4096));
            for (int i = 0; i < length && i < 4096; i++) out.add(Array.get(value, i));
            return out;
        }
        return value instanceof Collection<?> all && isPlain(all, "iterator") ? new ArrayList<>(all) : null;
    }

    private static Map<?, ?> map(Object value) {
        return value instanceof Map<?, ?> all && isPlain(all, "entrySet") ? all : null;
    }

    private static Object unwrap(Object value) {
        if (value instanceof AtomicReference<?> reference) return reference.get();
        if (value instanceof AtomicBoolean flag) return flag.get();
        return value instanceof Reference<?> reference ? reference.get() : value;
    }

    private static boolean isSimple(Object value) {
        return value == null
                || value instanceof Boolean
                || value instanceof Number
                || value instanceof Character
                || value instanceof String
                || value instanceof Enum<?>
                || value instanceof Class<?>
                || value instanceof UUID
                || value instanceof ItemStack
                || value instanceof FluidStack
                || value instanceof NBTBase;
    }

    private static Object simple(Object value) {
        return switch (value) {
            case null -> null;
            case Boolean flag -> flag;
            // JSON has neither endless numbers nor ones that aren't.
            case Double number when !Double.isFinite(number) -> number.toString();
            case Float number when !Float.isFinite(number) -> number.toString();
            case Number number when number.getClass().getName().startsWith("java.lang.") -> number;
            case Number number when number.getClass().getName().startsWith("java.") -> number.toString();
            case Enum<?> constant -> constant.name();
            case Class<?> type -> type.getName();
            case ItemStack stack -> Stacks.isReal(stack) ? stack.stackSize + " x " + Stacks.key(stack) : "no item";
            case FluidStack fluid ->
                fluid.getFluid() == null
                        ? "no fluid"
                        : fluid.amount + " L fluid:" + fluid.getFluid().getName();
            case String text -> cut(text);
            case Character letter -> letter.toString();
            case UUID id -> id.toString();
            case NBTBase tag -> cut(tag.toString());
            default -> name(value);
        };
    }

    private static String cut(String text) {
        return text.length() > LONGEST ? text.substring(0, LONGEST) + "... (" + text.length() + " characters)" : text;
    }

    private static String name(Object value) {
        String full = value.getClass().getName();
        return "<" + full.substring(full.lastIndexOf('.') + 1) + ">";
    }

    private static String key(Object key, int at) {
        Object plain = isSimple(key) ? simple(key) : null;
        return plain == null ? (key == null ? "null" : name(key)) + " #" + at : plain.toString();
    }

    private static Object view(Object from, int depth, int[] left) {
        Object value = unwrap(from);
        if (left[0]-- <= 0) return "(cut)";
        if (isSimple(value) && !(value instanceof Class<?> && depth > 0)) return simple(value);
        var list = value instanceof Class<?> ? null : entries(value);
        if (list != null) {
            if (list.isEmpty()) return List.of();
            if (depth <= 0 && !list.stream().allMatch(Fields::isSimple))
                return list.size() + " of "
                        + list.stream()
                                .filter(each -> each != null)
                                .findFirst()
                                .map(Fields::name)
                                .orElse("nothing");
            var out = new LinkedHashMap<String, Object>();
            boolean gaps = list.contains(null);
            for (int i = 0; i < list.size() && out.size() < MOST_IN_LIST; i++)
                if (list.get(i) != null) out.put("" + i, view(list.get(i), depth - 1, left));
            int real = (int) list.stream().filter(each -> each != null).count();
            if (!gaps && out.size() == real) return new ArrayList<>(out.values());
            if (real > out.size()) out.put("more", real - out.size());
            out.put("length", list.size());
            return out;
        }
        var map = map(value);
        if (map != null) {
            if (depth <= 0) return map.isEmpty() ? Map.of() : map.size() + " entries";
            var out = new LinkedHashMap<String, Object>();
            int at = 0;
            for (var each : map.entrySet()) {
                if (at >= MOST_IN_LIST) {
                    out.put("more", map.size() - at);
                    break;
                }
                out.put(key(each.getKey(), at++), view(each.getValue(), depth - 1, left));
            }
            return out;
        }
        if (depth <= 0
                || !(value instanceof Class<?>) && isClosed(value.getClass().getName())) return name(value);
        var out = new LinkedHashMap<String, Object>();
        boolean shared = value instanceof Class<?>;
        for (var each :
                fields(shared ? (Class<?>) value : value.getClass(), shared).entrySet())
            out.put(each.getKey(), view(get(each.getValue(), shared ? null : value), depth - 1, left));
        return out;
    }

    private static Object step(Object from, String step, String walked) throws Api.Refused {
        Object value = unwrap(from);
        String where = walked.isEmpty() ? "this" : walked;
        if (value == null) throw new Api.Refused(404, where + " is empty right now");
        boolean shared = value instanceof Class<?>;
        if (isSimple(value) && !shared)
            throw new Api.Refused(400, where + " is " + simple(value) + ", with nothing inside");
        var map = shared ? null : map(value);
        if (map != null) {
            int at = 0;
            for (var each : map.entrySet()) if (key(each.getKey(), at++).equals(step)) return each.getValue();
            throw new Api.Refused(404, where + " has no " + step + ". It has " + cut(String.join(", ", names(map))));
        }
        var list = shared ? null : entries(value);
        if (list != null) {
            if (step.matches("\\d{1,6}") && Integer.parseInt(step) < list.size())
                return list.get(Integer.parseInt(step));
            throw new Api.Refused(404, where + " has " + list.size() + " entries, counted from 0");
        }
        if (!shared && isClosed(value.getClass().getName()))
            throw new Api.Refused(
                    403,
                    "Nothing in " + where + " can be read, it's a "
                            + value.getClass().getName());
        var fields = fields(shared ? (Class<?>) value : value.getClass(), shared);
        var field = fields.get(step);
        if (field == null)
            throw new Api.Refused(
                    404,
                    where + " has no " + step + ". It has "
                            + (fields.isEmpty()
                                    ? "nothing"
                                    : String.join(
                                            ", ",
                                            fields.keySet().stream().limit(120).toList())));
        return get(field, shared ? null : value);
    }

    private static List<String> names(Map<?, ?> map) {
        var out = new ArrayList<String>();
        for (Object each : map.keySet()) if (out.size() < MOST_IN_LIST) out.add(key(each, out.size()));
        return out;
    }

    private record Visit(Object value, String path, int depth) {}

    /** What's in something, by the name it's reached with. Empty for what mustn't be opened. */
    private static Map<String, Object> inside(Object value) {
        var out = new LinkedHashMap<String, Object>();
        boolean shared = value instanceof Class<?>;
        var map = shared ? null : map(value);
        var list = shared || map != null ? null : entries(value);
        if (map != null) {
            int at = 0;
            for (var each : map.entrySet()) {
                if (at >= 4096) break;
                out.put(key(each.getKey(), at++), each.getValue());
            }
        } else if (list != null) for (int i = 0; i < list.size(); i++) out.put("" + i, list.get(i));
        else if (shared || !isClosed(value.getClass().getName()))
            for (var each :
                    fields(shared ? (Class<?>) value : value.getClass(), shared).entrySet())
                out.put(each.getKey(), get(each.getValue(), shared ? null : value));
        return out;
    }

    /** The nearest first. It goes four deep, and doesn't leave for the world or for other blocks. */
    private static void search(Object from, String[] words, Map<String, Object> out) {
        var found = new LinkedHashMap<String, Object>();
        Set<Object> seen = Collections.newSetFromMap(new IdentityHashMap<>());
        var open = new ArrayDeque<Visit>();
        open.add(new Visit(from, "", 0));
        long until = System.nanoTime() + SEARCH_NANOS;
        int looked = 0;
        boolean stopped = false;
        while (!open.isEmpty() && !stopped) {
            var at = open.poll();
            for (var each : inside(at.value).entrySet()) {
                if (++looked > MOST_SEARCHED || found.size() >= MOST_FOUND || System.nanoTime() > until) {
                    stopped = true;
                    break;
                }
                Object value = unwrap(each.getValue());
                String path = at.path.isEmpty() ? each.getKey() : at.path + "/" + each.getKey();
                String text = (each.getKey() + " " + (isSimple(value) ? simple(value) : name(value)))
                        .toLowerCase(Locale.ROOT);
                boolean fits = true;
                for (String word : words) fits &= text.contains(word);
                if (fits) found.put(path, view(value, 0, new int[] {100}));
                if (at.depth < 4 && !isSimple(value) && !isElsewhere(value, at.depth) && seen.add(value))
                    open.add(new Visit(value, path, at.depth + 1));
            }
        }
        out.put("found", found);
        if (stopped) out.put("cut", true);
    }

    private static boolean isElsewhere(Object value, int depth) {
        return value instanceof World
                || depth > 0
                        && (value instanceof TileEntity || value instanceof IMetaTileEntity || value instanceof Entity);
    }

    /** Whether it's a list of more than anyone would watch. */
    private static boolean isLong(Object value) {
        return value.getClass().isArray() && Array.getLength(value) > 64
                || value instanceof Collection<?> all && all.size() > 64
                || value instanceof Map<?, ?> map && map.size() > 64;
    }

    /** Every single value in something and in what belongs to it, for watching it change. */
    static void scalars(Object from, String path, int depth, Set<Object> seen, Map<String, Object> out) {
        for (var each : inside(from).entrySet()) {
            if (out.size() >= MOST_WATCHED) return;
            Object value = unwrap(each.getValue());
            String deeper = path + "/" + each.getKey();
            if (isSimple(value)) out.put(deeper, simple(value));
            else if (depth > 0
                    && !isLong(value)
                    && !isElsewhere(value, 1)
                    && !(value instanceof net.minecraft.item.Item)
                    && !(value instanceof net.minecraft.block.Block)
                    && seen.add(value)) scalars(value, deeper, depth - 1, seen, out);
        }
    }
}
