// Which biomes are where, from the save. Only in chunks that JourneyMap has on the player's map, so it never gives away
// land they haven't seen.

/** What the game knows about a biome. `mobs` has weights, by the kind of mob. */
export type Biome = {
  name: string
  temperature: number
  rainfall: number
  weather: 'none' | 'rain' | 'snow'
  types: string[]
  ground?: string
  mobs: Record<string, Record<string, number>>
}
/** By the number the save has for each. */
export type Biomes = Record<string, Biome>

/** A region is this many blocks wide, and so is a tile of JourneyMap's. */
export const REGION = 512
/** Each block of some regions, by `x,z` of the region. Zero where it isn't mapped, and otherwise the biome's ID and one. */
export type Ground = Map<string, Uint16Array>
/** Blocks of one biome that touch. `room` is the middle and the width of the biggest square that fits in. */
export type Patch = {
  id: number
  blocks: number
  nearest: [number, number]
  away: number
  x: [number, number]
  z: [number, number]
  room: { x: number; z: number; size: number }
}
export type Area = { x: number; z: number; width: number; height: number }

/** The biome at a place, or undefined where nothing's mapped. */
export function biomeAt(ground: Ground, x: number, z: number): number | undefined {
  const id = ground.get(`${x >> 9},${z >> 9}`)?.[(z & 511) * REGION + (x & 511)]
  return id ? id - 1 : undefined
}

/** The smallest area with all of it in there, to the chunk. */
export function extent(ground: Ground): Area {
  let [west, north, east, south] = [Infinity, Infinity, -Infinity, -Infinity]
  for (const [key, region] of ground) {
    const [rx, rz] = key.split(',').map(Number) as [number, number]
    for (let z = 0; z < REGION; z += 16)
      for (let x = 0; x < REGION; x += 16) {
        if (!region[z * REGION + x]) continue
        ;[west, north] = [Math.min(west, rx * REGION + x), Math.min(north, rz * REGION + z)]
        ;[east, south] = [
          Math.max(east, rx * REGION + x + 16),
          Math.max(south, rz * REGION + z + 16),
        ]
      }
  }
  return { x: west, z: north, width: east - west, height: south - north }
}

/** Only what's inside an area. */
export function within(ground: Ground, area: Area): Ground {
  const out: Ground = new Map()
  for (const [key, from] of ground) {
    const [rx, rz] = key.split(',').map(Number) as [number, number]
    const [west, north] = [Math.max(0, area.x - rx * REGION), Math.max(0, area.z - rz * REGION)]
    const [east, south] = [
      Math.min(REGION, area.x + area.width - rx * REGION),
      Math.min(REGION, area.z + area.height - rz * REGION),
    ]
    if (west >= east || north >= south) continue
    const to = new Uint16Array(REGION * REGION)
    for (let z = north; z < south; z++)
      to.set(from.subarray(z * REGION + west, z * REGION + east), z * REGION + west)
    out.set(key, to)
  }
  return out
}

/**
 * Every patch of every biome, in one pass from the north west. `same` turns an ID into what counts as one biome, since
 * mods have several with the same name.
 */
