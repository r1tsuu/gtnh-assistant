// A small base in a real GTNH world, on a server and client of its own that live in `.local/dev/`.
//
//   bun run dev                             starts both, and joins. Closing the game stops it all
//                                           Saving the mod's Java puts it into the running game
//   bun run dev --scene full-chests         another place. lv-base is the usual one
//   bun run dev --keep                      the world as you left it, instead of a new one
//   bun run dev --size 1600x900             the size of the game's window
//   bun run playground                      tries the assistant's tools on it, without a client
//   bun run playground --singleplayer       in a client alone, on a singleplayer world
//   bun run playground --client             with one too, to compare sorting with a real click, and check a carried tool, ore veins and biomes on the map
//
// Places are described with builders, in java/dev/gtnhassistant/playground/scenes. Every check runs on each of them.
import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js'
import { $ } from 'bun'
import { openSync } from 'node:fs'
import { cp, mkdir, readdir, rm } from 'node:fs/promises'
import { basename, join } from 'node:path'
import { parseArgs } from 'node:util'
import { type Found, Half } from '../../mcp/src/api.js'
import { biomeAt, type Biomes } from '../../mcp/src/biomes.js'
import { type Claims } from '../../mcp/src/claims.js'
import { type Config, readConfig, root } from '../../mcp/src/config.js'
import { problem, type Tried } from '../../mcp/src/machines.js'
import { readNbt } from '../../mcp/src/nbt.js'
import { shortMap } from '../../mcp/src/planner.js'
import { minedText, Prospector } from '../../mcp/src/prospect.js'
import { Save } from '../../mcp/src/save.js'
import { World } from '../../mcp/src/world.js'
import { game, once, PLAYER, PORT, PORTS, startClient, withLines } from '../game.js'
import { isRunning } from '../games.js'
import { jdk } from '../jdk.js'
import { newest, OUR_JAR } from '../mod.js'

const WORLD = 'GTNHAssistantPlayground'
const MOD = 'gtnh-assistant-playground.jar'
const here = join(root, '.local', 'playground')
const configFile = join(here, 'config.json')

type Spot = {
  name: string
  position: [number, number, number]
  usable: boolean
  chest: boolean
  twin: boolean
}
type Expected = { what: string; tool: string; arguments: Record<string, unknown>; answer: string }
type Scene = {
  center: [number, number]
  radius: number
  spots: Spot[]
  stock: Stock
  expected: Expected[]
  breaks: boolean
}
type Stock = Record<string, number>

const { values } = parseArgs({
  options: {
    dev: { type: 'boolean', default: false },
    keep: { type: 'boolean', default: false },
    client: { type: 'boolean', default: false },
    singleplayer: { type: 'boolean', default: false },
    scene: { type: 'string', default: 'lv-base' },
    moves: { type: 'string', default: '5000' },
    seed: { type: 'string', default: '1' },
    size: { type: 'string', default: '1280x720' },
  },
})
const alone = values.singleplayer
if (alone && values.dev) throw new Error('--singleplayer is only for the checks')
const withClient = values.client || values.dev || alone
const home = await jdk()
const dirs = await game(home, withClient)
/** Where the server half is, and the world it runs. */
const host = alone ? dirs.client : dirs.server
const worldDir = join(host, ...(alone ? ['saves'] : []), WORLD)
for (const dir of [dirs.server, dirs.client])
  if (await isRunning(dir).catch(() => false))
    throw new Error("It's already running. Close that game first, or stop its server")

let failed = 0
const say = (good: boolean, what: string, detail = '') => {
  if (!good) failed++
  console.log(`${good ? '  ok  ' : ' FAIL '} ${what}${detail ? `: ${detail}` : ''}`)
}
const same = (a: unknown, b: unknown) => Bun.deepEquals(a, b)

const copy = join(here, 'mod')
/** Both mods in one, which is how a new build gets into a running game. */
const together = () => newest(join(copy, 'build/libs'))

/** Builds the mod along with the playground's classes, which use its insides. */
async function buildTogether(task: string) {
  await mkdir(copy, { recursive: true })
  await rm(join(copy, 'src'), { recursive: true, force: true })
  for (const name of [
    'src',
    'gradle',
    'gradlew',
    'build.gradle',
    'settings.gradle',
    'gradle.properties',
    'repositories.gradle',
  ])
    await cp(join(root, 'mod', name), join(copy, name), { recursive: true })
  await cp(join(import.meta.dir, 'java'), join(copy, 'src/main/java'), { recursive: true })
  const needs = await Bun.file(join(root, 'mod', 'dependencies.gradle')).text()
  await Bun.write(
    join(copy, 'dependencies.gradle'),
    `${needs}\ndependencies {\n    compileOnly('com.github.GTNewHorizons:ironchest:6.1.13:dev') { transitive = false }\n    compileOnly('org.ow2.asm:asm-commons:9.9')\n}\n`,
  )
  await $`./gradlew ${task} --console=plain --quiet`
    .cwd(copy)
    .env({ ...process.env, JAVA_HOME: home })
    .quiet()
}

/** The real mod, and a second jar with only the playground's own classes. */
async function buildMods() {
  await $`./gradlew build --console=plain --quiet`
    .cwd(join(root, 'mod'))
    .env({ ...process.env, JAVA_HOME: home })
    .quiet()
  await buildTogether('build')
  const classes = join(here, 'classes')
  await rm(classes, { recursive: true, force: true })
  await mkdir(classes, { recursive: true })
  const jar = join(here, MOD)
  await $`${join(home, 'bin', 'jar')} xf ${await together()}`.cwd(classes)
  await rm(jar, { force: true })
  const mine = (await readdir(classes, { recursive: true })).filter((name) =>
    /(playground\/.*|Playground[^/]*)\.class$/.test(name),
  )
  await $`${join(home, 'bin', 'jar')} cf ${jar} ${mine}`.cwd(classes)
}

/** Puts both mods in, and the world's settings. Says whether the world has to be built. */
async function install(): Promise<boolean> {
  const jar = await newest()
  for (const dir of [dirs.server, ...(withClient ? [dirs.client] : [])]) {
    const mods = join(dir, 'mods')
    for (const old of (await readdir(mods)).filter((name) => OUR_JAR.test(name)))
      await rm(join(mods, old))
    for (const [from, name] of [
      [jar, basename(jar)],
      [join(here, MOD), MOD],
    ] as const)
      await cp(from, join(mods, name))
  }
  const properties = Bun.file(join(dirs.server, 'server.properties'))
  await Bun.write(
    properties,
    withLines(await properties.text(), {
      'server-ip': '127.0.0.1',
      'server-port': String(PORT),
      'online-mode': 'false',
      'white-list': 'false',
      'level-name': WORLD,
      'level-type': dirs.land.type,
      'level-seed': String(dirs.land.seed),
      'generator-settings': '',
      'generate-structures': 'true',
      gamemode: '1',
      'force-gamemode': 'true',
      difficulty: '0',
      'spawn-protection': '0',
      'max-tick-time': '-1',
      motd: 'GTNH Assistant playground',
    }),
  )
  // The pack has these off, and many servers turn them on.
  const utilities = Bun.file(join(host, 'serverutilities/serverutilities.cfg'))
  await Bun.write(
    utilities,
    (await utilities.text()).replace(/B:(home|chunk_claiming|autocreate_mp)=false/g, 'B:$1=true'),
  )
  if (values.dev && values.keep && (await Bun.file(join(worldDir, 'level.dat')).exists()))
    return false
  await rm(worldDir, { recursive: true, force: true })
  await cp(dirs.world, worldDir, { recursive: true }).catch((error) => {
    if (error.code !== 'ENOENT') throw error
  })
  return true
}

