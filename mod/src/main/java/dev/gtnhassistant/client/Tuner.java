package dev.gtnhassistant.client;

import com.google.gson.JsonArray;
import com.google.gson.JsonObject;
import cpw.mods.fml.common.Loader;
import cpw.mods.fml.common.eventhandler.SubscribeEvent;
import cpw.mods.fml.common.gameevent.TickEvent;
import dev.gtnhassistant.Api;
import dev.gtnhassistant.GtnhAssistant;
import java.util.ArrayDeque;
import java.util.ArrayList;
import java.util.Comparator;
import java.util.Deque;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.stream.Collectors;
import net.minecraft.client.Minecraft;
import org.apache.logging.log4j.Level;
import org.lwjgl.opengl.Display;

/**
 * Does what the buttons on a card with settings say, and measures the FPS before and after.
 *
 * It only counts frames while the chat is open and the player looks at the same thing, since FPS depend on both. So
 * there's something to compare with once they click Apply, without them having to do anything for it.
 */
public final class Tuner {
    /** How much of the past counts, how much of it is needed, and the wait after a change, in nanoseconds. */
    private static final long SPAN = 10_000_000_000L, ENOUGH = 5_000_000_000L, SETTLE = 4_000_000_000L;
    /** For the FPS before, which nobody waits for. */
    private static final long SOME = 2_000_000_000L;
    /** Land can keep coming in, so it stops waiting for all of it to be drawn. */
    private static final long LONGEST_SETTLE = 40_000_000_000L;

    private static final int MOST_TRIED = 5;

    /** What was clicked, on which card. */
    private record Job(Threads.Talk talk, Threads.View view, Runnable work) {}

    private final Threads threads;
    /** When each frame started. */
    private final Deque<Long> frames = new ArrayDeque<>();
    /** What the player saw in the last frame. */
    private List<Object> seen = List.of();

    /** Whether Angelica is there and has everything this needs. An update of it may change that. */
    private boolean isThere = Loader.isModLoaded("angelica");

    private Job job;
    /** Frames drawn since the click, so the card can say that it's at work before the game stands still. */
    private int drawn;

    private Threads.Talk measuredTalk;
    private Threads.View measured;
    private long changedAt;

    Tuner(Threads threads) {
        this.threads = threads;
    }

    /** Whether a click on a card does nothing for now. */
    boolean isBusy() {
        return job != null || !isThere;
    }

    boolean isApplying(Threads.View view) {
        return job != null && job.view == view;
    }

    boolean isMeasuring(Threads.View view) {
        return measured == view;
    }

    void apply(Threads.Talk talk, Threads.View view) {
        if (isBusy()) return;
        // Now, and not once the card says it's at work.
        Integer before = fps();
        int limit = Graphics.limit();
        start(talk, view, () -> {
            var tried = new Threads.Tried();
            tried.at = System.currentTimeMillis();
            tried.before = before;
            tried.beforeLimit = limit;
            try {
                tried.sets = new ArrayList<>(Graphics.plan(wanted(view), new ArrayList<>()));
                view.tried = tried;
                tried.problem = Graphics.set(tried.sets);
            } catch (Api.Refused stale) {
                view.tried = null;
                view.problem = "This doesn't fit your game anymore: " + stale.getMessage();
            } catch (Exception | LinkageError broken) {
                GtnhAssistant.log(Level.ERROR, "The settings couldn't all be changed", broken);
                tried.problem = "Not all of it could be changed. The game's log says why.";
            }
        });
    }

    /** Puts back what was there before the card. What the player has changed again since stays. */
    void undo(Threads.Talk talk, Threads.View view) {
        if (isBusy() || view.tried == null) return;
        start(talk, view, () -> {
            var back = new ArrayList<Graphics.Set>();
            var kept = new ArrayList<String>();
            try {
                for (var each : view.tried.sets) {
                    if (each.now.equals(Graphics.now(each)))
                        back.add(new Graphics.Set(each.id, each.name, each.now, each.was));
                    else kept.add(each.name);
                }
                String problem = Graphics.set(back);
                view.tried = null;
                view.problem = problem;
                if (!kept.isEmpty())
                    view.stayed = "You've changed this since, so it stayed: " + String.join(", ", kept) + ".";
            } catch (Exception | LinkageError broken) {
                GtnhAssistant.log(Level.ERROR, "The settings couldn't all be put back", broken);
                view.tried.problem = "Not all of it could be put back. The game's log says why.";
            }
        });
    }