export function patches(
  ground: Ground,
  same: (id: number) => number,
  from: readonly [number, number] = [0, 0],
): Patch[] {
  const parent: number[] = []
  const find = (label: number) => {
    let top = label
    while (parent[top] !== top) top = parent[top]!
    for (let next = label; next !== top; [next, parent[next]] = [parent[next]!, top]);
    return top
  }
  const found: Patch[] = []
  const join = (a: number, b: number) => {
    const [to, gone] = [find(a), find(b)]
    if (to === gone) return to
    const [one, two] = [found[to]!, found[gone]!]
    one.blocks += two.blocks
    if (two.away < one.away) [one.away, one.nearest] = [two.away, two.nearest]
    one.x = [Math.min(one.x[0], two.x[0]), Math.max(one.x[1], two.x[1])]
    one.z = [Math.min(one.z[0], two.z[0]), Math.max(one.z[1], two.z[1])]
    if (two.room.size > one.room.size) one.room = two.room
    parent[gone] = to
    return to
  }
  type Done = { kinds: Uint16Array; labels: Int32Array; rooms: Uint16Array }
  const done = new Map<string, Done>()
  const kindOf = new Map<number, number>()
  const kind = (stored: number) => {
    let known = kindOf.get(stored)
    if (known === undefined) kindOf.set(stored, (known = same(stored - 1) + 1))
    return known
  }
  const regions = [...ground.keys()]
    .map((key) => key.split(',').map(Number) as [number, number])
    .sort(([ax, az], [bx, bz]) => az - bz || ax - bx)
  for (const [rx, rz] of regions) {
    // Only this row of regions and the one above are looked at again.
    for (const key of done.keys()) if (Number(key.split(',')[1]) < rz - 1) done.delete(key)
    const kinds = ground.get(`${rx},${rz}`)!.map((stored) => (stored ? kind(stored) : 0))
    const here: Done = {
      kinds,
      labels: new Int32Array(REGION * REGION),
      rooms: new Uint16Array(REGION * REGION),
    }
    done.set(`${rx},${rz}`, here)
    const [west, north, northWest, northEast] = [
      done.get(`${rx - 1},${rz}`),
      done.get(`${rx},${rz - 1}`),
      done.get(`${rx - 1},${rz - 1}`),
      done.get(`${rx + 1},${rz - 1}`),
    ]
    for (let z = 0; z < REGION; z++) {
      for (let x = 0; x < REGION; x++) {
        const at = z * REGION + x
        const own = kinds[at]!
        if (!own) continue
        let label = -1
        // The size of the biggest square that ends here, in its south east corner.
        let room = REGION * 4
        for (let side = 0; side < 4; side++) {
          const [nx, nz] =
            side === 0
              ? [x - 1, z]
              : side === 1
                ? [x, z - 1]
                : side === 2
                  ? [x - 1, z - 1]
                  : [x + 1, z - 1]
          const next =
            nz < 0
              ? nx < 0
                ? northWest
                : nx === REGION
                  ? northEast
                  : north
              : nx < 0
                ? west
                : nx === REGION
                  ? undefined
                  : here
          const there = (nz & 511) * REGION + (nx & 511)
          const touches = next !== undefined && next.kinds[there] === own
          if (side < 3) room = Math.min(room, touches ? next.rooms[there]! : 0)
          if (touches)
            label = label < 0 ? find(next.labels[there]!) : join(label, next.labels[there]!)
        }
        const [bx, bz] = [rx * REGION + x, rz * REGION + z]
        const away = Math.hypot(bx - from[0], bz - from[1])
        if (label < 0) {
          label = parent.length
          parent.push(label)
          found.push({
            id: own - 1,
            blocks: 0,
            nearest: [bx, bz],
            away,
            x: [bx, bx],
            z: [bz, bz],
            room: { x: bx, z: bz, size: 0 },
          })
        }
        here.labels[at] = label
        here.rooms[at] = ++room
        const patch = found[label]!
        patch.blocks++
        if (away < patch.away) [patch.away, patch.nearest] = [away, [bx, bz]]
        if (bx < patch.x[0]) patch.x[0] = bx
        if (bx > patch.x[1]) patch.x[1] = bx
        patch.z[1] = Math.max(patch.z[1], bz)
        if (bz < patch.z[0]) patch.z[0] = bz
        if (room > patch.room.size)
          patch.room = { x: bx - (room >> 1), z: bz - (room >> 1), size: room }
      }
    }
  }
  return found.filter((_, label) => parent[label] === label)
}

/** One number for all the biomes that go by the same name. */
export function sameName(biomes: Biomes): (id: number) => number {
  const first = new Map<string, number>()
  for (const [id, { name }] of Object.entries(biomes))
    if (!first.has(name.toLowerCase())) first.set(name.toLowerCase(), Number(id))
  return (id) => first.get(nameOf(biomes, id).toLowerCase()) ?? id
}

export const nameOf = (biomes: Biomes, id: number) => biomes[id]?.name ?? `Biome ${id}`

/** How bees, trees and butterflies see a climate. The limits are Forestry's own. */
export function forestryClimate({ temperature, rainfall, types }: Biome): {
  temperature: string
  humidity: string
} {
  const heat = types.includes('nether')
    ? 'Hellish'
    : temperature > 1
      ? 'Hot'
      : temperature > 0.85
        ? 'Warm'
        : temperature > 0.35
          ? 'Normal'
          : temperature > 0
            ? 'Cold'
            : 'Icy'
  return {
    temperature: heat,
    humidity: rainfall > 0.85 ? 'Damp' : rainfall >= 0.3 ? 'Normal' : 'Arid',
  }
}

/** The biomes with all these words in their name, or else in their types and climate. `whole` when the name is exactly that. */
export function findBiomes(
  biomes: Biomes,
  text: string,
): { ids: number[]; by: 'name' | 'type' | 'whole' } {
  const words = text
    .toLowerCase()
    .replace(/\bbiomes?\b/g, ' ')
    .split(/[\s,]+/)
    .filter(Boolean)
  const all = Object.entries(biomes).map(([id, biome]) => ({ id: Number(id), biome }))
  const pick = (fits: (biome: Biome) => boolean) =>
    all.filter(({ biome }) => fits(biome)).map(({ id }) => id)
  if (!words.length) return { ids: [], by: 'name' }
  const whole = pick(({ name }) => name.toLowerCase() === words.join(' '))
  const named = pick(({ name }) => words.every((word) => name.toLowerCase().includes(word)))
  if (named.length)
    return named.length === whole.length ? { ids: whole, by: 'whole' } : { ids: named, by: 'name' }
  return {
    ids: pick((biome) => {
      const { temperature, humidity } = forestryClimate(biome)
      const said = new Set([...biome.types, temperature.toLowerCase(), humidity.toLowerCase()])
      return words.every((word) => said.has(word))
    }),
    by: 'type',
  }
}