/** The first time only: all the land, kept as it is for the next worlds. */
async function generate(play: Half) {
  await once(dirs.world, async (part) => {
    let [next, of, told] = [0, 1, -1]
    while (next < of) {
      ;({ next, of } = await play.call<{ next: number; of: number }>('play/generate', {
        radius: dirs.land.radius,
        from: next,
      }))
      const tenth = Math.floor((next / of) * 10)
      if (tenth > told) console.log(`Generating the world, only this once: ${tenth * 10}%`)
      told = tenth
    }
    await cp(worldDir, part, { recursive: true })
  })
}

/** The client takes about as long to start as the server, and only joins once the base is there. */
async function letIn(player: Bun.Subprocess, hands: Half) {
  while (
    player.exitCode === null &&
    !(await hands.call('play/join', { address: `127.0.0.1:${PORT}` }).then(
      () => true,
      () => false,
    ))
  )
    await Bun.sleep(500)
}

/** Whether both halves on the server side are up. */
const isUp = async (server: Half, play: Half) =>
  (await server.call<{ recipes: unknown }>('health').then(
    ({ recipes }) => typeof recipes === 'object',
    () => false,
  )) &&
  (await play.call('play/ready').then(
    () => true,
    () => false,
  ))

/** The world, in a client that's already starting. */
async function openWorld(player: Bun.Subprocess, hands: Half, server: Half, play: Half) {
  let isAsked = false
  for (let i = 0; i < 300; i++) {
    if (player.exitCode !== null)
      throw new Error(`The client stopped. See ${join(here, 'client.log')}`)
    isAsked ||= await hands.call('play/world', { folder: WORLD }).then(
      () => true,
      () => false,
    )
    if (isAsked && (await isUp(server, play))) return
    await Bun.sleep(1000)
  }
  throw new Error(`The world didn't open in 5 minutes. See ${join(here, 'client.log')}`)
}

async function start(server: Half, play: Half) {
  const logFile = join(here, 'server.log')
  const log = openSync(logFile, 'a')
  const child = Bun.spawn(
    [
      join(home, 'bin/java'),
      '-Xms4G',
      '-Xmx4G',
      '-Dfml.readTimeout=180',
      '-Duser.language=en',
      '@java9args.txt',
      '-jar',
      'lwjgl3ify-forgePatches.jar',
      'nogui',
    ],
    {
      cwd: dirs.server,
      // The chat in the game answers from this config too.
      env: { ...process.env, GTNH_ASSISTANT_CONFIG: configFile },
      stdin: 'pipe',
      stdout: log,
      stderr: log,
    },
  )
  for (let i = 0; i < 300; i++) {
    if (child.exitCode !== null)
      throw new Error(`The server stopped while starting. See ${logFile}`)
    if (await isUp(server, play)) return child
    await Bun.sleep(1000)
  }
  child.kill()
  throw new Error(`The server didn't start in 5 minutes. See ${logFile}`)
}

const sources = [join(root, 'mod/src/main'), join(import.meta.dir, 'java')]

/** When each source file was last changed. */
async function changed(): Promise<Map<string, number>> {
  const out = new Map<string, number>()
  for (const dir of sources)
    for (const name of await readdir(dir, { recursive: true })) {
      const file = Bun.file(join(dir, name))
      if (/\.\w+$/.test(name)) out.set(join(dir, name), file.lastModified)
    }
  return out
}

/** Builds what changes, and puts it into the running game, until `over`. */
async function reloading(
  { server, play, client, hands }: { server: Half; play: Half; client: Half; hands: Half },
  over: Promise<unknown>,
) {
  let isOver = false
  void over.then(() => (isOver = true))
  const hot = join(here, 'hot')
  await rm(hot, { recursive: true, force: true })
  console.log("Change the mod's Java while it runs, and it goes into the game when you save")
  let known = await changed()
  while (!isOver) {
    await Promise.race([over, Bun.sleep(400)])
    let now = await changed().catch(() => known)
    const differs = (a: Map<string, number>, b: Map<string, number>) =>
      [...new Set([...a.keys(), ...b.keys()])].filter((path) => a.get(path) !== b.get(path))
    if (isOver || !differs(known, now).length) continue
    // Editors and git write several files in a row.
    for (let next = now; ; now = next) {
      await Bun.sleep(200)
      next = await changed().catch(() => now)
      if (!differs(now, next).length) break
    }
    const files = differs(known, now)
    known = now
    const code = files.filter(
      (path) => path.endsWith('.java') && basename(path) !== 'PlaygroundReload.java',
    )
    const others = files.filter((path) => !code.includes(path))
    if (others.length)
      console.log(`${others.map((path) => basename(path)).join(', ')}: that needs a restart`)
    if (!code.length) continue
    const names = code.map((path) => basename(path)).join(', ')
    const started = performance.now()
    try {
      await buildTogether('reobfJar')
    } catch (error) {
      const text = error instanceof $.ShellError ? error.stderr.toString() : String(error)
      // Gradle says a lot more than what's wrong with the code.
      const wrong = text
        .split('\nFAILURE: ')[0]!
        .replaceAll(`${join(copy, 'src/main/java')}/`, '')
        .trim()
      console.log(
        `${names}: it doesn't build, so the game still has the last one\n${wrong || text}`,
      )
      continue
    }
    // Each half only has its own code, and what's in neither folder is in both.
    const parts = new Set(
      code
        .map((path) => path.split('/gtnhassistant/').at(-1)!)
        .map((path) => (path.includes('/') ? path.split('/')[0]! : 'both')),
    )
    const all = [
      ['server', play, server],
      ['client', hands, client],
    ] as const
    // The scenes are built by the server.
    const halves = all.filter(
      ([name]) =>
        parts.has('both') || parts.has(name) || (name === 'server' && parts.has('playground')),
    )
    const jar = await together()
    const results = await Promise.all(
      halves.map(async ([name, tools, half]) => {
        try {
          const { build } = await tools.call<{ build: number }>('play/reload', {
            jar,
            folder: join(hot, name),
          })
          for (let i = 0; i < 100; i++) {
            const state = await tools
              .call<{ build: number; failure?: string }>('play/reloaded')
              .catch(() => undefined)
            if (state?.failure) return `the ${name} couldn't load it: ${state.failure}`
            if (state?.build === build)
              return await half.call('health').then(
                () => '',
                (error) =>
                  `the ${name} half didn't start: ${error.message}. See ${here}/${name}.log`,
              )
            await Bun.sleep(50)
          }
          return `the ${name} didn't come back. Start it again`
        } catch (error) {
          return `the ${name} didn't take it: ${(error as Error).message}`
        }
      }),
    )
    const bad = results.filter(Boolean)
    console.log(
      bad.length
        ? `${names}: ${bad.join('; ')}`
        : `${names}: in the ${halves.map(([name]) => name).join(' and the ')} after ${((performance.now() - started) / 1000).toFixed(1)} s`,
    )
  }
}

async function stop(child: Bun.Subprocess<'pipe'>) {
  // Ctrl+C reaches it as well, and then it's stopping already.
  try {
    void child.stdin.write('stop\n')
    void child.stdin.flush()
  } catch {}
  await Promise.race([child.exited, Bun.sleep(90_000).then(() => child.kill(9))])
}

