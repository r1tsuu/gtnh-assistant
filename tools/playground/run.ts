// Builds a small base in a world of its own, and tries the assistant's storage tools on it.
//
//   bun run playground <server folder> [<client folder>]   checks everything, and stops
//   bun run playground <server folder> --open              leaves it running, to join and look around
//   bun run playground <server folder> --scene full-chests  another place. lv-base is the usual one
//
// Places are described with builders, in java/dev/gtnhassistant/playground/scenes. Every check runs on each of them.
// Give it a spare GTNH server, not the one you play on: it adds a test mod and changes the world's name while it runs,
// and puts both back. With a client folder, it waits for that client to join, and compares sorting with a real one.
import { openSync } from "node:fs";
import { cp, mkdir, readdir, rm } from "node:fs/promises";
import { join } from "node:path";
import { parseArgs } from "node:util";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import { $ } from "bun";
import { Half } from "../../mcp/src/api.ts";
import { type Config, readConfig, root } from "../../mcp/src/config.ts";
import { Save } from "../../mcp/src/save.ts";
import { World } from "../../mcp/src/world.ts";
import { jdk } from "../jdk.ts";
import { gameFolder, isRunning } from "../setup.ts";

const WORLD = "GTNHAssistantPlayground";
const MOD = "gtnh-assistant-playground.jar";
const here = join(root, ".local", "playground");
const configFile = join(here, "config.json");

type Spot = { name: string; position: [number, number, number]; usable: boolean; chest: boolean; twin: boolean };
type Expected = { what: string; tool: string; arguments: Record<string, unknown>; answer: string };
type Scene = { center: [number, number]; radius: number; spots: Spot[]; stock: Stock; expected: Expected[]; breaks: boolean };
type Stock = Record<string, number>;

const { values, positionals } = parseArgs({
  allowPositionals: true,
  options: { open: { type: "boolean", default: false }, scene: { type: "string", default: "lv-base" }, moves: { type: "string", default: "5000" }, seed: { type: "string", default: "1" } },
});
if (!positionals[0]) throw new Error("Usage: bun run playground <server folder> [<client folder>] [--scene lv-base] [--open] [--moves 5000] [--seed 1]");
const serverDir = await gameFolder(positionals[0]);
const clientDir = positionals[1] && (await gameFolder(positionals[1]));
if (await isRunning(serverDir)) throw new Error("That server is running. Stop it first, and be sure it isn't the one you play on");

let failed = 0;
const say = (good: boolean, what: string, detail = "") => {
  if (!good) failed++;
  console.log(`${good ? "  ok  " : " FAIL "} ${what}${detail ? `: ${detail}` : ""}`);
};
const same = (a: unknown, b: unknown) => Bun.deepEquals(a, b);

/** The real mod, and a second jar with only the playground's own classes. */
async function buildMods(home: string) {
  const env = { ...process.env, JAVA_HOME: home };
  const copy = join(here, "mod");
  await $`./gradlew build --console=plain --quiet`.cwd(join(root, "mod")).env(env).quiet();
  await mkdir(copy, { recursive: true });
  await rm(join(copy, "src"), { recursive: true, force: true });
  for (const name of ["src", "gradle", "gradlew", "build.gradle", "settings.gradle", "gradle.properties", "repositories.gradle"]) await cp(join(root, "mod", name), join(copy, name), { recursive: true });
  await cp(join(import.meta.dir, "java"), join(copy, "src/main/java"), { recursive: true });
  const needs = await Bun.file(join(root, "mod", "dependencies.gradle")).text();
  await Bun.write(join(copy, "dependencies.gradle"), `${needs}\ndependencies {\n    compileOnly('com.github.GTNewHorizons:ironchest:6.1.13:dev') { transitive = false }\n}\n`);
  await $`./gradlew build --console=plain --quiet`.cwd(copy).env(env).quiet();
  const classes = join(here, "classes");
  await rm(classes, { recursive: true, force: true });
  await mkdir(classes, { recursive: true });
  const jar = join(here, MOD);
  await $`${join(home, "bin", "jar")} xf ${join(copy, "build/libs/gtnh-assistant-0.1.0.jar")}`.cwd(classes);
  await rm(jar, { force: true });
  const mine = (await readdir(classes, { recursive: true })).filter((name) => /(playground\/.*|Playground[^/]*)\.class$/.test(name));
  await $`${join(home, "bin", "jar")} cf ${jar} ${mine}`.cwd(classes);
}

