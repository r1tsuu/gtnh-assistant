// Where the game is. Read from `config.json` in the repository, or the file GTNH_ASSISTANT_CONFIG names.
import { rename } from 'node:fs/promises'
import { homedir } from 'node:os'
import { join, resolve } from 'node:path'
import { z } from 'zod'

export const root = resolve(import.meta.dir, '..', '..')

const base = z.object({
  name: z.string(),
  dimension: z.number().int().default(0),
  center: z.tuple([z.number().int(), z.number().int()]),
  radius: z.number().int().positive().max(256).default(40),
})

const half = (port: number) => z.object({ dir: z.string(), port: z.number().int().default(port) })

const shape = z.object({
  /** The server's folder, for its token, configs and world. */
  server: half(25590),
  /** The client's `.minecraft`, for its token. NEI lookups and bookmarks need it. */
  client: half(25591).optional(),
  /** The world's folder, when it isn't the one in the server's `server.properties`. */
  world: z.string().optional(),
  player: z.object({ name: z.string(), uuid: z.string().uuid().optional() }).optional(),
  /** The chat in the game. Without a model, it's Claude Code's default. */
  chat: z.object({ model: z.string().optional() }).default({}),
  /** Whether pages from the GTNH wiki may be opened. */
  wiki: z.boolean().default(true),
  /** What's in containers here counts as yours. */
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
}

/** Writes down where the game is and who plays, when that's new. So nobody has to set it by hand. */
export async function learn({ server, client, player }: Asking, file = configFile): Promise<void> {
  const there = Bun.file(file)
  const now = (await there.exists()) ? shape.partial().parse(await there.json()) : {}
  const isSame = (old: undefined | { dir: string; port: number }, half: Asking['client']) =>
    !half || (old && path(old.dir) === resolve(half.dir) && old.port === half.port)
  if (
    isSame(now.server, server) &&
    isSame(now.client, client) &&
    (!player || (now.player?.name === player.name && now.player.uuid === player.uuid))
  )
    return
  await changeConfig((config) => {
    // A folder may be written with ~, or as a link.
    if (!isSame(now.server, server)) config.server = server
    if (client && !isSame(now.client, client)) config.client = client
    if (player) config.player = player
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
  let world = config.world && path(config.world)
  if (!world) {
    const properties = await Bun.file(join(server.dir, 'server.properties'))
      .text()
      .catch(() => '')
    world = join(server.dir, properties.match(/^level-name=(.+)$/m)?.[1]?.trim() ?? 'world')
  }
  return {
    ...config,
    server,
    world,
    ...(config.client && { client: { ...config.client, dir: path(config.client.dir) } }),
  }
}