/** Each block that holds something else than it should, and each item whose total is off. */
async function checkCounts(
  when: string,
  config: Config,
  server: Half,
  spots: Spot[],
  stock: Stock,
) {
  const world = new World(config, server, new Save(config.world))
  const owned = await world.belongings()
  const wrong = Object.entries(stock)
    .filter(([item, count]) => owned.stock.get(item) !== count)
    .map(([item, count]) => `${item} is ${owned.stock.get(item) ?? 0}, not ${count}`)
  say(
    !wrong.length,
    `${when}: ${Object.keys(stock).length} items add up`,
    wrong.slice(0, 8).join('; '),
  )
  const endless = ['minecraft:bedrock@0', 'minecraft:obsidian@0'].filter((item) =>
    owned.stock.has(item),
  )
  say(!endless.length, `${when}: creative storage counts as nothing`, endless.join(', '))
  const linked = spots
    .filter((spot) => spot.twin)
    .map((spot) => owned.places.find((place) => same(place.position, spot.position)))
  if (linked.length)
    say(
      linked.every((place) => place?.shared && place.items.length),
      `${when}: linked storage is seen, and counted once`,
      linked.some((place) => !place?.items.length) ? JSON.stringify(linked) : '',
    )
  return owned
}

async function checkSorting(play: Half, hands: Half, spots: Spot[], assistant: Client) {
  const rule = (name: string, inverted = false) => ({ name, inverted })
  const nbt = ['enchantment', 'enchantment_book', 'potion', 'gt_circ_config', 'gt_item_damage']
  const mine = await hands.call<{ ItemSortRules: unknown[]; NbtSortRules: unknown[] }>(
    'play/rules',
    {},
  )
  const sets: [string, unknown[], unknown[]][] = [
    ["the player's own rules", mine.ItemSortRules, mine.NbtSortRules],
    ['by color', [rule('color'), rule('display_name')], nbt.map((name) => rule(name))],
    [
      'by name, backwards',
      [rule('display_name', true), rule('nbt_rules', true)],
      nbt.map((name) => rule(name, true)),
    ],
    ['by how many', [rule('count'), rule('ore_dict')], []],
    ['with no rules', [], []],
  ]
  const chests = spots.filter((spot) => spot.usable && spot.chest)
  const slots = async (position: number[]) =>
    (await play.call<{ slots: string[] }>('play/slots', { position })).slots
  const byHand = async (position: number[]) => {
    const { side } = await play.call<{ side: number }>('play/visit', { position })
    await Bun.sleep(200)
    await hands.call('play/open', { position, side })
    // It says no until the chest is open, with the items in it.
    let answer = { sorted: false, screen: '' }
    for (let i = 0; i < 60 && !answer.sorted; i++) {
      await Bun.sleep(50)
      answer = await hands.call('play/sort')
    }
    await Bun.sleep(300)
    await hands.call('play/close')
    if (!answer.sorted) throw new Error(`The client couldn't sort ${position}, on ${answer.screen}`)
    return slots(position)
  }
  const orders = new Set<string>()
  try {
    for (const [name, ItemSortRules, NbtSortRules] of sets) {
      await hands.call('play/rules', { ItemSortRules, NbtSortRules })
      const wrong: string[] = []
      for (const { name: chest, position } of chests) {
        const mess = { position, seed: Bun.hash.crc32(chest) }
        const before = (await play.call<{ slots: string[] }>('play/shuffle', mess)).slots
        const answer = await assistant.callTool({
          name: 'sort_containers',
          arguments: { containers: [position] },
        })
        const text = (answer.content as { text: string }[])[0]!.text
        const sorted = await slots(position)
        if (chest === chests[0]!.name) orders.add(sorted.join())
        if (
          answer.isError ||
          same(sorted, before) ||
          !text.includes("the player's own middle click")
        )
          wrong.push(`${chest}: ${text}`)
        // A player's click right after it, and then one on the same mess.
        else if (!same(await byHand(position), sorted))
          wrong.push(`${chest}: a click after it still changes something`)
        else {
          await play.call('play/shuffle', mess)
          if (!same(await byHand(position), sorted))
            wrong.push(`${chest}: a click alone gives another order`)
        }
      }
      say(
        !wrong.length,
        `Sorting ${name}, ${chests.length} chests, like a real click`,
        wrong.join('; '),
      )
    }
    // Or the rules never got there, and both sides used the same old ones.
    say(
      orders.size === sets.length,
      'Each of those rules gives another order',
      `${orders.size} of ${sets.length}`,
    )
  } finally {
    await hands.call('play/rules', mine)
  }
}