const MOBS: Record<string, string> = {
  monster: 'Monsters',
  creature: 'Animals',
  ambient: 'Ambient',
  waterCreature: 'In water',
}
const round = (value: number) => Math.round(value * 100) / 100

/** Everything about one biome. */
export function biomeText(id: number, biome: Biome): string {
  const climate = forestryClimate(biome)
  const mobs = Object.entries(biome.mobs).map(([kind, weights]) => {
    const all = Object.values(weights).reduce((sum, weight) => sum + weight, 0)
    const shares = Object.entries(weights)
      .sort(([, a], [, b]) => b - a)
      .map(
        ([mob, weight]) =>
          `${mob} ${weight / all < 0.01 ? '<1' : Math.round((weight / all) * 100)}%`,
      )
    return `${MOBS[kind] ?? kind}: ${shares.join(', ')}`
  })
  return [
    `## ${biome.name} (biome ${id})`,
    `Temperature ${round(biome.temperature)}, rainfall ${round(biome.rainfall)}, ${{ rain: 'it rains', snow: 'it snows', none: 'no rain or snow' }[biome.weather]}`,
    `For Forestry's bees, trees and butterflies: ${climate.temperature}, humidity ${climate.humidity}`,
    `Types: ${biome.types.join(', ') || 'none'}`,
    ...(biome.ground ? [`Ground: ${biome.ground}`] : []),
    ...(mobs.length ? mobs : ['Nothing spawns by itself']),
  ].join('\n')
}

/** One biome in a line, for a list. */
export function biomeLine(biome: Biome): string {
  const climate = forestryClimate(biome)
  return `${biome.name} | ${climate.temperature}, ${climate.humidity} | ${biome.types.join(', ') || 'no types'}`
}

/** Colors far enough apart to tell on a map. */
const PALETTE = [
  '#4c8dff',
  '#f2c14e',
  '#3fa34d',
  '#e8663d',
  '#b084f5',
  '#8fd14f',
  '#e8ecf5',
  '#1fb5a8',
  '#d6457f',
  '#a0703c',
  '#7fd4ff',
  '#ffa8c5',
  '#5d6b2f',
  '#2d5fa8',
  '#ff9f1c',
  '#17784a',
  '#8c4fc9',
  '#c7e59a',
  '#b23a3a',
  '#6fe0b8',
  '#d9b38c',
  '#64748b',
  '#fff0b8',
  '#0e7490',
  '#c3d4f7',
  '#93b7c9',
]
export const REST = '#8b909c'
/** What people expect a kind of biome to look like, the most telling type first. */
const LOOKS: [string[], string][] = [
  [['ocean', 'river', 'water'], '#4c8dff'],
  [['nether'], '#b23a3a'],
  [['mesa'], '#e8663d'],
  [['mushroom'], '#d6457f'],
  [['snowy', 'frozen'], '#e8ecf5'],
  [['magical', 'spooky'], '#b084f5'],
  [['beach', 'sandy'], '#f2c14e'],
  [['swamp'], '#5d6b2f'],
  [['savanna'], '#d9b38c'],
  [['jungle'], '#17784a'],
  [['coniferous'], '#1fb5a8'],
  [['forest'], '#3fa34d'],
  [['mountain', 'hills'], '#a0703c'],
  [['plains'], '#8fd14f'],
]
const rgb = (color: string) =>
  [1, 3, 5].map((at) => parseInt(color.slice(at, at + 2), 16)) as [number, number, number]
const apart = (a: string, b: string) => Math.hypot(...rgb(a).map((part, i) => part - rgb(b)[i]!))

/** A color for each biome, the biggest first, so that those look the most like what they are. */
export function colorsOf(ids: number[], biomes: Biomes): Map<number, string> {
  const left = [...PALETTE]
  return new Map(
    ids.map((id) => {
      const look = LOOKS.find(([types]) =>
        types.some((type) => biomes[id]?.types.includes(type)),
      )?.[1]
      const best = look
        ? left.reduce(
            (close, color, i) => (apart(color, look) < apart(left[close]!, look) ? i : close),
            0,
          )
        : 0
      return [id, left.splice(best, 1)[0] ?? REST]
    }),
  )
}

/** One region's colors, as pixels. See-through where nothing's mapped. */
export function paint(region: Uint16Array, colorOf: (id: number) => string): Uint8ClampedArray {
  const known = new Map<number, [number, number, number]>()
  const out = new Uint8ClampedArray(REGION * REGION * 4)
  region.forEach((stored, at) => {
    if (!stored) return
    let color = known.get(stored)
    if (!color) known.set(stored, (color = rgb(colorOf(stored - 1))))
    out.set(color, at * 4)
    out[at * 4 + 3] = 255
  })
  return out
}

/** Which way something is. North is where z goes down. */
export function compass(
  [x0, z0]: readonly [number, number],
  [x, z]: readonly [number, number],
): string {
  const turn = Math.round(Math.atan2(x - x0, z0 - z) / (Math.PI / 4))
  return ['north', 'northeast', 'east', 'southeast', 'south', 'southwest', 'west', 'northwest'][
    (turn + 8) % 8
  ]!
}
