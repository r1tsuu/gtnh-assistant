// Does what putting the jar in both mods folders does, and has the chat answered from this checkout. It finds the
// folders, and gets the source code of the pack's mods too.
//
//   bun run setup                                   finds both, or updates what's installed
//   bun run setup <server folder> <client folder>   when it can't find them, or for another pair
//   bun run setup <client folder>                   for singleplayer worlds
import { $ } from 'bun'
import { copyFile, readdir, rename, rm } from 'node:fs/promises'
import { basename, join } from 'node:path'
import { account } from '../mcp/src/claude.js'
import { changeConfig, configFile, root } from '../mcp/src/config.js'
import { sha256 } from '../sources/decompile.js'
import { fetchLog, startFetching, toFetch } from '../sources/fetch.js'
import { exists } from '../sources/pins.js'
import { findGames, type Game, gameFolder, isRunning, isSandboxed, Problem } from './games.js'
import { modJar, OUR_JAR } from './mod.js'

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

/** One of `games` without asking when it's clear, such as the only one that runs. */
export function clearly(games: Game[]): Game | undefined {
  const live = games.filter((game) => game.isRunning)
  return live.length === 1 ? live[0] : games.length === 1 ? games[0] : undefined
}

/** The folder of the server or the client, found or asked for. */
async function locate(isServer: boolean): Promise<string> {
  const what = isServer ? 'server' : 'client'
  for (;;) {
    const games = (await findGames()).filter((game) => game.isServer === isServer)
    const one = clearly(games)
    if (one) return one.dir
    if (!process.stdin.isTTY)
      throw new Problem(
        `${games.length ? `There are ${games.length} GTNH ${what}s here` : `No GTNH ${what} was found`}. Start yours, or run bun run setup <server folder> <client folder>, or only with the client's for singleplayer`,
      )
    games.forEach(({ dir }, i) => console.log(`  ${i + 1}. ${dir}`))
    const answer = prompt(
      games.length
        ? `Which ${what} is it? Type its number:`
        : `No GTNH ${what} was found. Start it and press Enter, or type its folder:`,
    )?.trim()
    if (!answer) continue
    if (games[Number(answer) - 1]) return games[Number(answer) - 1]!.dir
    try {
      return await gameFolder(answer)
    } catch (error) {
      console.log((error as Error).message)
    }
  }
}

/** The one that's set, as long as it's still there. */
const still = (dir?: string) => (dir ? gameFolder(dir).catch(() => undefined) : undefined)

/** How to get the jar into a game's `mods`, with the settings that `change` makes. Nothing when it's all there already. */
export async function installer(dir: string, jar: string, change = (settings: string) => settings) {
  const [mods, name] = [join(dir, 'mods'), basename(jar)]
  const settings = Bun.file(join(dir, 'config', 'gtnhassistant.cfg'))
  const ours = async () => (await readdir(mods)).filter((file) => OUR_JAR.test(file))
  const text = async () => ((await settings.exists()) ? settings.text() : '')
  const [there, before] = [await ours(), await text()]
  const isThere =
    there.length === 1 &&
    there[0] === name &&
    (await sha256(join(mods, name))) === (await sha256(jar))
  if (isThere && change(before) === before) return undefined
  return async () => {
    const part = join(mods, `${name}.part`)
    await copyFile(jar, part)
    for (const old of await ours()) await rm(join(mods, old))
    await rename(part, join(mods, name))
    // Read again: the game writes it when it closes.
    const now = await text()
    if (change(now) !== now) await Bun.write(settings, change(now))
  }
}

async function main() {
  const given = process.argv.slice(2)
  if (given.length > 2)
    throw new Problem('Usage: bun run setup [[<server folder>] <client folder>]')

  // Known before anything is changed. A Mac has a git that only says how to get it.
  const missing: string[] = []
  for (const [name, ask] of [
    ['git', '--version'],
    ['curl', '--version'],
    ['unzip', '-v'],
  ] as const)
    if (!Bun.which(name) || (await $`${name} ${ask}`.quiet().nothrow()).exitCode) missing.push(name)
  if (missing.length) throw new Problem(`Install ${missing.join(' and ')} first, then run it again`)

  const old = (await exists(configFile)) ? await Bun.file(configFile).json() : {}
  const [server, client] = given.length
    ? [await gameFolder(given[0]!), await gameFolder(given.at(-1)!)]
    : [
        (await still(old.server?.dir)) ?? (await locate(true)),
        (await still(old.client?.dir)) ?? (await locate(false)),
      ]
  if (await exists(join(client, 'server.properties')))
    throw new Problem(
      "That's a server's folder where the client's should be. The server goes first",
    )
  const alone = server === client
  // A Flatpak doesn't let the game see this folder.
  const isBoxed = alone && (await isSandboxed(client))
  console.log(alone ? `Singleplayer: ${client}` : `Server: ${server}\nClient: ${client}`)
  if (isBoxed)
    console.log(
      "The launcher keeps the game in a sandbox, so the chat in it uses the program in the mod. This folder's is for the terminal",
    )
  // Forge's list. With several, it's whoever asks first in the game's chat.
  const names = Object.entries(
    (await Bun.file(join(server, 'usernamecache.json'))
      .json()
      .catch(() => ({}))) as Record<string, string>,
  )
  await changeConfig((config) => {
    config.server = { ...config.server, dir: server }
    config.client = { ...config.client, dir: client }
    if (!config.player && names.length === 1)
      config.player = { name: names[0]![1], uuid: names[0]![0] }
  })

  const jar = await modJar()
  const useThis = (text: string) => {
    if (!isBoxed) return withChatSetting(text, 'folder', root)
    // Setup once didn't notice every sandbox.
    return text.includes(`S:folder=${root}\n`) ? withChatSetting(text, 'folder', '') : text
  }
  const sides = [
    {
      what: alone ? 'the game' : 'the server',
      dir: server,
      install: await installer(server, jar, useThis),
    },
    ...(alone ? [] : [{ what: 'the game', dir: client, install: await installer(client, jar) }]),
  ]
  const todo = sides.filter(({ install }) => install)
  const open = []
  for (const side of todo) if (await isRunning(side.dir)) open.push(side.what)
  if (open.length)
    console.log(
      `\nEverything's ready. Close ${open.join(' and ')}, and the mod goes in. This waits for it.`,
    )
  await Promise.all(
    todo.map(async ({ what, dir, install }) => {
      while (await isRunning(dir)) await Bun.sleep(1000)
      await install!()
      console.log(`${basename(jar)} is in ${what}: ${join(dir, 'mods')}`)
    }),
  )
  if (!todo.length) console.log(`The mod is up to date: ${basename(jar)}`)

  const sources = await toFetch()
  const isFirst = sources.missing === sources.all
  // Even with nothing missing: the game can have a mod now that isn't in the pack.
  await startFetching(server, client)
  if (sources.missing)
    console.log(
      `The source code of ${isFirst ? "the pack's mods" : `${sources.missing} of the pack's ${sources.all} mods`} downloads in the background, for questions about how they work.${isFirst ? " It's about 400 MB, and 1.4 GB on the disk." : ''} ${fetchLog} says how it's going.`,
    )

  const { signedIn } = await account()
  if (!signedIn)
    console.log("\nClaude Code isn't signed in yet. The game asks for that when you press H")
  console.log(
    todo.length
      ? `\nInstalled. Start ${alone ? 'the game' : 'the server and the game'}, and press H.`
      : '\nNothing to restart. Press H in the game.',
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