/** Puts veins on the player's map, mines known amounts out of some, and compares that with what the assistant says. */
async function checkVeins(play: Half, client: Half, config: Config, assistant: Client) {
  const ask = async (name: string, args: Record<string, unknown>) =>
    ((await assistant.callTool({ name, arguments: args })).content as { text: string }[])[0]!.text
  const save = new Save(config.world)
  const all = new Prospector(client, save)
  // The game only learns about them once the packet is there.
  const onMap = async (dimension: number, count: number) => {
    for (let i = 0; i < 40; i++) {
      const data = await all.data()
      const veins = data.veins.filter((vein) => vein.dimension === dimension)
      if (veins.length >= count) return { data, veins }
      await Bun.sleep(250)
    }
    throw new Error(`The ${count} veins of dimension ${dimension} never got to the map`)
  }
  const places = [
    ['the overworld', 0, 160],
    ['the Nether', -1, 110],
    ['the End', 1, 110],
  ] as const
  for (const [name, dimension, radius] of places) {
    const { veins: count } = await play.call<{ veins: number }>('play/veins', {
      dimension,
      x: 0,
      z: 0,
      radius,
    })
    const { data, veins } = await onMap(dimension, count)
    const found = await all.study(veins, data)
    const whole = found.filter((vein) => vein.seen > 0.95)
    const fits = whole.filter((vein) => vein.y)
    const clear = fits.filter((vein) => vein.open.inside < 0.02)
    say(
      fits.length > 0 && fits.length >= whole.length * 0.8,
      `Veins in ${name}: ${fits.length} of ${whole.length} are where the seed puts them`,
      whole
        .filter((vein) => !vein.y)
        .map((vein) => `${vein.name} at ${vein.x}, ${vein.z} has ${vein.left} ore`)
        .join('; '),
    )
    const wrong = clear.filter((vein) => vein.mined[1] > 0.05)
    say(
      !wrong.length,
      `Veins in ${name}: ${clear.length} without caves are hardly touched`,
      wrong
        .map((vein) => `${vein.name} at ${vein.x}, ${vein.z}: ${minedText(vein.mined)}`)
        .join('; '),
    )

    // The ones furthest from each other, so that no hole is in two of them.
    const some = clear
      .toSorted((a, b) => b.left - a.left)
      .filter(
        (vein, i, list) =>
          !list.slice(0, i).some((other) => Math.hypot(other.x - vein.x, other.z - vein.z) < 130),
      )
      .slice(0, 2)
    for (const [i, vein] of some.entries()) {
      const { x, z } = vein.sides!
      // Half of the vein's ore, and then a hole with the stone gone too in the other one.
      const stone = i === 1
      const { ores } = await play.call<{ ores: Stock }>('play/dig', {
        dimension,
        from: [x[0], vein.y![0], z[0]],
        to: [Math.floor((x[0] + x[1]) / 2), vein.y![1], z[1]],
        stone,
      })
      const [after] = await all.study([vein], data)
      const off = vein.ores.filter(
        (ore) =>
          Math.abs(
            ore.left -
              (after!.ores.find((each) => each.material === ore.material)?.left ?? 0) -
              (ores[ore.material] ?? 0),
          ) >
          ore.left * 0.03 + 2,
      )
      const truth = 1 - after!.left / vein.left
      const near =
        after!.mined[1] > truth - 0.05 &&
        after!.mined[1] < truth + 0.05 &&
        (stone || after!.mined[0] > truth - 0.05)
      say(
        !off.length && near,
        `Digging half of ${vein.name} in ${name}${stone ? ', with the stone' : ''}: ${minedText(after!.mined)}, really ${Math.round(truth * 100)}%`,
        off.length
          ? `took ${JSON.stringify(ores)}, before ${JSON.stringify(vein.ores)}, after ${JSON.stringify(after!.ores)}`
          : '',
      )
    }
  }

  const { data, veins } = await onMap(0, 1)
  // The client keeps its map for the next run, along with veins of worlds before this one.
  const [vein, other] = veins.filter(({ chunk }) => Math.max(...chunk.map(Math.abs)) < 10) as [
    (typeof veins)[number],
    (typeof veins)[number],
  ]
  await all.mark(veins, false)
  const at = (each: typeof vein) => [each.chunk[0] * 16 + 8, each.chunk[1] * 16 + 8]
  const marked = async () => (await all.data()).veins.filter((each) => each.depleted).map(at)
  await ask('mark_veins', { veins: [at(vein), at(other)], depleted: true, dimension: 0 })
  const both = await marked()
  await ask('mark_veins', { veins: [at(vein)], depleted: false, dimension: 0 })
  const one = await marked()
  // From the client's own file, which has to have it before the game closes.
  const file = (
    await Array.fromAsync(
      new Bun.Glob(`visualprospecting/client/*/${data.world}/DIM0.dat`).scan(dirs.client),
    )
  )[0]
  const { ores } = readNbt(
    Buffer.from(await Bun.file(join(dirs.client, file ?? '')).bytes()),
  ) as unknown as { ores: { chunkX: number[]; chunkZ: number[]; depleted: ArrayLike<number> } }
  const kept = ores.chunkX.flatMap((x, i) =>
    ores.depleted[i] ? [[x * 16 + 8, ores.chunkZ[i]! * 16 + 8]] : [],
  )
  say(
    same(kept, one),
    "The mark is in the client's own file right away",
    same(kept, one) ? '' : JSON.stringify(kept),
  )
  const refused = await ask('mark_veins', {
    veins: [at(other), [100_000, 100_000]],
    depleted: false,
    dimension: 0,
  })
  say(
    both.length === 2 &&
      same(one, [at(other)]) &&
      same(await marked(), one) &&
      refused.includes("hasn't found"),
    "Marking two veins as depleted, taking one mark off, and nothing when one of them isn't there",
    refused,
  )
  const list = await ask('veins', { dimension: 0, near: [0, 0], show: 'all', limit: 5 })
  const depleted = await ask('veins', { dimension: 0, show: 'depleted' })
  const details = await ask('veins', { dimension: 0, vein: at(vein) })
  const ore = data.materials[data.types[vein.type]!.main]!.name
  const where = await ask('worldgen', { ore })
  say(
    /\n[1-9]\d* of the \d+ open ones they've found still ha(?:s|ve) it/.test(where) &&
      where.includes('Overworld (T0)'),
    'Where an ore can be ends with the veins on the map that still have it',
    where.includes("they've found still") ? '' : where.slice(-900),
  )
  await all.mark([other], false)
  say(
    list.split('\n').filter((line) => line.startsWith('[')).length === 5,
    'The list has the five nearest veins',
    list,
  )
  say(
    depleted.startsWith('1 vein, marked as depleted') &&
      depleted.includes(data.types[other.type]!.name),
    'Only the marked one is under depleted',
    depleted,
  )
  say(
    details.includes('ore | left') && details.includes("What it's made of now"),
    "One vein has its ores and what's around them",
    details,
  )
}

/** A chunk this far out, both ways, is in the save, and not on the player's map. */
const UNSEEN = 40

/** The biomes read from the save, against the ones the game has. With a client, also what the tool says about its map. */
async function checkBiomes(play: Half, server: Half, config: Config, assistant?: Client) {
  const { biomes } = await server.call<{ biomes: Biomes }>('biomes')
  const save = new Save(config.world)
  const regions = ['0,0', '-1,0', '0,-1', '-1,-1']
  const truth = async (spots: [number, number][]) =>
    (await play.call<{ biomes: string[] }>('play/biomes', { dimension: 0, spots })).biomes
  const ground = await save.biomes(
    0,
    new Map(regions.map((region) => [region, new Uint8Array(1024).fill(1)])),
  )
  const spots: [number, number][] = []
  // The same ones each time, over all of the land around the middle.
  for (let i = 0; i < 1500; i++) spots.push([((i * 7919) % 601) - 300, ((i * 104729) % 599) - 299])
  const there = spots.filter(([x, z]) => biomeAt(ground, x, z) !== undefined)
  const real = await truth(there)
  const wrong = there.flatMap(([x, z], i) =>
    biomes[biomeAt(ground, x, z)!]?.name === real[i]
      ? []
      : [`${x}, ${z} is ${real[i]}, not ${biomes[biomeAt(ground, x, z)!]?.name}`],
  )
  say(
    !wrong.length && there.length > 1000,
    `Biomes in the save: ${there.length} spots are what the game says, ${new Set(real).size} kinds`,
    wrong.slice(0, 5).join('; '),
  )
  if (!assistant) return
  const ask = async (name: string, args: Record<string, unknown>) =>
    ((await assistant.callTool({ name, arguments: args })).content as { text: string }[])[0]!.text
  // JourneyMap writes its tiles every now and then.
  let list = ''
  for (let i = 0; i < 40 && !/^\d+ biomes/.test(list); i++) {
    if (i) await Bun.sleep(3000)
    list = await ask('biomes', { dimension: 0 })
  }
  const rows = list.split('\n').flatMap((line) => {
    const [, name, x, z] = /^(.+?) \| [\d,]+ \| .* at (-?\d+), (-?\d+)$/.exec(line) ?? []
    return name ? [{ name, at: [Number(x), Number(z)] as [number, number] }] : []
  })
  const names = await truth(rows.map(({ at }) => at))
  say(
    rows.length > 0 && rows.every(({ name }, i) => name === names[i]),
    `Biomes on the player's map: the nearest spot of all ${rows.length} is right`,
    rows.length
      ? rows
          .filter(({ name }, i) => name !== names[i])
          .map(({ name, at }, i) => `${name} at ${at} is ${names[i]}`)
          .join('; ')
      : list,
  )
  const [nearest] = rows
  const one = nearest && (await ask('biomes', { dimension: 0, position: nearest.at }))
  const search = nearest && (await ask('biomes', { dimension: 0, name: nearest.name }))
  say(
    !!one?.startsWith(`${nearest!.name} (biome `) && !!search?.includes(`${nearest!.name}: `),
    'One place, and one biome by its name',
    `${one}\n${search}`.slice(0, one?.startsWith(nearest!.name) ? 0 : 900),
  )
  const [x, z] = [UNSEEN * 16 + 8, UNSEEN * 16 + 8]
  const generated =
    biomeAt(
      await save.biomes(0, new Map([[`${x >> 9},${z >> 9}`, new Uint8Array(1024).fill(1)]])),
      x,
      z,
    ) !== undefined
  const far = await ask('biomes', { dimension: 0, position: [x, z] })
  const secret = generated && far.includes("isn't on the player's map")
  say(
    secret,
    "Land that's generated but not on the map stays a secret",
    secret ? '' : generated ? far : "That land isn't in the save, so this checked nothing",
  )
  const picture = await ask('draw_map', { layer: 'biomes', show: ['bases', 'player'] })
  say(
    /^Saved to [^]*Biomes on it: /.test(picture),
    'The map with biomes is drawn',
    picture.split('\n')[0]!.replace('Saved to ', ''),
  )
}

