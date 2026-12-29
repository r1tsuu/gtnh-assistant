// A small base in a real GTNH world, on a server and client of its own that live in `.local/dev/`.
//
//   bun run dev                             starts both, and joins. Closing the game stops it all
//                                           Saving the mod's Java puts it into the running game
//   bun run dev --scene full-chests         another place. lv-base is the usual one
//   bun run dev --keep                      the world as you left it, instead of a new one
//   bun run dev --size 1600x900             the size of the game's window
//
// Places are described with builders, in java/dev/gtnhassistant/playground/scenes.
import { $ } from 'bun'
import { openSync } from 'node:fs'
import { cp, mkdir, readdir, rm } from 'node:fs/promises'
import { basename, join } from 'node:path'
import { parseArgs } from 'node:util'
import { Half } from '../../mcp/src/api.js'
import { root } from '../../mcp/src/config.js'
import { game, once, PLAYER, PORT, PORTS, startClient, withLines } from '../game.js'
import { isRunning } from '../games.js'
import { jdk } from '../jdk.js'
import { newest, OUR_JAR } from '../mod.js'

const WORLD = 'GTNHAssistantPlayground'
const MOD = 'gtnh-assistant-playground.jar'
const here = join(root, '.local', 'playground')
const configFile = join(here, 'config.json')

const { values } = parseArgs({
  options: {
    keep: { type: 'boolean', default: false },
    scene: { type: 'string', default: 'lv-base' },
    size: { type: 'string', default: '1280x720' },
  },
})
const home = await jdk()
const dirs = await game(home)
const worldDir = join(dirs.server, WORLD)
for (const dir of [dirs.server, dirs.client])
  if (await isRunning(dir).catch(() => false))
    throw new Error("It's already running. Close that game first, or stop its server")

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
    `${needs}\ndependencies {\n    compileOnly('org.ow2.asm:asm-commons:9.9')\n}\n`,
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
  for (const dir of [dirs.server, dirs.client]) {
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
  const utilities = Bun.file(join(dirs.server, 'serverutilities/serverutilities.cfg'))
  await Bun.write(
    utilities,
    (await utilities.text()).replace(/B:(home|chunk_claiming|autocreate_mp)=false/g, 'B:$1=true'),
  )
  if (values.keep && (await Bun.file(join(worldDir, 'level.dat')).exists())) return false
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

await mkdir(here, { recursive: true })
console.log('Building the mods')
await buildMods()
const isNew = await install()
const config = {
  server: { dir: dirs.server, port: PORTS.server },
  client: { dir: dirs.client, port: PORTS.client },
  player: { name: PLAYER },
}
await Bun.write(configFile, JSON.stringify(config, null, 2))
const server = new Half('server', dirs.server, PORTS.server)
const play = new Half('server', dirs.server, 25592)
const client = new Half('client', dirs.client, PORTS.client)
const hands = new Half('client', dirs.client, 25593)

console.log('Starting the server and the client')
for (const name of ['server.log', 'client.log']) await rm(join(here, name), { force: true })
// Both take a while, so neither waits for the other.
const player = await startClient(home, dirs, openSync(join(here, 'client.log'), 'a'), values.size)
let child: Awaited<ReturnType<typeof start>> | undefined
try {
  child = await start(server, play)
  if (isNew) await generate(play)
  const { center, radius } = await play.call<{ center: [number, number]; radius: number }>(
    isNew ? 'play/build' : 'play/find',
    { scene: values.scene },
  )
  const bases = [{ name: values.scene, dimension: 0, center, radius }]
  await Bun.write(configFile, JSON.stringify({ ...config, bases }, null, 2))
  void letIn(player, hands)
  console.log(
    `The server is up on 127.0.0.1:${PORT}, and the client joins by itself. Close the game or press Ctrl+C to stop both.\nLogs are in ${here}`,
  )
  const over = Promise.race([
    player.exited,
    child.exited,
    new Promise((done) => process.once('SIGINT', done)),
  ])
  await reloading({ server, play, client, hands }, over)
  console.log('Stopping')
} finally {
  player.kill()
  if (child) await stop(child)
}
process.exit()
