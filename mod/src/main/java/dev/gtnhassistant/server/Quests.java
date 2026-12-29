package dev.gtnhassistant.server;

import betterquesting.api.properties.NativeProps;
import betterquesting.api.questing.IQuest;
import betterquesting.api.questing.IQuestLine;
import betterquesting.api.questing.rewards.IReward;
import betterquesting.api.questing.tasks.ITask;
import betterquesting.api.utils.UuidConverter;
import betterquesting.api2.storage.DBEntry;
import betterquesting.questing.QuestDatabase;
import betterquesting.questing.QuestLineDatabase;
import com.google.gson.JsonArray;
import com.google.gson.JsonElement;
import com.google.gson.JsonObject;
import com.google.gson.JsonPrimitive;
import dev.gtnhassistant.Api;
import dev.gtnhassistant.Stacks;
import java.util.ArrayList;
import java.util.HashMap;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.UUID;
import net.minecraft.nbt.NBTBase;
import net.minecraft.nbt.NBTTagByteArray;
import net.minecraft.nbt.NBTTagCompound;
import net.minecraft.nbt.NBTTagIntArray;
import net.minecraft.nbt.NBTTagList;
import net.minecraft.nbt.NBTTagString;
import net.minecraft.util.StatCollector;

/** The quest book and a player's progress, from Better Questing on the server. Only loaded when it's installed. */
final class Quests {
    private Quests() {}

    private static String text(String key, UUID id, String otherwise) {
        String full = key.formatted(UuidConverter.encodeUuidStripPadding(id));
        return Stacks.plain(
                StatCollector.canTranslate(full)
                        ? StatCollector.translateToLocal(full)
                                .replace("%n", "\n")
                                .replace("%%", "%")
                        : otherwise);
    }

    /** Every quest, the same for every player. */
    static Object all() {
        var chapters = new HashMap<UUID, List<String>>();
        var names = new ArrayList<String>();
        for (Map.Entry<UUID, IQuestLine> line : QuestLineDatabase.INSTANCE.getOrderedEntries()) {
            String name = text(
                    "betterquesting.questline.%s.name",
                    line.getKey(), line.getValue().getProperty(NativeProps.NAME));
            names.add(name);
            for (UUID quest : line.getValue().keySet())
                chapters.computeIfAbsent(quest, missing -> new ArrayList<>()).add(name);
        }
        var out = new ArrayList<Object>();
        for (Map.Entry<UUID, IQuest> entry : QuestDatabase.INSTANCE.entrySet()) {
            UUID id = entry.getKey();
            IQuest quest = entry.getValue();
            var row = new LinkedHashMap<String, Object>();
            row.put("id", UuidConverter.encodeUuid(id));
            row.put("name", text("betterquesting.quest.%s.name", id, quest.getProperty(NativeProps.NAME)));
            row.put("text", text("betterquesting.quest.%s.desc", id, quest.getProperty(NativeProps.DESC)));
            row.put("chapters", chapters.getOrDefault(id, List.of()));
            row.put("main", quest.getProperty(NativeProps.MAIN));
            row.put(
                    "needs",
                    quest.getRequirements().stream()
                            .map(UuidConverter::encodeUuid)
                            .toList());
            // AND, OR and the rest, over the quests it needs and over its tasks.
            row.put("needsLogic", quest.getProperty(NativeProps.LOGIC_QUEST).toString());
            row.put("taskLogic", quest.getProperty(NativeProps.LOGIC_TASK).toString());
            var tasks = new ArrayList<Object>();
            for (DBEntry<ITask> task : quest.getTasks().getEntries()) {
                tasks.add(part(
                        task.getID(),
                        String.valueOf(task.getValue().getFactoryID()),
                        task.getValue().writeToNBT(new NBTTagCompound())));
            }
            row.put("tasks", tasks);
            var rewards = new ArrayList<Object>();
            for (DBEntry<IReward> reward : quest.getRewards().getEntries()) {
                rewards.add(part(
                        reward.getID(),
                        String.valueOf(reward.getValue().getFactoryID()),
                        reward.getValue().writeToNBT(new NBTTagCompound())));
            }
            row.put("rewards", rewards);
            out.add(row);
        }
        return Map.of("chapters", names, "quests", out);
    }

    private static Object part(int id, String type, NBTTagCompound data) {
        return Map.of("id", id, "type", type, "data", json(data));
    }

    /** {@code {"uuid"}}: the state of every quest that isn't locked, and which of its tasks are done. */
    static Object progress(JsonObject request) throws Api.Refused {
        String player = ServerHalf.text(request, "uuid");
        if (player == null) throw new Api.Refused(400, "Needs uuid");
        UUID uuid = UUID.fromString(player);
        var out = new LinkedHashMap<String, Object>();
        for (Map.Entry<UUID, IQuest> entry : QuestDatabase.INSTANCE.entrySet()) {
            IQuest quest = entry.getValue();
            boolean complete = quest.isComplete(uuid);
            if (!complete && !quest.isUnlocked(uuid)) continue;
            // Better Questing calls a quest with no rewards claimed from the start.
            String state = !complete
                    ? "open"
                    : quest.hasClaimed(uuid) || quest.getRewards().size() == 0 ? "done" : "unclaimed";
            var done = new ArrayList<Integer>();
            for (DBEntry<ITask> task : quest.getTasks().getEntries())
                if (task.getValue().isComplete(uuid)) done.add(task.getID());
            out.put(UuidConverter.encodeUuid(entry.getKey()), Map.of("state", state, "tasksDone", done));
        }
        return Map.of("quests", out);
    }

    private static JsonElement json(NBTBase tag) {
        switch (tag) {
            case NBTTagCompound compound -> {
                var out = new JsonObject();
                for (Object key : compound.func_150296_c()) out.add((String) key, json(compound.getTag((String) key)));
                return out;
            }
            case NBTTagList list -> {
                var out = new JsonArray();
                var copy = (NBTTagList) list.copy();
                while (copy.tagCount() > 0) out.add(json(copy.removeTag(0)));
                return out;
            }
            case NBTTagString string -> {
                return new JsonPrimitive(string.func_150285_a_());
            }
            case NBTBase.NBTPrimitive number -> {
                double value = number.func_150286_g();
                return value == Math.rint(value) && Math.abs(value) < 1e15
                        ? new JsonPrimitive(number.func_150291_c())
                        : new JsonPrimitive(value);
            }
            case NBTTagIntArray ints -> {
                var out = new JsonArray();
                for (int each : ints.func_150302_c()) out.add(new JsonPrimitive(each));
                return out;
            }
            case NBTTagByteArray bytes -> {
                return new JsonPrimitive(bytes.func_150292_c().length + " bytes");
            }
            default -> {
                return new JsonPrimitive(tag.toString());
            }
        }
    }
}
