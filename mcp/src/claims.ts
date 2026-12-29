// ServerUtilities' homes, and the chunks the player's team has claimed and keeps loaded.

export type Home = { name: string; position: [number, number, number]; dimension: number }
/** In chunk coordinates. `loaded` is what the team set, and `running` is whether the game really keeps it loaded now. */
export type Chunk = { x: number; z: number; dimension: number; loaded: boolean; running: boolean }
/** Without `chunks`, claiming is turned off on the server. `offline` is whether loaded chunks go on with nobody of the team online. */
export type Claims = {
  player: string
  homes: Home[]
  mostHomes: number
  acrossDimensions: boolean
  /** The world's spawn, when the land around it stays loaded. */
  spawn?: Spot
  loading?: boolean
  chunks?: Chunk[]
  mostClaimed?: null | number
  mostLoaded?: number
  offline?: boolean
}
export type Loaded = {
  changed: Spot[]
  claimed: Spot[]
  already: Spot[]
  refused: Record<string, Spot[]>
}
type Spot = [number, number]

/** Chunks that touch, with the blocks from one corner to the other. `whole` is when they fill all of that. */
export type Patch = { dimension: number; from: Spot; to: Spot; count: number; whole: boolean }

/** The pack ships with both off. */
const SETTINGS = "serverutilities/serverutilities.cfg in the server's folder"
const NO_HOMES = `Homes are turned off on this server. That's home, under commands in ${SETTINGS}`
const NO_CLAIMS = `Claiming chunks and keeping them loaded is turned off on this server. That's chunk_claiming, under world in ${SETTINGS}`

const many = (count: number, one: string) => `${count} ${count === 1 ? one : `${one}s`}`
const inDimension = (dimension: number) => (dimension ? ` in dimension ${dimension}` : '')

export function patches(chunks: readonly Pick<Chunk, 'dimension' | 'x' | 'z'>[]): Patch[] {
  const left = new Map(chunks.map((chunk) => [`${chunk.dimension},${chunk.x},${chunk.z}`, chunk]))
  const out: Patch[] = []
  for (const [key, first] of left) {
    left.delete(key)
    const group = [first]
    for (const { dimension, x, z } of group) {
      for (const [nextX, nextZ] of [
        [x + 1, z],
        [x - 1, z],
        [x, z + 1],
        [x, z - 1],
      ]) {
        const next = `${dimension},${nextX},${nextZ}`
        const chunk = left.get(next)
        if (chunk) group.push(chunk)
        left.delete(next)
      }
    }
    const [xs, zs] = [group.map(({ x }) => x), group.map(({ z }) => z)]
    const [x1, x2, z1, z2] = [Math.min(...xs), Math.max(...xs), Math.min(...zs), Math.max(...zs)]
    out.push({
      dimension: first.dimension,
      from: [x1 * 16, z1 * 16],
      to: [x2 * 16 + 15, z2 * 16 + 15],
      count: group.length,
      whole: group.length === (x2 - x1 + 1) * (z2 - z1 + 1),
    })
  }
  return out.sort((a, b) => b.count - a.count)
}

const patchText = ({ dimension, from, to, count, whole }: Patch) =>
  `x ${from[0]} to ${to[0]}, z ${from[1]} to ${to[1]}${inDimension(dimension)} (${many(count, 'chunk')}${whole ? '' : ', not all of that square'})`

export function patchesText(chunks: Parameters<typeof patches>[0], most = 12): string {
  const all = patches(chunks)
  return (
    all.slice(0, most).map(patchText).join('; ') +
    (all.length > most ? `; and ${all.length - most} more places` : '')
  )
}

/** Every chunk that has some of the blocks between two corners, both included. */
export function chunksBetween([x1, z1]: Spot, [x2, z2]: Spot): Spot[] {
  const out: Spot[] = []
  for (let x = Math.min(x1, x2) >> 4; x <= Math.max(x1, x2) >> 4; x++)
    for (let z = Math.min(z1, z2) >> 4; z <= Math.max(z1, z2) >> 4; z++) out.push([x, z])
  return out
}

/** Whether the game keeps the chunk with this block loaded when nobody's there. */
export function keeps(claims: Claims): (dimension: number, x: number, z: number) => boolean {
  const loaded = new Set(
    claims.chunks
      ?.filter((chunk) => chunk.loaded)
      .map(({ dimension, x, z }) => `${dimension},${x},${z}`),
  )
  return (dimension, x, z) => loaded.has(`${dimension},${Math.floor(x / 16)},${Math.floor(z / 16)}`)
}

/** Whether a block of the overworld is so close to the spawn that it stays loaded while somebody is in the overworld. */
export function nearSpawn({ spawn }: Claims): (dimension: number, x: number, z: number) => boolean {
  // The game goes by the middle of the chunk.
  const close = (at: number, middle: number) =>
    Math.abs(Math.floor(at / 16) * 16 + 8 - middle) <= 128
  return (dimension, x, z) => !!spawn && dimension === 0 && close(x, spawn[0]) && close(z, spawn[1])
}