    /** Counts frames until there are enough. Moving starts it again. */
    void measure(Threads.Talk talk, Threads.View view) {
        if (isBusy() || view.tried == null) return;
        measuredTalk = talk;
        measured = view;
        frames.clear();
    }

    void stopMeasuring() {
        measured = null;
    }

    private void start(Threads.Talk talk, Threads.View view, Runnable work) {
        measured = null;
        view.problem = null;
        view.stayed = null;
        drawn = 0;
        job = new Job(talk, view, work);
    }

    private static JsonArray wanted(Threads.View view) {
        var out = new JsonArray();
        for (var each : view.changes) {
            var one = new JsonObject();
            one.addProperty("setting", each.setting);
            one.addProperty("value", each.value);
            out.add(one);
        }
        return out;
    }

    /** Changing the GUI scale has to wait for this too: the chat has its own while it's drawn or clicked. */
    @SubscribeEvent
    public void tick(TickEvent.ClientTickEvent event) {
        if (event.phase != TickEvent.Phase.START || job == null || drawn < 2) return;
        var now = job;
        now.work.run();
        job = null;
        frames.clear();
        changedAt = System.nanoTime();
        threads.save(now.talk);
    }

    @SubscribeEvent
    public void frame(TickEvent.RenderTickEvent event) {
        if (event.phase == TickEvent.Phase.END) {
            drawn++;
            return;
        }
        if (!isThere) return;
        try {
            count();
        } catch (LinkageError changed) {
            isThere = false;
            measured = null;
            GtnhAssistant.log(
                    Level.ERROR,
                    "This version of Angelica isn't known, so the assistant can't change its settings",
                    changed);
        }
    }

    private void count() {
        var game = Minecraft.getMinecraft();
        var player = game.thePlayer;
        if (player == null
                || !(game.currentScreen instanceof AssistantScreen)
                || !Display.isActive()
                || Graphics.isReduced()) {
            frames.clear();
            seen = List.of();
            return;
        }
        List<Object> sees = List.of(
                player.dimension,
                Math.round(player.posX * 4),
                Math.round(player.posY * 4),
                Math.round(player.posZ * 4),
                Math.round(player.rotationYaw),
                Math.round(player.rotationPitch),
                game.displayWidth,
                game.displayHeight);
        long now = System.nanoTime();
        boolean isSettled = now - changedAt > SETTLE && (Graphics.isDrawn() || now - changedAt > LONGEST_SETTLE);
        if (!sees.equals(seen) || !isSettled) frames.clear();
        seen = sees;
        frames.add(now);
        while (now - frames.peek() > SPAN) frames.poll();
        if (measured == null || frames.getLast() - frames.getFirst() < ENOUGH) return;
        measured.tried.after = fps();
        measured.tried.afterLimit = Graphics.limit();
        measured = null;
        threads.save(measuredTalk);
    }

    /** In the last seconds, or null when the player hasn't looked at the same thing for long enough. */
    Integer fps() {
        if (frames.size() < 2) return null;
        long took = frames.getLast() - frames.getFirst();
        return took < SOME ? null : (int) Math.round((frames.size() - 1) * 1e9 / took);
    }

    /** Whether the game was as fast as it's allowed to be. */
    static boolean isLimited(int fps, int limit) {
        return limit > 0 && fps >= limit * 0.97;
    }

    /** The cards that were applied and weren't taken back, the last one first. For the assistant, which can't see it. */
    List<Map<String, Object>> tried() {
        return threads.applied().stream()
                .filter(part -> !part.view.isHud())
                .sorted(Comparator.comparingLong((Threads.Part part) -> -part.view.tried.at))
                .limit(MOST_TRIED)
                .map(part -> {
                    var tried = part.view.tried;
                    var out = new LinkedHashMap<String, Object>();
                    out.put("title", part.text);
                    out.put("ago", (System.currentTimeMillis() - tried.at) / 1000);
                    out.put(
                            "changes",
                            part.view.changes.stream()
                                    .map(each -> each.name + " " + each.from + " to " + each.to)
                                    .collect(Collectors.joining(", ")));
                    out.put("before", tried.before);
                    out.put("beforeLimit", tried.beforeLimit);
                    out.put("after", tried.after);
                    out.put("afterLimit", tried.afterLimit);
                    out.put("problem", tried.problem);
                    return (Map<String, Object>) out;
                })
                .toList();
    }
}
