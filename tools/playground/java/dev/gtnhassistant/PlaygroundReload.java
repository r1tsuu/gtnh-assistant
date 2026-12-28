package dev.gtnhassistant;

import cpw.mods.fml.common.FMLCommonHandler;
import cpw.mods.fml.common.Loader;
import cpw.mods.fml.common.eventhandler.EventBus;
import cpw.mods.fml.common.eventhandler.SubscribeEvent;
import cpw.mods.fml.common.gameevent.TickEvent;
import java.io.IOException;
import java.lang.reflect.Modifier;
import java.nio.file.Files;
import java.nio.file.Path;
import java.util.List;
import java.util.Map;
import java.util.jar.JarFile;
import net.minecraft.launchwrapper.LaunchClassLoader;
import net.minecraftforge.common.MinecraftForge;
import org.apache.logging.log4j.Level;
import org.objectweb.asm.ClassReader;
import org.objectweb.asm.ClassWriter;
import org.objectweb.asm.commons.ClassRemapper;
import org.objectweb.asm.commons.Remapper;

/**
 * Puts a new build of the mod into the running game, for {@code bun run dev}. Java can't load a class twice, so each
 * build gets a package of its own, such as {@code dev.gtnhassistant.r3}. What's running is stopped, and the new one is
 * started the way the game starts a mod. The game loads it like any class it hasn't seen, so anything can change.
 *
 * <p>This class is the only one that stays, and all builds share it. So its methods only take and give Java's own types.
 */
public final class PlaygroundReload {
    private static final String OURS = "dev/gtnhassistant/", SELF = OURS + "PlaygroundReload";
    /** An answer that's on its way gets to leave first. */
    private static final int WAIT_TICKS = 2;

    private static volatile int build;
    private static volatile String failure;
    /** What runs now: the mod, and the playground. Null for the ones the game itself made. */
    private static Object assistant, playground;
    private static int preparing;
    private static int ticksLeft = -1;

    private PlaygroundReload() {}

    /** @return the build that's running, and what went wrong with the last one */
    public static Map<String, Object> state() {
        return failure == null ? Map.of("build", build) : Map.of("build", build, "failure", failure);
    }

    /** Gets a build ready, and swaps it in within a few ticks. {@link #state} says once it's done. */
    public static synchronized Map<String, Object> take(String jar, String folder) throws IOException {
        if (preparing == 0) FMLCommonHandler.instance().bus().register(new PlaygroundReload());
        int next = preparing + 1;
        Path out = Path.of(folder, "r" + next);
        try (var in = new JarFile(jar)) {
            var classes = in.stream().filter(each -> each.getName().startsWith(OURS) && each.getName().endsWith(".class") && !each.getName().startsWith(SELF)).toList();
            for (var each : classes) {
                Path file = out.resolve(renamed(each.getName(), next));
                Files.createDirectories(file.getParent());
                try (var bytes = in.getInputStream(each)) {
                    var writer = new ClassWriter(0);
                    new ClassReader(bytes.readAllBytes()).accept(new ClassRemapper(writer, new Remapper() {
                        @Override
                        public String map(String name) {
                            return renamed(name, next);
                        }
                    }), 0);
                    Files.write(file, writer.toByteArray());
                }
            }
        }
        ((LaunchClassLoader) PlaygroundReload.class.getClassLoader()).addURL(out.toUri().toURL());
        failure = null;
        preparing = next;
        ticksLeft = WAIT_TICKS;
        return Map.of("build", next);
    }

    private static String renamed(String name, int build) {
        return name.startsWith(OURS) && !name.startsWith(SELF) ? OURS + "r" + build + "/" + name.substring(OURS.length()) : name;
    }

    @SubscribeEvent
    public void tick(TickEvent.ServerTickEvent event) {
        if (event.phase == TickEvent.Phase.END && !isClient()) tick(false);
    }

    @SubscribeEvent
    public void tick(TickEvent.ClientTickEvent event) {
        if (event.phase == TickEvent.Phase.END) tick(true);
    }

    private static boolean isClient() {
        return FMLCommonHandler.instance().getSide().isClient();
    }

    private static void tick(boolean client) {
        synchronized (PlaygroundReload.class) {
            if (ticksLeft < 0 || ticksLeft-- > 0) return;
            try {
                swap(preparing, client);
                build = preparing;
            } catch (Exception | LinkageError broken) {
                failure = broken.toString();
                GtnhAssistant.log(Level.ERROR, "The new build didn't start", broken);
            }
        }
    }

    private static void swap(int next, boolean client) throws ReflectiveOperationException {
        String at = "dev.gtnhassistant.r" + next + ".";
        // Before anything stops, so that a build that can't be loaded leaves the old one running.
        Object mod = Class.forName(at + "GtnhAssistant").getConstructor().newInstance();
        Object play = Class.forName(at + "server.Playground").getConstructor().newInstance();
        var screen = client ? Class.forName(at + "client.PlaygroundScreen") : null;
        Object before = client ? screen.getMethod("before").invoke(null) : null;

        stop();
        if (assistant == null) assistant = Loader.instance().getIndexedModList().get(GtnhAssistant.ID).getMod();
        copy(assistant, mod);
        assistant = mod;
        playground = play;
        for (Object each : List.of(mod, play)) {
            for (var method : each.getClass().getMethods()) {
                if (List.of(client ? "clientLoaded" : "serverStarted", client ? "clientLoaded" : "started").contains(method.getName())) method.invoke(each, (Object) null);
            }
        }
        if (client) screen.getMethod("after", Object.class).invoke(null, before);
    }

    /** What the game gave the first one when it started, such as the config and the ports. */
    private static void copy(Object from, Object to) throws ReflectiveOperationException {
        for (var field : to.getClass().getDeclaredFields()) {
            if (Modifier.isStatic(field.getModifiers()) || field.getType().getName().startsWith("dev.gtnhassistant.")) continue;
            try {
                var old = from.getClass().getDeclaredField(field.getName());
                if (old.getType() != field.getType()) continue;
                old.setAccessible(true);
                field.setAccessible(true);
                field.set(to, old.get(from));
            } catch (NoSuchFieldException added) {
                // It's new in this build, and only the game's own start fills it in.
            }
        }
    }

    /** Everything of ours that runs listens to the game, and what answers requests has its {@code api}. */
    public static void stop() throws ReflectiveOperationException {
        for (EventBus bus : List.of(FMLCommonHandler.instance().bus(), MinecraftForge.EVENT_BUS)) {
            var field = EventBus.class.getDeclaredField("listeners");
            field.setAccessible(true);
            for (Object listener : List.copyOf(((Map<?, ?>) field.get(bus)).keySet())) {
                var type = listener.getClass();
                if (!type.getName().startsWith("dev.gtnhassistant.") || listener instanceof PlaygroundReload) continue;
                bus.unregister(listener);
                for (var each : type.getDeclaredFields()) {
                    if (!each.getName().equals("api")) continue;
                    each.setAccessible(true);
                    Object api = each.get(listener);
                    if (api != null) api.getClass().getMethod("stop").invoke(api);
                }
            }
        }
    }
}