export function loadedText({ chunks, loading, mostClaimed, mostLoaded, offline }: Claims): string {
  if (!chunks) return `${NO_CLAIMS}.`
  if (!loading)
    return `Keeping chunks loaded is turned off on this server. Claimed: ${chunks.length ? patchesText(chunks) : 'none'}.`
  if (mostLoaded === undefined)
    return "They have no team in ServerUtilities, so they can't claim chunks or keep them loaded."
  const loaded = chunks.filter((chunk) => chunk.loaded)
  const rest = chunks.filter((chunk) => !chunk.loaded)
  const stuck = loaded.filter((chunk) => !chunk.running)
  return [
    `Kept loaded: ${loaded.length} of ${mostLoaded} chunks${loaded.length ? `, ${patchesText(loaded)}` : ''}.`,
    `Claimed: ${chunks.length}${mostClaimed == null ? '' : ` of ${mostClaimed}`}${rest.length ? `, and these aren't kept loaded: ${patchesText(rest)}` : ''}.`,
    ...(stuck.length
      ? [`Set to stay loaded, but not kept by the game right now: ${patchesText(stuck)}.`]
      : []),
    offline
      ? 'They stay loaded with nobody online too.'
      : 'They only stay loaded while someone of the team is online.',
  ].join(' ')
}

const homeText = ({ name, position, dimension }: Home) =>
  `${name} ${position.join(',')}${dimension ? `/${dimension}` : ''}`
const MOST_HOMES = 40

/**
 * For the instructions of the chat. In the order of their names and without how far they are, so that it stays the same
 * from one question to the next.
 */
export function claimsText(claims: Claims): string {
  const { homes, mostHomes, acrossDimensions } = claims
  const list = homes.slice(0, MOST_HOMES).map(homeText).join('; ')
  const more =
    homes.length > MOST_HOMES
      ? `; and ${homes.length - MOST_HOMES} more, which the homes tool lists`
      : ''
  return [
    mostHomes
      ? `Homes, ${homes.length} of ${mostHomes}, as name x,y,z and /dimension outside the overworld: ${list || 'none'}${more}.`
      : `${NO_HOMES}.`,
    ...(homes.length && !acrossDimensions ? ['/home only works from the same dimension.'] : []),
    loadedText(claims),
  ].join(' ')
}

export function homesText(
  { homes, mostHomes, acrossDimensions }: Claims,
  near?: { dimension: number; at: Spot },
  limit = 25,
): string {
  const away = ({ position: [x, , z], dimension }: Home) =>
    near && dimension === near.dimension
      ? Math.round(Math.hypot(x - near.at[0], z - near.at[1]))
      : undefined
  const sorted = homes
    .map((home) => ({ home, blocks: away(home) }))
    .sort((a, b) => (a.blocks ?? 1e9) - (b.blocks ?? 1e9) || a.home.name.localeCompare(b.home.name))
  return [
    mostHomes
      ? `${homes.length} of ${mostHomes} homes${near && homes.length ? `, the closest to ${near.at.join(', ')}${inDimension(near.dimension)} first` : ''}`
      : NO_HOMES,
    ...sorted
      .slice(0, limit)
      .map(
        ({ home, blocks }) =>
          `${home.name} | ${home.position.join(', ')}${inDimension(home.dimension)}${blocks === undefined ? '' : ` | ${blocks} blocks away`}`,
      ),
    ...(sorted.length > limit ? [`and ${sorted.length - limit} more`] : []),
    ...(homes.length && !acrossDimensions ? ['/home only works from the same dimension'] : []),
  ].join('\n')
}

const spots = (all: Spot[], dimension: number) =>
  patchesText(all.map(([x, z]) => ({ x, z, dimension })))

/** What load_chunks did. `after` is read a moment later, when the game has taken it over. */
export function changedText(
  { changed, claimed, already, refused }: Loaded,
  load: boolean,
  dimension: number,
  after: Claims,
): string {
  const ours = new Set(changed.map(String))
  const stuck = load
    ? (after.chunks ?? []).filter(
        (chunk) =>
          chunk.dimension === dimension && ours.has(`${chunk.x},${chunk.z}`) && !chunk.running,
      )
    : []
  return [
    changed.length
      ? `${load ? 'Now kept loaded' : 'No longer kept loaded'}: ${spots(changed, dimension)}`
      : 'Nothing changed',
    ...(claimed.length ? [`${claimed.length} of those had to be claimed for it`] : []),
    ...(already.length
      ? [`${load ? 'Already kept loaded' : "Wasn't kept loaded"}: ${spots(already, dimension)}`]
      : []),
    ...Object.entries(refused).map(
      ([why, all]) =>
        `Left alone, because ${all.length === 1 ? "it's" : "they're"} ${why}: ${spots(all, dimension)}`,
    ),
    ...(stuck.length
      ? [
          `Set, but the game doesn't keep ${stuck.length === 1 ? 'this one' : 'these'} loaded yet: ${patchesText(stuck)}${after.offline ? '' : '. That needs someone of the team online'}`,
        ]
      : []),
    loadedText(after),
    ...(changed.length
      ? [
          `To undo it, call this again for the same place with load ${!load}${claimed.length ? ". The chunks stay claimed then. They can unclaim them on ServerUtilities' own chunk map" : load ? '' : ". They're still claimed"}`,
        ]
      : []),
  ].join('\n')
}