/** The numbers the assistant gives for Tinkers' tools, against tools made and changed in a real Tool Forge. */
async function checkForge(play: Half) {
  const counts: Record<string, number> = {}
  const wrong: string[] = []
  for (let part = 0; part < 4; part++) {
    const done = await play.call<{ counts: Record<string, number>; wrong: string[] }>(
      'play/forge',
      { seed: Number(values.seed) * 100 + part, count: 500 },
    )
    for (const [what, count] of Object.entries(done.counts))
      counts[what] = (counts[what] ?? 0) + count
    wrong.push(...done.wrong)
  }
  say(
    !wrong.length,
    `Tinkers' tools are what the Tool Forge makes: ${Object.entries(counts)
      .map(([what, count]) => `${count} ${what}`)
      .join(', ')}`,
    wrong.slice(0, 2).join('; ').slice(0, 2000),
  )
}

const block = (id: number) => `gregtech:gt.blockmachines@${id}`
const metal = (id: number) => `gregtech:gt.metaitem.01@${id}`
const [LV_INPUT_BUS, LV_INPUT_HATCH] = [{ item: block(71) }, { item: block(51), count: 2 }]
const energy = (id: number, count = 1) => ({ item: block(id), count })
/** One of each kind: overclocks, coils, layers, steam, one that gets faster as it runs, and single blocks. */
const RUNS: {
  what: string
  make: string
  map: string
  from: string
  after?: number
  machine: Record<string, unknown>
}[] = [
  {
    what: 'a blast furnace on MV',
    make: metal(11305),
    map: 'blastfurnace',
    from: metal(2304),
    machine: { machine: block(1000), hatches: [energy(42), LV_INPUT_BUS, LV_INPUT_HATCH] },
  },
  {
    what: 'one on 2 HV hatches with HSS-G coils',
    make: metal(11305),
    map: 'blastfurnace',
    from: metal(2304),
    machine: {
      machine: block(1000),
      hatches: [energy(43, 2), LV_INPUT_BUS, LV_INPUT_HATCH],
      blocks: ['gregtech:gt.blockcasings5@5'],
    },
  },
  {
    what: 'a large chemical reactor',
    make: 'fluid:molten.plastic',
    map: 'largechemicalreactor',
    from: 'fluid:oxygen',
    machine: { machine: block(1169), hatches: [energy(44), LV_INPUT_BUS, LV_INPUT_HATCH] },
  },
  {
    what: 'a distillation tower',
    make: 'fluid:liquid_naphtha',
    map: 'distillationtower',
    from: '',
    machine: { machine: block(1126), hatches: [energy(44), LV_INPUT_HATCH] },
  },
  {
    what: 'an industrial centrifuge up to speed',
    make: metal(2057),
    map: 'multicentrifuge',
    from: 'gregtech:gt.metaitem.01@3057',
    after: 1100,
    machine: { machine: block(15512), hatches: [energy(44, 2), LV_INPUT_BUS] },
  },
  {
    what: 'a steam grinder',
    make: metal(5032),
    map: 'macerator',
    from: '',
    machine: { machine: block(31041) },
  },
  {
    what: 'an MV bending machine',
    make: metal(17305),
    map: 'metalbender',
    from: metal(11305),
    machine: { machine: block(222) },
  },
]

/** An engine with a boost, a turbine, a boiler and a single block. */
const GENERATORS: { what: string; after: number; trial: Record<string, unknown> }[] = [
  {
    what: 'a combustion engine with oxygen',
    after: 2200,
    trial: {
      machine: block(15533),
      burns: { item: 'fluid:nitrofuel' },
      with: [{ item: 'fluid:oxygen' }],
    },
  },
  {
    what: 'a large steam turbine',
    after: 1200,
    trial: {
      machine: block(15524),
      burns: { item: 'fluid:steam' },
      rotor: { size: 'large', material: 'Titanium' },
    },
  },
  {
    what: 'a large bronze boiler',
    after: 800,
    trial: { machine: block(15529), burns: { item: 'minecraft:coal@0' } },
  },
  {
    what: 'an LV combustion generator',
    after: 200,
    trial: { machine: block(1110), burns: { item: 'fluid:nitrofuel' } },
  },
]

async function recipeFor(
  server: Half,
  { what, make, map, from }: (typeof RUNS)[number],
): Promise<string> {
  const { found } = await server.call<Found>('recipes/query', {
    items: [make],
    direction: 'make',
    limit: 5000,
  })
  const recipe = found[make]!.recipes.find(
    (each) =>
      shortMap(each.map) === map &&
      (!from || each.inputs.some((input) => input.options.includes(from))),
  )
  if (!recipe) throw new Error(`There's no ${map} recipe for ${what}`)
  return recipe.id
}

/** The machines that try_machine tried, drawn by the client. It has to have each hatch that was tested. */
async function checkModels(server: Half, client: Half) {
  const wrong: string[] = []
  const all = [
    ...(await Promise.all(
      RUNS.map(async (run) => ({
        what: run.what,
        trial: { recipe: await recipeFor(server, run), ...run.machine },
      })),
    )),
    ...GENERATORS,
  ]
  for (const { what, trial } of all) {
    const {
      model,
      hatches = {},
      machine,
      blocks: tiered = [],
    } = await server.call<Tried>('recipes/try', { ...trial, model: true })
    const { blocks, images } = await client.call<{
      blocks: Record<string, number>
      images: unknown[]
    }>('multiblock', { structure: model, pixels: 16 })
    // Frame boxes come in a material, so a plain one is a mistake.
    if (
      images.length !== 1 ||
      !blocks[machine] ||
      blocks['gregtech:gt.blockframes@0'] ||
      tiered.some((block) => !blocks[block]) ||
      !Object.entries(hatches).every(([hatch, count]) => blocks[hatch] === count)
    )
      wrong.push(`${what} has ${JSON.stringify(blocks)}, not ${JSON.stringify(hatches)}`)
  }
  say(
    !wrong.length,
    `The client draws those ${all.length} machines with every hatch and coil that was tested`,
    wrong.join('; '),
  )
}

/** What try_machine says about machines, against the same ones built in the world. They run while everything else is tried. */
async function buildRuns(server: Half, play: Half) {
  for (const [i, run] of RUNS.entries()) {
    const { what, after, machine } = run
    const built = await play.call<Tried & { error?: string }>('play/rates/build', {
      trial: { recipe: await recipeFor(server, run), ...machine },
      to: [-90 + 30 * i, 150, -90],
      ...(after && { after }),
    })
    if (!built.ticks) throw new Error(`${what}: ${built.error ?? problem(built)}`)
  }
  for (const [i, { what, after, trial }] of GENERATORS.entries()) {
    const built = await play.call<Tried>('play/rates/build', {
      trial,
      to: [-90 + 30 * i, 150, -50],
      after,
    })
    if (!built.ticks) throw new Error(`${what}: ${problem(built)}`)
  }
}