/** Settings in a file for as long as this runs. */
const undo: (() => Promise<unknown>)[] = [];
async function setFile(path: string, change: (text: string) => string) {
  const old = await Bun.file(path).text();
  undo.push(() => Bun.write(path, old));
  await Bun.write(path, change(old));
}

const main = join(root, "mod/build/libs/gtnh-assistant-0.1.0.jar");

async function install() {
  for (const dir of [serverDir, ...(clientDir ? [clientDir] : [])]) {
    const mods = join(dir, "mods");
    for (const [from, name] of [[main, "gtnh-assistant-0.1.0.jar"], [join(here, MOD), MOD]] as const) await cp(from, join(mods, name));
    undo.push(() => rm(join(mods, MOD), { force: true }));
  }
  await setFile(join(serverDir, "server.properties"), (text) => {
    const set: Record<string, string> = { "level-name": WORLD, "level-type": "FLAT", "generator-settings": "", gamemode: "1", "force-gamemode": "true", difficulty: "0", "spawn-protection": "0", "online-mode": "false", "server-ip": "127.0.0.1", "max-tick-time": "-1", "generate-structures": "false" };
    for (const [key, value] of Object.entries(set)) text = `${text.replace(new RegExp(`^${key}=.*\n?`, "m"), "").trimEnd()}\n${key}=${value}\n`;
    return text;
  });
  await rm(join(serverDir, WORLD), { recursive: true, force: true });
}

async function ports(dir: string): Promise<Record<string, number>> {
  const text = await Bun.file(join(dir, "config/gtnhassistant.cfg")).text().catch(() => "");
  return Object.fromEntries([...text.matchAll(/I:(serverPort|clientPort)=(\d+)/g)].map(([, key, port]) => [key, Number(port)]));
}

async function start(home: string, server: Half, play: Half) {
  const logFile = join(here, "server.log");
  const log = openSync(logFile, "a");
  const child = Bun.spawn([join(home, "bin/java"), "-Xms4G", "-Xmx4G", "-Dfml.readTimeout=180", "-Duser.language=en", "@java9args.txt", "-jar", "lwjgl3ify-forgePatches.jar", "nogui"], {
    cwd: serverDir,
    // The chat in the game answers from this config too.
    env: { ...process.env, GTNH_ASSISTANT_CONFIG: configFile },
    stdin: "pipe",
    stdout: log,
    stderr: log,
  });
  for (let i = 0; i < 300; i++) {
    if (child.exitCode !== null) throw new Error(`The server stopped while starting. See ${logFile}`);
    const ready = await server.call<{ recipes: unknown }>("health").then(({ recipes }) => typeof recipes === "object", () => false);
    if (ready && (await play.call("play/ready").then(() => true, () => false))) return child;
    await Bun.sleep(1000);
  }
  child.kill();
  throw new Error(`The server didn't start in 5 minutes. See ${logFile}`);
}

async function stop(child: Bun.Subprocess<"pipe">) {
  child.stdin.write("stop\n");
  child.stdin.flush();
  await Promise.race([child.exited, Bun.sleep(90_000).then(() => child.kill(9))]);
}

/** Each block that holds something else than it should, and each item whose total is off. */
async function checkCounts(when: string, config: Config, server: Half, spots: Spot[], stock: Stock) {
  const world = new World(config, server, new Save(config.world));
  const owned = await world.belongings();
  const wrong = Object.entries(stock).filter(([item, count]) => owned.stock.get(item) !== count).map(([item, count]) => `${item} is ${owned.stock.get(item) ?? 0}, not ${count}`);
  say(!wrong.length, `${when}: ${Object.keys(stock).length} items add up`, wrong.slice(0, 8).join("; "));
  const endless = ["minecraft:bedrock@0", "minecraft:obsidian@0"].filter((item) => owned.stock.has(item));
  say(!endless.length, `${when}: creative storage counts as nothing`, endless.join(", "));
  const linked = spots.filter((spot) => spot.twin).map((spot) => owned.places.find((place) => same(place.position, spot.position)));
  if (linked.length) say(linked.every((place) => place?.shared && place.items.length), `${when}: linked storage is seen, and counted once`, linked.some((place) => !place?.items.length) ? JSON.stringify(linked) : "");
  return owned;
}

