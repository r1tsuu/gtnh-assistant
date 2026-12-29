// Installs the assistant into a server and a client: config.json, the built mod, the mod's own settings, and the source
// code of the pack's mods.
//
//   bun run setup <server folder> <client folder>   the first time
//   bun run setup                                   again, to update the mod or find a base. Keeps what's in config.json
//   bun run setup ... --player <name>               when several players have joined the server
import { $ } from 'bun'
import { copyFile, readdir, rename, rm, stat } from 'node:fs/promises'
import { join, resolve } from 'node:path'
import { parseArgs } from 'node:util'
import { Half } from '../mcp/src/api.js'
import { configFile, readConfig, root } from '../mcp/src/config.js'
import { Save } from '../mcp/src/save.js'
import { type Place, suggestBases, World } from '../mcp/src/world.js'
import { fetchSources } from '../sources/fetch.js'
import { exists, sourcesDir } from '../sources/pins.js'
import { jdk } from './jdk.js'

const DIMENSIONS: Record<number, string> = { [-1]: 'the Nether', 0: 'the Overworld', 1: 'the End' }

/** Something the user has to put right. It's shown without a stack. */
class Problem extends Error {}

const isFolder = (path: string) =>
  stat(path).then(
    (found) => found.isDirectory(),
    () => false,
  )

/** The folder with `mods` in it. For a client it can be the launcher's instance, with the game one further in. */
export async function gameFolder(given: string): Promise<string> {
  const dir = resolve(given)
  for (const inner of [dir, join(dir, '.minecraft'), join(dir, 'minecraft')])
    if (await isFolder(join(inner, 'mods'))) return inner
  throw new Problem(`There's no mods folder in ${dir}`)
}

/** Whether a Java program runs in `dir`, as Minecraft does in its own folder. */
export async function isRunning(dir: string): Promise<boolean> {
  const own = await stat(dir)
  const cwds =
    process.platform === 'linux'
      ? (await readdir('/proc'))
          .filter((name) => /^\d+$/.test(name))
          .map((pid) => `/proc/${pid}/cwd`)
      : (await $`lsof -a -c java -d cwd -Fn`.quiet().nothrow().text())
          .split('\n')
          .filter((line) => line.startsWith('n'))
          .map((line) => line.slice(1))
  for (const cwd of cwds) {
    // Compared by inode, since a launcher's sandbox can have the folder under another path.
    const found = await stat(cwd).catch(() => undefined)
    if (found?.ino !== own.ino || found.dev !== own.dev) continue
    if (
      process.platform !== 'linux' ||
      (
        await Bun.file(cwd.replace(/cwd$/, 'comm'))
          .text()
          .catch(() => '')
      ).trim() === 'java'
    )
      return true
  }
  return false
}

/** A Forge config with `key` in its `chat` block set to `value`, and the rest as it was. */
export function withChatSetting(text: string, key: string, value: string): string {
  const line = `    S:${key}=${value}`
  const block = text.match(/^chat \{\n[^}]*?^\}/m)?.[0]
  if (!block) return `${text.trimEnd()}\n\nchat {\n${line}\n}\n`.trimStart()
  const old = new RegExp(`^[ \\t]*S:${key}=.*$`, 'm')
  const changed = old.test(block)
    ? block.replace(old, () => line)
    : block.replace('chat {', () => `chat {\n${line}`)
  return text.replace(block, () => changed)
}

type Player = { name: string; uuid: string }

/** The player to answer for, or nothing when nobody has joined yet. */
export function pickPlayer(joined: Player[], name?: string): Player | undefined {
  const found = name
    ? joined.filter((player) => player.name.toLowerCase() === name.toLowerCase())
    : joined
  if (found.length === 1) return { name: found[0]!.name, uuid: found[0]!.uuid }
  if (name)
    throw new Problem(
      `${name} hasn't joined this server. ${joined.map((player) => player.name).join(', ') || 'Nobody'} has`,
    )
  if (found.length)
    throw new Problem(
      `Which player are you? Add --player with one of ${joined.map((player) => player.name).join(', ')}`,
    )
}