async function checkRuns(play: Half) {
  type Run = {
    trial: Tried
    done: boolean
    ticks?: number
    power?: number
    uses?: Record<string, number>
    makes?: Record<string, number>
    at: string
    result?: string
  }
  let all: Run[] = []
  for (let i = 0; i < 200; i++) {
    ;({ all } = await play.call<{ all: Run[] }>('play/rates'))
    if (all.every(({ done }) => done)) break
    await Bun.sleep(1000)
  }
  await play.call('play/rates', { clear: true })
  const near = (a = 0, b = 0) => Math.abs(a - b) <= Math.max(0.01, Math.abs(b) * 0.001)
  const wrong = all
    .slice(0, RUNS.length)
    .flatMap(({ trial, ticks, power, uses = {}, at, result }, i) => {
      const said = trial.uses ?? {}
      const good =
        near(ticks, trial.ticks) &&
        near(power, trial.eut ?? trial.steam) &&
        [...new Set([...Object.keys(uses), ...Object.keys(said)])].every((item) =>
          near(uses[item], said[item]),
        )
      return good
        ? []
        : [
            `${RUNS[i]!.what} takes ${ticks} ticks, ${power} a tick and ${JSON.stringify(uses)}, not ${trial.ticks}, ${trial.eut ?? trial.steam} and ${JSON.stringify(said)} (${at}, ${result})`,
          ]
    })
  say(
    all.length === RUNS.length + GENERATORS.length && !wrong.length,
    `${RUNS.length} machines run just as try_machine says: ${RUNS.map(({ what }) => what).join(', ')}`,
    wrong.join('; '),
  )

  // A minute's worth of them, so one item more or less is that much in a second.
  const close = (a = 0, b = 0) => Math.abs(a - b) <= Math.max(0.04, Math.abs(b) * 0.002)
  const alike = (real: Record<string, number> = {}, said: Record<string, number> = {}) =>
    [...new Set([...Object.keys(real), ...Object.keys(said)])].every((item) =>
      close(real[item], said[item]),
    )
  const off = all.slice(RUNS.length).flatMap(({ trial, power, uses, makes, at, result }, i) => {
    if (close(power, trial.generates) && alike(uses, trial.uses) && alike(makes, trial.makes))
      return []
    return [
      `${GENERATORS[i]!.what} makes ${power} EU/t and ${JSON.stringify(makes)} on ${JSON.stringify(uses)}, not ${trial.generates} and ${JSON.stringify(trial.makes)} on ${JSON.stringify(trial.uses)} (${at}, ${result})`,
    ]
  })
  say(
    !off.length,
    `${GENERATORS.length} generators do too: ${GENERATORS.map(({ what }) => what).join(', ')}`,
    off.join('; '),
  )
}

/** A tool the player carries, which has to stay as it is whatever the assistant tries. */
async function checkCarried(play: Half, assistant: Client) {
  const ask = async (args: Record<string, unknown>) =>
    (
      (await assistant.callTool({ name: 'tinker_tools', arguments: args })).content as {
        text: string
      }[]
    )[0]!.text
  const { stack: before } = await play.call<{ stack: string }>('play/tool', { slot: 4, give: true })
  const list = await ask({})
  const advice = await ask({ tool: 'slot:4', goal: 'speed' })
  const exact = await ask({ tool: 'slot:4', parts: { head: 'steel' }, add: ['Redstone'] })
  const { stack: after } = await play.call<{ stack: string }>('play/tool', { slot: 4, give: false })
  say(
    /\[slot:4\] Iron Pickaxe .*, carried/.test(list) &&
      advice.includes('Steel Pickaxe Head as the head') &&
      /With Steel Pickaxe Head[^]*\+ 50 Redstone[^]*In the end: speed 11/.test(exact),
    'It reads a tool the player carries, and says what to change',
    `${list}\n${advice}\n${exact}`.slice(0, before === after ? 0 : 3000) ||
      (exact.includes('In the end: speed 11') ? '' : exact),
  )
  say(
    before === after,
    'That tool is still the same',
    before === after ? '' : `${before} -> ${after}`,
  )
}

/** Homes and loaded chunks, as a player who isn't online. Leaves four chunks loaded, for after the restart. */
async function checkClaims(play: Half, server: Half, config: Config, [x, z]: [number, number]) {
  const name = 'Settler'
  await play.call('play/settle', { name, home: [x, 70, z] })
  await play.call('play/settle', { name: 'Neighbor', home: [x, 70, z] })
  const tell = (good: boolean, what: string, detail: string) => say(good, what, good ? '' : detail)
  const now = (player = name) => server.call<Claims>('claims', { player })
  const settled = join(here, 'settler.json')
  await Bun.write(settled, JSON.stringify({ ...config, player: { name } }))
  const assistant = new Client({ name: 'settler', version: '1' })
  await assistant.connect(
    new StdioClientTransport({
      command: 'bun',
      args: [join(root, 'mcp/src/main.ts')],
      env: { ...(process.env as Record<string, string>), GTNH_ASSISTANT_CONFIG: settled },
    }),
  )
  const ask = async (tool: string, args: Record<string, unknown> = {}) =>
    ((await assistant.callTool({ name: tool, arguments: args })).content as { text: string }[])[0]!
      .text
  try {
    const listed = await ask('homes', { near: [x, z], dimension: 0 })
    const deleted = await ask('set_home', { home: 'Mine', action: 'delete' })
    const gone = (await now()).homes.length
    const restored = await ask('set_home', { home: 'mine', action: 'restore' })
    const away = await ask('set_home', { home: 'other', action: 'set' })
    const { homes } = await now()
    tell(
      listed.includes(`mine | ${x}, 70, ${z} | 0 blocks away`) &&
        deleted.startsWith('Deleted mine') &&
        !gone &&
        restored.startsWith('mine is back') &&
        same(homes, [{ name: 'mine', position: [x, 70, z], dimension: 0 }]) &&
        /can't have more|isn't online/.test(away),
      "Homes are listed, deleted and put back, and none is set for someone who's away",
      [listed, deleted, `${gone} left`, restored, away].join('; '),
    )

    const corner: [number, number] = [(x >> 4) * 16, (z >> 4) * 16]
    const to = [corner[0] + 31, corner[1] + 31]
    const loaded = await ask('load_chunks', { from: corner, to, dimension: 0, load: true })
    const four = await now()
    tell(
      /^Now kept loaded: .*\(4 chunks\)/.test(loaded) &&
        four.chunks?.length === 4 &&
        four.chunks.every((chunk) => chunk.loaded && chunk.running),
      'Four chunks are claimed, and the game keeps them loaded',
      `${loaded}; ${JSON.stringify(four.chunks)}`,
    )
    const machines = await ask('loaded_chunks')
    tell(
      /Kept loaded: 4 of \d+ chunks/.test(machines) &&
        /machines in the bases (?:are (?:in|outside)|aren't, but stand around the world's spawn)/.test(
          machines,
        ),
      "It knows which machines stop when nobody's near",
      machines.slice(0, 600),
    )

    // 60 more than the 4, all of it land that's there, and the pack lets a player have 50.
    const many = await ask('load_chunks', {
      from: [corner[0] - 64, corner[1] - 64],
      to: [corner[0] + 63, corner[1] + 63],
      dimension: 0,
      load: true,
    })
    const far = await ask('load_chunks', { from: [4_000_000, 4_000_000], dimension: 0, load: true })
    const theirs = await server.call<{ changed: unknown[]; refused: Record<string, unknown[]> }>(
      'claims/load',
      { player: 'Neighbor', dimension: 0, load: false, chunks: [[corner[0] >> 4, corner[1] >> 4]] },
    )
    tell(
      same(await now(), four) &&
        far.includes('not generated yet') &&
        /^That's 60 more loaded chunks, .* Nothing was changed$/.test(many) &&
        theirs.refused["another team's"]?.length === 1,
      "Too many chunks, land nobody has been to and another team's chunks are left alone",
      `${many}; ${far}; ${JSON.stringify(theirs)}`,
    )

    const stopped = await ask('load_chunks', { from: corner, dimension: 0, load: false })
    const three = await now()
    await ask('load_chunks', { from: corner, dimension: 0, load: true })
    tell(
      stopped.startsWith('No longer kept loaded') &&
        three.chunks!.length === 4 &&
        three.chunks!.filter((chunk) => chunk.running).length === 3 &&
        same(sorted(await now()), sorted(four)),
      'One stops being kept loaded, stays claimed, and can go back',
      stopped,
    )
  } finally {
    await assistant.close()
  }
  return async () => {
    // Chunks are kept again a moment after the start.
    for (let i = 0; i < 20 && !(await now()).chunks?.every((chunk) => chunk.running); i++)
      await Bun.sleep(500)
    const after = await now()
    tell(
      after.homes.length === 1 &&
        after.chunks?.length === 4 &&
        after.chunks.every((chunk) => chunk.loaded && chunk.running),
      'Server on again: the home and the loaded chunks are still there',
      JSON.stringify(after),
    )
  }
}