async function checkSorting(play: Half, hands: Half, spots: Spot[], assistant: Client) {
  const rule = (name: string, inverted = false) => ({ name, inverted });
  const nbt = ["enchantment", "enchantment_book", "potion", "gt_circ_config", "gt_item_damage"];
  const mine = await hands.call<{ ItemSortRules: unknown[]; NbtSortRules: unknown[] }>("play/rules", {});
  const sets: [string, unknown[], unknown[]][] = [
    ["the player's own rules", mine.ItemSortRules, mine.NbtSortRules],
    ["by color", [rule("color"), rule("display_name")], nbt.map((name) => rule(name))],
    ["by name, backwards", [rule("display_name", true), rule("nbt_rules", true)], nbt.map((name) => rule(name, true))],
    ["by how many", [rule("count"), rule("ore_dict")], []],
    ["with no rules", [], []],
  ];
  const chests = spots.filter((spot) => spot.usable && spot.chest);
  const slots = async (position: number[]) => (await play.call<{ slots: string[] }>("play/slots", { position })).slots;
  const byHand = async (position: number[]) => {
    const { side } = await play.call<{ side: number }>("play/visit", { position });
    await Bun.sleep(200);
    await hands.call("play/open", { position, side });
    // It says no until the chest is open, with the items in it.
    let answer = { sorted: false, screen: "" };
    for (let i = 0; i < 60 && !answer.sorted; i++) {
      await Bun.sleep(50);
      answer = await hands.call("play/sort");
    }
    await Bun.sleep(300);
    await hands.call("play/close");
    if (!answer.sorted) throw new Error(`The client couldn't sort ${position}, on ${answer.screen}`);
    return slots(position);
  };
  const orders = new Set<string>();
  try {
    for (const [name, ItemSortRules, NbtSortRules] of sets) {
      await hands.call("play/rules", { ItemSortRules, NbtSortRules });
      const wrong: string[] = [];
      for (const { name: chest, position } of chests) {
        const mess = { position, seed: Bun.hash.crc32(chest) };
        const before = (await play.call<{ slots: string[] }>("play/shuffle", mess)).slots;
        const answer = await assistant.callTool({ name: "sort_containers", arguments: { containers: [position] } });
        const text = (answer.content as { text: string }[])[0]!.text;
        const sorted = await slots(position);
        if (chest === chests[0]!.name) orders.add(sorted.join());
        if (answer.isError || same(sorted, before) || !text.includes("the player's own middle click")) wrong.push(`${chest}: ${text}`);
        // A player's click right after it, and then one on the same mess.
        else if (!same(await byHand(position), sorted)) wrong.push(`${chest}: a click after it still changes something`);
        else {
          await play.call("play/shuffle", mess);
          if (!same(await byHand(position), sorted)) wrong.push(`${chest}: a click alone gives another order`);
        }
      }
      say(!wrong.length, `Sorting ${name}, ${chests.length} chests, like a real click`, wrong.join("; "));
    }
    // Or the rules never got there, and both sides used the same old ones.
    say(orders.size === sets.length, "Each of those rules gives another order", `${orders.size} of ${sets.length}`);
  } finally {
    await hands.call("play/rules", mine);
  }
}