async function main() {
  const { values, positionals } = parseArgs({
    allowPositionals: true,
    options: { player: { type: 'string' } },
  })
  const old = (await Bun.file(configFile).exists()) ? await Bun.file(configFile).json() : undefined
  if (positionals.length !== 2 && !(old && positionals.length === 0))
    throw new Problem('Usage: bun run setup <server folder> <client folder>')

  // Known before anything is changed. A Mac has a git that only says how to get it.
  const missing: string[] = []
  for (const [name, ask] of [
    ['git', '--version'],
    ['curl', '--version'],
    ['unzip', '-v'],
  ] as const)
    if (!Bun.which(name) || (await $`${name} ${ask}`.quiet().nothrow()).exitCode) missing.push(name)
  if (missing.length) throw new Problem(`Install ${missing.join(' and ')} first, then run it again`)

  const config = { ...old }
  if (positionals.length) {
    config.server = { ...old?.server, dir: await gameFolder(positionals[0]!) }
    config.client = { ...old?.client, dir: await gameFolder(positionals[1]!) }
    if (await Bun.file(join(config.client.dir, 'server.properties')).exists())
      throw new Problem(
        "That's a server's folder where the client's should be. The server goes first",
      )
  }
  // Written first, because readConfig works out the folders and the world.
  const save = () => Bun.write(configFile, `${JSON.stringify(config, null, 2)}\n`)
  if (positionals.length) await save()
  const { server, client, world } = await readConfig()
  if (!client) throw new Problem(`${configFile} has no client folder. Run it with both folders`)

  const closed = async () => {
    if (await isRunning(server.dir)) throw new Problem('The server is running. Stop it first')
    if (await isRunning(client.dir)) throw new Problem('The game is running. Close it first')
  }
  await closed()

  if (!config.player || values.player) {
    // Forge's list. Minecraft's own usercache.json forgets players after a month.
    const names: Record<string, string> = await Bun.file(join(server.dir, 'usernamecache.json'))
      .json()
      .catch(() => ({}))
    config.player = pickPlayer(
      Object.entries(names).map(([uuid, name]) => ({ name, uuid })),
      values.player,
    )
  }
  if (config.player) console.log(`Player: ${config.player.name}`)
  if (!config.bases?.length) {
    const files = new Save(world)
    const places: Place[] = await new World(
      await readConfig(),
      new Half('server', server.dir, server.port),
      files,
    )
      .everywhere(await files.dimensions())
      .then(
        (found) => found.places,
        () => [],
      )
    const base = suggestBases(places).find(({ center: [x, z], dimension }) =>
      confirm(
        `Is your base around x ${x}, z ${z} in ${DIMENSIONS[dimension] ?? `dimension ${dimension}`}?`,
      ),
    )
    if (base)
      config.bases = [{ name: 'main', dimension: base.dimension, center: base.center, radius: 40 }]
  }
  await save()

  const home = await jdk()
  console.log('Building the mod. The first time takes a few minutes')
  await $`./gradlew build --console=plain --quiet --no-daemon`
    .cwd(join(root, 'mod'))
    .env({ ...process.env, JAVA_HOME: home })
  const libs = join(root, 'mod', 'build', 'libs')
  const jar = (await readdir(libs)).find((name) => /^gtnh-assistant-[\d.]+\.jar$/.test(name))
  if (!jar) throw new Error(`The build left no jar in ${libs}`)

  await closed()
  for (const [dir, key, value] of [
    [server.dir, 'folder', root],
    [client.dir, 'server', server.dir],
  ] as const) {
    const mods = join(dir, 'mods')
    await copyFile(join(libs, jar), join(mods, `${jar}.part`))
    for (const name of await readdir(mods))
      if (/^gtnh-assistant-[\d.]+\.jar$/.test(name)) await rm(join(mods, name))
    await rename(join(mods, `${jar}.part`), join(mods, jar))
    const settings = Bun.file(join(dir, 'config', 'gtnhassistant.cfg'))
    await Bun.write(
      settings,
      withChatSetting((await settings.exists()) ? await settings.text() : '', key, value),
    )
  }

  console.log(
    `The mod is in. ${(await exists(sourcesDir)) ? "Checking the source code of the pack's mods" : "Getting the source code of the pack's mods. It's a download of about 400 MB, takes 1.4 GB on the disk, and needs a few minutes"}`,
  )
  // Forge's own jar is next to the server's folders. With its types, what's decompiled reads better.
  const folders = (await readdir(server.dir))
    .filter((name) => name.endsWith('.jar'))
    .map((name) => join(server.dir, name))
  for (const folder of [
    join(server.dir, 'mods'),
    join(server.dir, 'libraries'),
    join(client.dir, 'mods'),
  ])
    if (await exists(folder)) folders.push(folder)
  const failed = await fetchSources({ from: folders, only: [] })

  console.log('\nInstalled. Start the server and the game, and press H.')
  if (failed.length) {
    console.error(
      `It works, but can't look into the code of ${failed.length === 1 ? 'one mod' : `${failed.length} mods`} yet. Run \`bun run setup\` again to get the rest:\n  ${failed.join('\n  ')}`,
    )
    process.exitCode = 1
  }
  if (!config.player)
    console.log(
      'Nobody has joined the server yet. Once you have, stop both and run `bun run setup` again.',
    )
  if (!config.bases?.length)
    console.log(
      "No base is set, so it doesn't know which chests are yours. Run `bun run setup` again once you have machines, or add it to config.json.",
    )
  if (!Bun.which('claude'))
    console.log(
      "Claude Code isn't installed, and the chat needs it: https://claude.com/claude-code",
    )
}

if (import.meta.main) {
  try {
    await main()
  } catch (error) {
    if (!(error instanceof Problem)) throw error
    console.error(error.message)
    process.exit(1)
  }
}