/** Land nobody has been to: it's made with all that belongs on it, only once, and let go of again. */
async function checkExplore(play: Half, server: Half, isNew: boolean) {
  type Land = { chunks: { at: [number, number]; made: boolean; parts: number; data: string }[] }
  const [x, z] = [UNSEEN + 40, UNSEEN + 40]
  const chunks = [
    [x, z],
    [x + 1, z],
    [x, z + 1],
    [x + 1, z + 1],
  ]
  const once = await server.call<Land>('explore', { dimension: 0, chunks }, 120)
  const again = await server.call<Land>('explore', { dimension: 0, chunks }, 120)
  const { biomes } = await play.call<{ biomes: string[] }>('play/biomes', {
    dimension: 0,
    spots: [[x * 16, z * 16]],
  })
  // The parts are a bit for each 16 blocks of height that has something in it, and the ground is in the lowest.
  const whole = (land: Land) =>
    same(
      land.chunks.map(({ at }) => at),
      chunks,
    ) && land.chunks.every(({ parts, data }) => (parts & 7) === 7 && data.length > 1000)
  const good =
    whole(once) &&
    whole(again) &&
    again.chunks.every(({ made }) => !made) &&
    (!isNew || once.chunks.every(({ made }) => made)) &&
    !!biomes[0]
  say(
    good,
    'New land is generated once, and comes back the same way after',
    good
      ? ''
      : JSON.stringify(
          [once, again].map((land) =>
            land.chunks.map(({ at, made, parts, data }) => [at, made, parts, data.length]),
          ),
        ),
  )
  const roof = await server.call('explore', { dimension: -1, chunks: [[0, 0]] }, 120).then(
    () => 'no refusal',
    (error: Error) => error.message,
  )
  const many = await server
    .call(
      'explore',
      { dimension: 0, chunks: Array.from({ length: 65 }, (_, i) => [x + i, z]) },
      120,
    )
    .then(
      () => 'no refusal',
      (error: Error) => error.message,
    )
  const refused = roof.includes('has a roof') && many.includes('At most 64')
  say(
    refused,
    'The Nether and too many chunks at once are refused',
    refused ? '' : `${roof}; ${many}`,
  )
}
const sorted = ({ chunks = [] }: Claims) => chunks.map((chunk) => JSON.stringify(chunk)).sort()

/** What only happens when the client runs the world. */
async function checkAlone(
  config: Config,
  server: Half,
  hands: Half,
  player: Bun.Subprocess,
  close: () => Promise<unknown>,
) {
  // The chat's questions bring the ID along.
  const { uuid } = await server.call<{ uuid: string }>('player', { name: PLAYER })
  const world = new World(
    { ...config, player: { name: PLAYER, uuid } },
    server,
    new Save(config.world),
  )
  await hands.call('play/pause', { on: true })
  // The world stops a few ticks after the menu opens, and is saved then.
  await Bun.sleep(1000)
  const started = performance.now()
  const refused = await server.call('player', { name: PLAYER }).then(
    () => 'no refusal',
    (error: Error) => error.message,
  )
  const seconds = (performance.now() - started) / 1000
  const [offline, { places, player: saved }] = [await world.notLive(), await world.belongings()]
  await hands.call('play/pause', { on: false })
  await Bun.sleep(1000)
  const live = await world.player()
  const good =
    refused.includes('paused') &&
    seconds < 5 &&
    !!offline?.includes('paused') &&
    places.length > 0 &&
    places.every((place) => !place.live) &&
    saved?.live === false &&
    live.live
  say(
    good,
    'A paused game says so at once, and the save has everything',
    good
      ? ''
      : `${refused} after ${seconds} s; ${offline}; ${places.length} places; ${JSON.stringify([saved?.live, live.live])}`,
  )

  await close()
  const gone = await server.call('health').then(
    () => 'still there',
    (error: Error) => error.message,
  )
  // As a server on the same computer would.
  const other = Bun.serve({
    hostname: '127.0.0.1',
    port: PORTS.server,
    fetch: () => new Response('', { status: 401 }),
  })
  try {
    await hands.call('play/world', { folder: WORLD })
    let port = 0
    for (let i = 0; i < 120 && !port && player.exitCode === null; i++) {
      await Bun.sleep(1000)
      const log = await Bun.file(join(here, 'client.log')).text()
      const last = log
        .match(/The server half is on 127\.0\.0\.1:(\d+)/g)
        ?.at(-1)
        ?.split(':')[1]
      if (last !== String(PORTS.server)) port = Number(last)
    }
    const health = await new Half('server', dirs.client, port).call<{ world: string }>('health')
    const right = gone.includes("isn't running") && health.world === worldDir
    say(
      right,
      'The server half goes with its world, and finds a free port when its own is taken',
      right ? '' : `${gone}; ${JSON.stringify(health)}`,
    )
  } finally {
    await other.stop(true)
  }
}