async function run() {
  await mkdir(here, { recursive: true });
  const home = await jdk();
  console.log("Building the mods");
  await buildMods(home);
  await install();
  const [serverPorts, clientPorts] = [await ports(serverDir), clientDir ? await ports(clientDir) : {}];
  const written = {
    server: { dir: serverDir, port: serverPorts.serverPort ?? 25590 },
    ...(clientDir && { client: { dir: clientDir, port: clientPorts.clientPort ?? 25591 } }),
  };
  await Bun.write(configFile, JSON.stringify(written, null, 2));
  let config = await readConfig(configFile);
  const server = new Half("server", serverDir, config.server.port);
  const play = new Half("server", serverDir, 25592);

  console.log("Starting the server");
  await rm(join(here, "server.log"), { force: true });
  let child = await start(home, server, play);
  try {
    const { spots, stock, expected, breaks, center, radius } = await play.call<Scene>("play/build", { scene: values.scene });
    await Bun.write(configFile, JSON.stringify({ ...written, bases: [{ name: values.scene, dimension: 0, center, radius }] }, null, 2));
    config = await readConfig(configFile);
    const port = (await Bun.file(join(serverDir, "server.properties")).text()).match(/^server-port=(\d+)/m)?.[1];
    if (values.open) {
      console.log(`The base is ready. Join 127.0.0.1:${port}, and press Ctrl+C here when you're done`);
      await new Promise<void>((done) => process.once("SIGINT", done));
      return;
    }

    await checkCounts("Live", config, server, spots, stock);
    const assistant = new Client({ name: "playground", version: "1" });
    await assistant.connect(new StdioClientTransport({ command: "bun", args: [join(root, "mcp/src/main.ts")], env: { ...(process.env as Record<string, string>), GTNH_ASSISTANT_CONFIG: configFile } }));
    for (const { what, tool, arguments: args, answer } of expected) {
      const text = ((await assistant.callTool({ name: tool, arguments: args })).content as { text: string }[])[0]!.text;
      const good = new RegExp(answer).test(text);
      say(good, what, good ? "" : text.slice(-600));
    }

    const totals = { moved: 0, refused: 0, sorted: 0, items: 0 };
    const why: Record<string, number> = {};
    try {
      for (let done = 0; done < Number(values.moves); done += 250) {
        const part = await play.call<typeof totals & { why: Record<string, number> }>("play/fuzz", { seed: Number(values.seed) * 1000 + done, count: 250 });
        for (const key of ["moved", "refused", "sorted", "items"] as const) totals[key] += part[key];
        for (const [reason, count] of Object.entries(part.why)) why[reason] = (why[reason] ?? 0) + count;
      }
      say(totals.moved > Number(values.moves) / 5, `${totals.moved} random moves of ${totals.items} items, and ${totals.sorted} sorts. Nothing lost, copied or misplaced`);
      say(totals.refused > 0, `${totals.refused} moves refused, and none of those changed anything`);
      await Bun.write(join(here, "refusals.json"), JSON.stringify(why, null, 2));
    } catch (error) {
      say(false, "Random moves", (error as Error).message);
    }
    if (breaks) {
      try {
        const { broke } = await play.call<{ broke: number }>("play/break");
        say(broke >= 6, `Storage that breaks in the middle of a move, ${broke} ways. All of it was put back`);
      } catch (error) {
        say(false, "Storage that breaks in the middle of a move", (error as Error).message);
      }
    }

    if (clientDir) {
      const hands = new Half("client", clientDir, 25593);
      console.log(`Waiting for the client to join 127.0.0.1:${port}`);
      let joined = false;
      for (let i = 0; i < 300 && !joined; i++) {
        joined = await server.call<{ players: string[] }>("health").then(({ players }) => players.length === 1);
        if (!joined) await Bun.sleep(1000);
      }
      if (joined) {
        await Bun.sleep(9000);
        await checkSorting(play, hands, spots, assistant).catch((error: Error) => say(false, "Sorting", error.message));
      } else say(false, "Sorting: no client joined in 5 minutes");
    } else console.log("  --   Sorting like a real click wasn't checked. That needs a client folder");
    await assistant.close();

    const world = new World(config, server, new Save(config.world));
    const held = (places: Awaited<ReturnType<World["belongings"]>>["places"]) => Object.fromEntries(spots.map((spot) => [spot.name, Object.fromEntries((places.find((place) => same(place.position, spot.position))?.items ?? []).map(({ item, count }) => [item, count]).sort())]));
    const before = held((await world.belongings()).places);
    await stop(child);
    const saved = held((await new World(config, server, new Save(config.world)).belongings()).places);
    const differ = (other: typeof before) => Object.keys(before).filter((name) => !same(before[name], other[name])).map((name) => `${name} has ${JSON.stringify(other[name])}, not ${JSON.stringify(before[name])}`).join("; ").slice(0, 1500);
    say(same(saved, before), "Server off: the save has the same in every block", differ(saved));
    child = await start(home, server, play);
    await play.call("play/find", { scene: values.scene });
    const after = held((await new World(config, server, new Save(config.world)).belongings()).places);
    say(same(after, before), "Server on again: still the same in every block", differ(after));
  } finally {
    await stop(child);
  }
}

try {
  await run();
} finally {
  for (const step of undo.reverse()) await step();
}
if (!values.open) console.log(failed ? `\n${failed} failed` : "\nAll good");
process.exit(failed ? 1 : 0);
