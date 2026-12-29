// Where the game is. Read from `config.json` in the repository, or the file GTNH_ASSISTANT_CONFIG names.
import { readFileSync } from 'node:fs'
import { readdir, realpath, rename, stat } from 'node:fs/promises'
import { homedir } from 'node:os'
import { basename, dirname, join, resolve } from 'node:path'
import { z } from 'zod'

export const root = resolve(import.meta.dir, '..', '..')

/** The mod's, which is the version of all of it. */
export const version = (): string =>
  /^version = '([^']+)'/m.exec(readFileSync(join(root, 'mod', 'build.gradle'), 'utf8'))![1]!

const base = z.object({
  name: z.string(),
  dimension: z.number().int().default(0),
  center: z.tuple([z.number().int(), z.number().int()]),
  radius: z.number().int().positive().max(256).default(40),
  /** The singleplayer world it's in, by its folder in `saves`. The others are on the server. */
  world: z.string().optional(),
})

const half = (port: number) => z.object({ dir: z.string(), port: z.number().int().default(port) })

const shape = z.object({
  /** The server's folder, for its token, configs and world. For singleplayer worlds, it's the client's. */
  server: half(25590),
  /** The client's `.minecraft`, for its token. NEI lookups and bookmarks need it. */
  client: half(25591).optional(),
  /** The world's folder, when it isn't the one in the server's `server.properties` or the last one opened in `saves`. */
  world: z.string().optional(),
  player: z.object({ name: z.string(), uuid: z.string().uuid().optional() }).optional(),
  /** The chat in the game. Without a model, it's Claude Code's default. */
  chat: z.object({ model: z.string().optional() }).default({}),
  /** Whether pages from the GTNH wiki may be opened. */
  wiki: z.boolean().default(true),
  /** What's in containers here counts as yours. Only the open world's are in what `readConfig` gives. */
  bases: z.array(base).default([]),
})

export type Base = z.infer<typeof base>
export type Config = z.infer<typeof shape> & { world: string }

const path = (text: string) => resolve(text.replace(/^~(?=\/|$)/, homedir()))

export const configFile = process.env.GTNH_ASSISTANT_CONFIG ?? join(root, 'config.json')

/** Changes what's in the file, and leaves the rest as it's written there. */
export async function changeConfig(
  change: (config: z.input<typeof shape>) => void,
  file = configFile,
): Promise<void> {
  const there = Bun.file(file)
  const config = (await there.exists()) ? await there.json() : {}
  change(config)
  const part = `${file}.${process.pid}.part`
  await Bun.write(part, `${JSON.stringify(config, null, 2)}\n`)
  await rename(part, file)
}

/** What the mod knows about the game that asks. */
export type Asking = {
  server: { dir: string; port: number }
  client?: { dir: string; port: number }
  player?: { name: string; uuid: string }
  /** The folder of the world that's open. */
  world?: string
}

/** A singleplayer world's name, as in `saves`. Nothing for the world of a server. */
export const ownWorld = (world: string): string | undefined =>
  basename(dirname(world)) === 'saves' ? basename(world) : undefined

/** The world of a server, or the singleplayer one that was opened last. */
async function usualWorld(dir: string): Promise<string> {
  const properties = Bun.file(join(dir, 'server.properties'))
  if (await properties.exists())
    return join(dir, (await properties.text()).match(/^level-name=(.+)$/m)?.[1]?.trim() ?? 'world')
  const saves = join(dir, 'saves')
  const worlds = await Promise.all(
    (await readdir(saves).catch(() => [] as string[])).map(async (name) => ({
      world: join(saves, name),
      // The game writes this one whenever it opens the world.
      opened: (await stat(join(saves, name, 'session.lock')).catch(() => undefined))?.mtimeMs ?? 0,
    })),
  )
  const last = worlds.sort((a, b) => b.opened - a.opened)[0]
  return last?.opened ? last.world : join(dir, 'world')
}

const isSameFolder = async (a: string, b: string) => {
  const [one, other] = await Promise.all([a, b].map((dir) => realpath(dir).catch(() => dir)))
  return one === other
}

/** Writes down where the game is, who plays and in which world, when that's new. So nobody has to set it by hand. */
export async function learn(
  { server, client, player, world }: Asking,
  file = configFile,
): Promise<void> {
  const there = Bun.file(file)
  const now = (await there.exists()) ? shape.partial().parse(await there.json()) : {}
  const isSame = (old: undefined | { dir: string; port: number }, half: Asking['client']) =>
    !half || (old && path(old.dir) === resolve(half.dir) && old.port === half.port)
  const usual = await usualWorld(server.dir)
  const isKnown = !world || (await isSameFolder(now.world ? path(now.world) : usual, world))
  if (
    isKnown &&
    isSame(now.server, server) &&
    isSame(now.client, client) &&
    (!player || (now.player?.name === player.name && now.player.uuid === player.uuid))
  )
    return
  const isUsual = world && (await isSameFolder(usual, world))
  await changeConfig((config) => {
    // A folder may be written with ~, or as a link.
    if (!isSame(now.server, server)) config.server = server
    if (client && !isSame(now.client, client)) config.client = client
    if (player) config.player = player
    if (isKnown) return
    if (isUsual) delete config.world
    else config.world = world
  }, file)
}

export async function readConfig(file = configFile): Promise<Config> {
  const text = await Bun.file(file)
    .text()
    .catch(() => {
      throw new Error(
        `No config at ${file}. Ask something in the game's chat once, or run bun run setup in the gtnh-assistant folder`,
      )
    })
  const config = shape.parse(JSON.parse(text))
  const server = { ...config.server, dir: path(config.server.dir) }
  const world = config.world ? path(config.world) : await usualWorld(server.dir)
  return {
    ...config,
    bases: config.bases.filter((each) => each.world === ownWorld(world)),
    server,
    world,
    ...(config.client && { client: { ...config.client, dir: path(config.client.dir) } }),
  }
}