async function run() {
  await mkdir(here, { recursive: true })
  console.log('Building the mods')
  await buildMods()
  const isNew = await install()
  const written = {
    server: { dir: host, port: PORTS.server },
    ...(withClient && {
      client: { dir: dirs.client, port: PORTS.client },
      player: { name: PLAYER },
    }),
  }
  await Bun.write(configFile, JSON.stringify(written, null, 2))
  const server = new Half('server', host, PORTS.server)
  const play = new Half('server', host, 25592)
  const hands = new Half('client', dirs.client, 25593)

  console.log(
    alone
      ? 'Starting the client'
      : withClient
        ? 'Starting the server and the client'
        : 'Starting the server',
  )
  for (const name of ['server.log', 'client.log']) await rm(join(here, name), { force: true })
  // Both take a while, so neither waits for the other.
  const player = withClient
    ? await startClient(home, dirs, openSync(join(here, 'client.log'), 'a'), values.size)
    : undefined
  let child: Awaited<ReturnType<typeof start>> | undefined
  try {
    const up = async () => {
      if (alone) await openWorld(player!, hands, server, play)
      else child = await start(server, play)
    }
    const down = () => (alone ? hands.call('play/leave', {}, 120) : stop(child!))
    await up()
    if (isNew) await generate(play)
    // One more chunk, far from where the player gets to see. The last one in a square of that radius is its corner.
    if (isNew && withClient)
      await play.call('play/generate', { radius: UNSEEN, from: (UNSEEN * 2 + 1) ** 2 - 1 })
    const { spots, stock, expected, breaks, center, radius } = await play.call<Scene>(
      isNew ? 'play/build' : 'play/find',
      { scene: values.scene },
    )
    await Bun.write(
      configFile,
      JSON.stringify(
        {
          ...written,
          bases: [
            { name: values.scene, dimension: 0, center, radius, ...(alone && { world: WORLD }) },
          ],
        },
        null,
        2,
      ),
    )
    const config = await readConfig(configFile)
    if (player && !alone) void letIn(player, hands)
    if (values.dev) {
      console.log(
        `The server is up on 127.0.0.1:${PORT}, and the client joins by itself. Close the game or press Ctrl+C to stop both.\nLogs are in ${here}`,
      )
      const over = Promise.race([
        player!.exited,
        child!.exited,
        new Promise((done) => process.once('SIGINT', done)),
      ])
      await reloading(
        { server, play, client: new Half('client', dirs.client, PORTS.client), hands },
        over,
      )
      console.log('Stopping')
      return
    }

    await checkCounts('Live', config, server, spots, stock)
    const running = await buildRuns(server, play).then(
      () => true,
      (error: Error) => say(false, 'Machines at work', error.message),
    )
    const assistant = new Client({ name: 'playground', version: '1' })
    await assistant.connect(
      new StdioClientTransport({
        command: 'bun',
        args: [join(root, 'mcp/src/main.ts')],
        env: { ...(process.env as Record<string, string>), GTNH_ASSISTANT_CONFIG: configFile },
      }),
    )
    for (const { what, tool, arguments: args, answer } of expected) {
      const ask = async () =>
        (
          (await assistant.callTool({ name: tool, arguments: args })).content as { text: string }[]
        )[0]!.text
      const right = new RegExp(answer)
      let text = await ask()
      // Multiblocks take five seconds to check their structure, and then some to start.
      for (
        let more = 0;
        ['machines', 'watch'].includes(tool) && !right.test(text) && more < 20;
        more++
      ) {
        await Bun.sleep(1000)
        text = await ask()
      }
      const good = right.test(text)
      say(good, what, good ? '' : text.slice(-600))
    }

    if (!withClient)
      await checkBiomes(play, server, config).catch((error: Error) =>
        say(false, 'Biomes', error.message),
      )
    await checkForge(play).catch((error: Error) => say(false, "Tinkers' tools", error.message))

    const totals = { moved: 0, refused: 0, sorted: 0, items: 0 }
    const why: Record<string, number> = {}
    try {
      for (let done = 0; done < Number(values.moves); done += 250) {
        const part = await play.call<typeof totals & { why: Record<string, number> }>('play/fuzz', {
          seed: Number(values.seed) * 1000 + done,
          count: 250,
        })
        for (const key of ['moved', 'refused', 'sorted', 'items'] as const) totals[key] += part[key]
        for (const [reason, count] of Object.entries(part.why))
          why[reason] = (why[reason] ?? 0) + count
      }
      say(
        totals.moved > Number(values.moves) / 5,
        `${totals.moved} random moves of ${totals.items} items, and ${totals.sorted} sorts. Nothing lost, copied or misplaced`,
      )
      say(totals.refused > 0, `${totals.refused} moves refused, and none of those changed anything`)
      await Bun.write(join(here, 'refusals.json'), JSON.stringify(why, null, 2))
    } catch (error) {
      say(false, 'Random moves', (error as Error).message)
    }
    if (breaks) {
      try {
        const { broke } = await play.call<{ broke: number }>('play/break')
        say(
          broke >= 6,
          `Storage that breaks in the middle of a move, ${broke} ways. All of it was put back`,
        )
      } catch (error) {
        say(false, 'Storage that breaks in the middle of a move', (error as Error).message)
      }
    }

    if (running)
      await checkRuns(play).catch((error: Error) => say(false, 'Machines at work', error.message))

    await checkExplore(play, server, isNew).catch((error: Error) =>
      say(false, 'New land', error.message),
    )
    const claimsAfter = await checkClaims(play, server, config, center).catch((error: Error) =>
      say(false, 'Homes and loaded chunks', error.message),
    )

    if (withClient) {
      let joined = false
      for (let i = 0; i < 300 && !joined; i++) {
        joined = await server
          .call<{ players: string[] }>('health')
          .then(({ players }) => players.length === 1)
        if (!joined) await Bun.sleep(1000)
      }
      if (joined) {
        await Bun.sleep(9000)
        await checkSorting(play, hands, spots, assistant).catch((error: Error) =>
          say(false, 'Sorting', error.message),
        )
        await checkCarried(play, assistant).catch((error: Error) =>
          say(false, 'A carried tool', error.message),
        )
        await checkBiomes(play, server, config, assistant).catch((error: Error) =>
          say(false, 'Biomes', error.message),
        )
        await checkModels(server, new Half('client', dirs.client, PORTS.client)).catch(
          (error: Error) => say(false, 'Models of machines', error.message),
        )
        await checkVeins(
          play,
          new Half('client', dirs.client, PORTS.client),
          config,
          assistant,
        ).catch((error: Error) => say(false, 'Veins', error.message))
      } else
        say(false, `Sorting: the client didn't join in 5 minutes. See ${join(here, 'client.log')}`)
    } else
      console.log(
        "  --   Sorting like a real click, a carried tool, ore veins and biomes on the map weren't checked. Add --client for that",
      )
    await assistant.close()

    const world = new World(config, server, new Save(config.world))
    const held = (places: Awaited<ReturnType<World['belongings']>>['places']) =>
      Object.fromEntries(
        spots.map((spot) => [
          spot.name,
          Object.fromEntries(
            (places.find((place) => same(place.position, spot.position))?.items ?? [])
              .toSorted((a, b) => (a.item < b.item ? -1 : 1))
              .map(({ item, count }) => [item, count]),
          ),
        ]),
      )
    const before = held((await world.belongings()).places)
    await down()
    const saved = held(
      (await new World(config, server, new Save(config.world)).belongings()).places,
    )
    const differ = (other: typeof before) =>
      Object.keys(before)
        .filter((name) => !same(before[name], other[name]))
        .map(
          (name) =>
            `${name} has ${JSON.stringify(other[name])}, not ${JSON.stringify(before[name])}`,
        )
        .join('; ')
        .slice(0, 1500)
    say(
      same(saved, before),
      `${alone ? 'World closed' : 'Server off'}: the save has the same in every block`,
      differ(saved),
    )
    await up()
    await play.call('play/find', { scene: values.scene })
    const after = held(
      (await new World(config, server, new Save(config.world)).belongings()).places,
    )
    say(
      same(after, before),
      `${alone ? 'World open' : 'Server on'} again: still the same in every block`,
      differ(after),
    )
    await claimsAfter?.()
    if (alone)
      await checkAlone(config, server, hands, player!, down).catch((error: Error) =>
        say(false, 'Singleplayer', error.message),
      )
  } finally {
    player?.kill()
    if (child) await stop(child)
  }
}

await run()
if (!values.dev) console.log(failed ? `\n${failed} failed` : '\nAll good')
process.exit(failed ? 1 : 0)
