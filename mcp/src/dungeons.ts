// Roguelike dungeons. The mod keeps no record of them, so this works out where the seed puts them and checks that the
// spawners are there.
import type { Chunk } from './save.js'

/** Java's Random, as far as this needs it. */
class Random {
  private state: bigint
  constructor(seed: bigint) {
    this.state = (seed ^ 0x5deece66dn) & 0xffffffffffffn
  }
  private next31(): number {
    this.state = (this.state * 0x5deece66dn + 0xbn) & 0xffffffffffffn
    return Number(this.state >> 17n)
  }
  nextInt(bound: number): number {
    if ((bound & -bound) === bound) return Number((BigInt(bound) * BigInt(this.next31())) >> 31n)
    for (;;) {
      const bits = this.next31()
      const value = bits % bound
      if (bits - value + (bound - 1) < 2 ** 31) return value
    }
  }
}

export type Site = { x: number; z: number }

/** Where the seed starts a dungeon in the region holding a chunk, as `Dungeon.canSpawnInChunk` works it out. */
export function site(seed: bigint, frequency: number, chunkX: number, chunkZ: number): Site {
  const least = Math.max(2, Math.floor((8 * frequency) / 10))
  const most = Math.max(8, Math.floor((32 * frequency) / 10))
  const [m, n] = [Math.floor(chunkX / most), Math.floor(chunkZ / most)]
  const random = new Random(
    BigInt(m) * 341873128712n + BigInt(n) * 132897987541n + seed + 10387312n,
  )
  const x = m * most + random.nextInt(most - least)
  const z = n * most + random.nextInt(most - least)
  return { x: x * 16 + 4, z: z * 16 + 4 }
}

type Position = [number, number, number]

/** Spawners with a gap of at most 24 blocks sideways and 12 up between neighbours. */
function clusters(spawners: Position[]): Position[][] {
  const left = new Set(spawners)
  const out: Position[][] = []
  for (const first of spawners) {
    if (!left.delete(first)) continue
    const group = [first]
    for (let i = 0; i < group.length; i++) {
      const [x, y, z] = group[i]!
      for (const other of left) {
        if (
          Math.abs(other[0] - x) <= 24 &&
          Math.abs(other[1] - y) <= 12 &&
          Math.abs(other[2] - z) <= 24
        ) {
          left.delete(other)
          group.push(other)
        }
      }
    }
    out.push(group)
  }
  return out
}

export type Dungeon = Site & {
  spawners: number
  y: [number, number]
  /** False when some of the ground around it isn't generated, so there may be more of it to come. */
  whole: boolean
}

export type Dungeons = {
  found: Dungeon[]
  /** Sites in generated ground without the spawners: the dungeon found no place to go, or was cleared out. */
  empty: Site[]
}

/** A dungeon has scores of spawners, and other groups only a few. */
const ENOUGH = 20
/** The tower lands 40 to 100 blocks from the site, and the rooms spread from there. */
const REACH = 160

export function findDungeons(chunks: Chunk[], seed: bigint, frequency: number): Dungeons {
  const generated = new Set(
    chunks.filter((chunk) => chunk.populated).map((chunk) => `${chunk.x},${chunk.z}`),
  )
  const isWhole = (x: number, z: number, radius: number) => {
    for (let cx = (x - radius) >> 4; cx <= (x + radius) >> 4; cx++) {
      for (let cz = (z - radius) >> 4; cz <= (z + radius) >> 4; cz++)
        if (!generated.has(`${cx},${cz}`)) return false
    }
    return true
  }
  const groups = clusters(
    chunks.flatMap((chunk) =>
      chunk.tiles.filter((tile) => tile.id === 'MobSpawner').map((tile) => tile.position),
    ),
  )
    .filter((group) => group.length >= ENOUGH)
    .map((group) => {
      const mean = (axis: 0 | 2) =>
        Math.round(group.reduce((sum, at) => sum + at[axis], 0) / group.length)
      const heights = group.map((at) => at[1])
      return {
        x: mean(0),
        z: mean(2),
        spawners: group.length,
        y: [Math.min(...heights), Math.max(...heights)] as [number, number],
      }
    })
  const found: Dungeon[] = []
  const empty: Site[] = []
  const sites = new Map<string, Site>()
  for (const chunk of chunks) {
    const at = site(seed, frequency, chunk.x, chunk.z)
    sites.set(`${at.x},${at.z}`, at)
  }
  for (const at of sites.values()) {
    if (!generated.has(`${at.x >> 4},${at.z >> 4}`)) continue
    const near = groups.filter((group) => Math.hypot(group.x - at.x, group.z - at.z) <= REACH)
    if (near.length)
      for (const group of near) found.push({ ...group, whole: isWhole(group.x, group.z, 80) })
    else empty.push(at)
  }
  return { found: found.sort((a, b) => b.spawners - a.spawners), empty }
}
