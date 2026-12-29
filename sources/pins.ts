// The pinned source of every mod jar in the pack, as sources.toml lists it.
import { access } from 'node:fs/promises'
import { join } from 'node:path'

export type Pin = {
  jar: string
  sha256: string
  version?: string
  modids?: string[]
  /** `git` has a checkout at `commit`. The others only have decompiled Java, or nothing. */
  kind: 'api-only' | 'git' | 'unpublished'
  /** The official packs don't have it, so most people don't either. */
  extra?: boolean
  /** The folder under `.sources/git` or `.sources/decompiled`. */
  folder?: string
  repo?: string
  tag?: string
  commit?: string
  evidence?: string
}

export type Pins = { version: string; jars: Pin[] }

export const root = join(import.meta.dir, '..')
export const pinsFile = join(import.meta.dir, 'sources.toml')
/** Where fetched sources go. It's gitignored: GTNH's code is never committed here. */
export const sourcesDir = join(root, '.sources')

export async function readPins(file = pinsFile): Promise<Pins> {
  return Bun.TOML.parse(await Bun.file(file).text()) as Pins
}

const order = [
  'jar',
  'sha256',
  'version',
  'modids',
  'kind',
  'extra',
  'folder',
  'repo',
  'tag',
  'commit',
  'evidence',
] as const

export function writePins(pins: Pins): string {
  const head = `# The source of every jar in GTNH ${pins.version}'s mods folders, client and server.
# Written by \`bun run sources:pin\`. Git sources are pinned by exact commit.
# A jar that isn't \`git\` has no public source: its folder, if any, is decompiled Java.

version = ${JSON.stringify(pins.version)}
`
  const jars = pins.jars.map((pin) => {
    const lines = order.flatMap((key) =>
      pin[key] === undefined ? [] : [`${key} = ${JSON.stringify(pin[key])}`],
    )
    return `\n[[jars]]\n${lines.join('\n')}\n`
  })
  return head + jars.join('')
}

export const exists = (path: string): Promise<boolean> =>
  access(path).then(
    () => true,
    () => false,
  )
