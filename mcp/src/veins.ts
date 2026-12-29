// What's left in the ore veins the player has found. VisualProspecting only knows where a vein is and what kind it is, so
// this rolls it again from the world's seed, the way GregTech did, and compares that with the blocks in the save.
import { blockMeta, type Land } from './save.js'

/** A kind of vein. `ores` has the primary, secondary, in-between and sporadic one, and some are often the same. */
export type VeinType = {
  name: string
  size: number
  density: number
  heights: [number, number][]
  ores: [string, string, string, string]
  main: string
}
export type Material = { id: number; name: string; item?: string; blocks: string[] }
/** `chunk` is the one in the middle. */
export type FoundVein = {
  dimension: number
  chunk: [number, number]
  type: string
  depleted: boolean
}
export type VeinData = {
  world: string
  veins: FoundVein[]
  types: Record<string, VeinType>
  materials: Record<string, Material>
  dimensions: Record<string, string>
}
export type Block = {
  name: string
  item?: string
  hardness: number
  kind?: 'air' | 'cobble' | 'falling' | 'fluid' | 'lava' | 'stone' | 'water'
}

/** Every vein is this high. */
const LAYERS = 9
const SIDE = 16
/** The generator tries this many veins at a place before it gives up. */
const ATTEMPTS = 64
/** How far around a vein to look, to tell a cave from a quarry. */
const AROUND = 12

/** GregTech's XSTR. Its 64 bits are in two halves, since BigInt is much slower. */
class Random {
  private high: number
  private low: number
  constructor(seed: bigint) {
    const start = BigInt.asUintN(64, seed) || 42n
    this.high = Number(start >> 32n) | 0
    this.low = Number(start & 0xffffffffn) | 0
  }

  next(bound: number): number {
    let { high, low } = this
    high ^= (high << 21) | (low >>> 11)
    low ^= low << 21
    low ^= high >>> 3
    high ^= (high << 4) | (low >>> 28)
    low ^= low << 4
    this.high = high
    this.low = low
    return Math.abs(low % bound)
  }

  get seed(): bigint {
    return (BigInt(this.high >>> 0) << 32n) | BigInt(this.low >>> 0)
  }
}

/** One step of FNV-1a over a number's bytes. Java's are signed, so a high one flips all the bits above it too. */
function fnv(hash: bigint, value: bigint, bytes: number): bigint {
  for (let i = bytes - 1; i >= 0; i--)
    hash = BigInt.asUintN(
      64,
      (hash ^ BigInt.asUintN(64, BigInt.asIntN(8, value >> BigInt(i * 8)))) * 0x100000001b3n,
    )
  return hash
}

/** Where a vein is: its lowest layer, and its sides. East and south are the first blocks outside. */
export type Placement = {
  y: number
  west: number
  east: number
  north: number
  south: number
  seed: bigint
}

/**
 * Where one of the generator's attempts puts the vein. `heights` is undefined in the End, where a vein goes by the
 * ground there. The y is 0 then.
 */
export function place(
  type: VeinType,
  primary: number,
  vein: FoundVein,
  worldSeed: bigint,
  attempt: number,
  heights: [number, number] | undefined,
): Placement {
  const [x, z] = vein.chunk
  const at =
    (BigInt(vein.dimension & 0xff) << 56n) |
    ((BigInt(x) & 0xfffffffn) << 28n) |
    (BigInt(z) & 0xfffffffn)
  const start = fnv(
    fnv(0xcbf29ce484222325n, BigInt.asUintN(64, worldSeed << 16n) ^ at, 8),
    BigInt(attempt),
    4,
  )
  const random = new Random(fnv(start, BigInt(primary), 4))
  const [low, high] = heights ?? [0, 0]
  const y = low + random.next(Math.max(high, low + LAYERS) - low - 5)
  const west = x * SIDE - random.next(type.size)
  const east = x * SIDE + SIDE + random.next(type.size)
  if (!heights) random.next(1)
  const north = z * SIDE - random.next(type.size)
  const south = z * SIDE + SIDE + random.next(type.size)
  return { y: heights ? y : 0, west, east, north, south, seed: random.seed }
}

/** The cells of one chunk's part of a vein. The generator shifts that by 2 blocks from the real chunk. */
const cell = (layer: number, x: number, z: number) => (layer * SIDE + z) * SIDE + x
const SHIFT = 2

/** Which ore goes where in a chunk: 0 for none, or 1 more than its place in the type's `ores`. */
export function roll(
  type: VeinType,
  { west, east, north, south, seed }: Placement,
  vein: FoundVein,
  chunkX: number,
  chunkZ: number,
): Uint8Array {
  const out = new Uint8Array(LAYERS * SIDE * SIDE)
  const [x0, z0] = [chunkX * SIDE + SHIFT, chunkZ * SIDE + SHIFT]
  const [fromX, toX, fromZ, toZ] = [
    Math.max(west, x0),
    Math.min(east, x0 + SIDE),
    Math.max(north, z0),
    Math.min(south, z0 + SIDE),
  ]
  if (fromX >= toX || fromZ >= toZ) return out
  const random = new Random(seed)
  const far = Math.trunc(
    Math.sqrt(2 + (chunkX - vein.chunk[0]) ** 2 + (chunkZ - vein.chunk[1]) ** 2),
  )
  const density = Math.max(1, Math.trunc(type.density / far))
  const chance = (a: number, b: number) =>
    Math.max(1, Math.trunc(Math.max(Math.abs(a), Math.abs(b)) / density))
  const chancesZ = Array.from({ length: toZ - fromZ }, (_, i) =>
    chance(south - fromZ - i, north - fromZ - i),
  )
  for (let layer = 0; layer < LAYERS; layer++) {
    for (let x = fromX; x < toX; x++) {
      const chanceX = chance(west - x, east - x)
      for (let z = fromZ; z < toZ; z++) {
        const chanceZ = chancesZ[z - fromZ]!
        const hit = () => random.next(chanceZ) === 0 || random.next(chanceX) === 0
        let ore = 0
        if (layer >= 5 && hit()) ore = 1
        else if (layer >= 3 && layer <= 6 && hit()) ore = 3
        else if (layer <= 3 && hit()) ore = 2
        else if (random.next(7) === 0 && hit()) ore = 4
        out[cell(layer, x - x0, z - z0)] = ore
      }
    }
  }
  return out
}

/** What a block is to the vein. An ore is ORE plus the place of its material among the vein's own. */
const [UNKNOWN, OPEN, STONE, OTHER, ORE] = [0, 1, 2, 3, 4]

/** The save's blocks around a vein, as what they are to it. */
class Grid {
  readonly cells: Uint8Array
  constructor(
    land: Land,
    readonly x0: number,
    readonly z0: number,
    readonly wide: number,
    readonly y0: number,
    readonly high: number,
    is: (block: number) => number,
  ) {
    this.cells = new Uint8Array(wide * wide * high)
    for (let z = 0; z < wide; z++) {
      for (let x = 0; x < wide; x++) {
        const column = land.column(x0 + x, z0 + z)
        if (column)
          for (let y = 0; y < high; y++) this.cells[(y * wide + z) * wide + x] = is(column(y0 + y))
      }
    }
  }

  at(x: number, y: number, z: number): number {
    const [dx, dy, dz] = [x - this.x0, y - this.y0, z - this.z0]
    return dx < 0 || dz < 0 || dy < 0 || dx >= this.wide || dz >= this.wide || dy >= this.high
      ? UNKNOWN
      : this.cells[(dy * this.wide + dz) * this.wide + dx]!
  }
}

export type OreLeft = {
  material: string
  left: number
  /** At most and at least, from 0 to 1. */ mined: [number, number]
}
export type Vein = FoundVein & {
  /** The middle, where VisualProspecting's map has it. */
  x: number
  z: number
  /** Its lowest and highest layer. Undefined when the roll doesn't fit what's there. */
  y?: [number, number]
  /** Its first and last blocks from west to east, and from north to south. */
  sides?: { x: [number, number]; z: [number, number] }
  /** The most common first. Without a `y`, these are its kinds of ore anywhere around, and `mined` means nothing. */
  ores: OreLeft[]
  left: number
  mined: [number, number]
  /** How much of it is in chunks that are generated, from 0 to 1. */
  seen: number
  /** Every block in it, by its number in this world. */
  blocks: Map<number, number>
  /** How much of it is air, not counting where ore was meant to be, and how much of the land around it is. */
  open: { inside: number; around: number }
  /** Blocks from its top layer up to the surface. Negative when it sticks out. */
  below: number
}

export type Surroundings = {
  land: Land
  seed: bigint
  /** What the game says about a block, by its number in this world. */ block: (
    block: number,
  ) => Block | undefined
  /** `modid:name@meta`, by its number in this world. */ key: (block: number) => string
}

/** The chunks to load for a vein. */
export function chunksAround(
  { chunk: [x, z] }: FoundVein,
  { size }: VeinType,
): [[number, number], [number, number]] {
  const far = Math.ceil((size + AROUND) / SIDE)
  return [
    [x - far, z - far],
    [x + far, z + far],
  ]
}

/** Every kind of block in some chunks around a vein, to ask the game about. */
export function kindsOf(land: Land, vein: FoundVein, type: VeinType): Set<number> {
  const found = new Set<number>()
  const [[x0, z0], [x1, z1]] = chunksAround(vein, type)
  const [low, high] = [
    Math.min(...type.heights.map(([y]) => y)) - 1,
    Math.max(...type.heights.map(([, y]) => y)) + LAYERS,
  ]
  for (let x = x0 * SIDE; x < (x1 + 1) * SIDE; x++)
    for (let z = z0 * SIDE; z < (z1 + 1) * SIDE; z++) {
      const column = land.column(x, z)
      if (column) for (let y = Math.max(0, low); y <= Math.min(255, high); y++) found.add(column(y))
    }
  return found
}

export function study(
  vein: FoundVein,
  type: VeinType,
  materials: Record<string, Material>,
  { land, seed, block, key }: Surroundings,
): Vein {
  const kinds = [...new Set(type.ores)]
  /** By the place in `ores`, plus 1. */
  const codeOf = [UNKNOWN, ...type.ores.map((ore) => ORE + kinds.indexOf(ore))]
  const byKey = new Map(
    kinds.flatMap((kind, i) => materials[kind]!.blocks.map((each) => [each, ORE + i] as const)),
  )
  const known = new Map<number, number>()
  const is = (each: number): number => {
    let code = known.get(each)
    if (code === undefined) {
      const kind = block(each)?.kind
      // Lava and water that stand still were there before the ore. What flows may have run into a hole.
      const still =
        (kind === 'lava' || kind === 'water' || kind === 'fluid') && blockMeta(each) === 0
      code =
        byKey.get(key(each)) ??
        (kind === 'stone' ? STONE : kind && kind !== 'falling' && !still ? OPEN : OTHER)
      known.set(each, code)
    }
    return code
  }
  const [cx, cz] = vein.chunk
  const reach = type.size + AROUND
  const grid = (low: number, high: number) =>
    new Grid(
      land,
      cx * SIDE - reach,
      cz * SIDE - reach,
      SIDE + reach * 2,
      Math.max(0, low),
      Math.min(256, high) - Math.max(0, low),
      is,
    )
  const lows = type.heights.map(([low]) => low)
  const highs = type.heights.map(([low, high]) => Math.max(high, low + LAYERS))
  let ground = grid(Math.min(...lows) - 1, Math.max(...highs) + LAYERS)
  const primary = materials[type.ores[0]]!.id
  const base = { ...vein, x: cx * SIDE + 8, z: cz * SIDE + 8 }
  const nothing = {
    ...base,
    left: 0,
    mined: [0, 1] as [number, number],
    blocks: new Map<number, number>(),
    open: { inside: 0, around: 0 },
    below: 0,
  }
  if (!MIDDLE.some(([x, z]) => land.has(cx + x, cz + z)))
    return {
      ...nothing,
      ores: kinds.map((material) => ({ material, left: 0, mined: [0, 1] })),
      seen: 0,
    }

  const candidates: Placement[] = []
  for (const heights of type.heights)
    for (let i = 0; i < ATTEMPTS; i++) candidates.push(place(type, primary, vein, seed, i, heights))
  let found = best(candidates, type, vein, ground, codeOf, kinds.length)
  if (!found) {
    // The End has its own way to pick a height, and it needs the ground as it was before anything was built there.
    ground = grid(0, 256)
    const anywhere = Array.from({ length: ATTEMPTS }, (_, i) =>
      place(type, primary, vein, seed, i, undefined),
    )
    found = best(
      anywhere.flatMap((each) =>
        likelyHeights(ground, each, type, codeOf, vein).map((y) => ({ ...each, y })),
      ),
      type,
      vein,
      ground,
      codeOf,
      kinds.length,
    )
  }
  if (!found) {
    const left = kinds.map(() => 0)
    let [seen, all] = [0, 0]
    for (const each of ground.cells) {
      all++
      if (each !== UNKNOWN) seen++
      if (each >= ORE) left[each - ORE]!++
    }
    const ores = kinds
      .map((material, i) => ({ material, left: left[i]!, mined: [0, 1] as [number, number] }))
      .sort((a, b) => b.left - a.left)
    return {
      ...nothing,
      ores,
      left: ores.reduce((sum, ore) => sum + ore.left, 0),
      seen: seen / all,
    }
  }

  const { y, west, east, north, south } = found
  const [wide, deep] = [east - west, south - north]
  const rolled = new Uint8Array(wide * deep * LAYERS)
  const spot = (x: number, layer: number, z: number) => (layer * deep + z - north) * wide + x - west
  for (let chunkX = (west - SHIFT) >> 4; chunkX <= (east - SHIFT) >> 4; chunkX++) {
    for (let chunkZ = (north - SHIFT) >> 4; chunkZ <= (south - SHIFT) >> 4; chunkZ++) {
      const part = roll(type, found, vein, chunkX, chunkZ)
      part.forEach((ore, i) => {
        if (ore)
          rolled[
            spot(
              chunkX * SIDE + SHIFT + (i % SIDE),
              Math.floor(i / SIDE / SIDE),
              chunkZ * SIDE + SHIFT + (Math.floor(i / SIDE) % SIDE),
            )
          ] = ore
      })
    }
  }

  const bottom = y - 1
  const blocks = new Map<number, number>()
  let [airInside, restInside, airAround, openAround, restAround, seen, below, columns] = [
    0, 0, 0, 0, 0, 0, 0, 0,
  ]
  const layers = Array.from({ length: LAYERS }, () => ({ open: 0, all: 0 }))
  for (let z = north - AROUND; z < south + AROUND; z++) {
    for (let x = west - AROUND; x < east + AROUND; x++) {
      const inside = x >= west && x < east && z >= north && z < south
      const column = land.column(x, z)
      if (!column) continue
      if (inside) {
        below += land.height(x, z) ?? 0
        columns++
      }
      for (let layer = 0; layer < LAYERS; layer++) {
        const what = ground.at(x, bottom + layer, z)
        if (what === UNKNOWN) continue
        const open = Number(what === OPEN)
        const each = column(bottom + layer)
        const air = Number(open && block(each)?.kind === 'air')
        if (!inside) {
          airAround += air
          openAround += open
          restAround++
          continue
        }
        seen++
        blocks.set(each, (blocks.get(each) ?? 0) + 1)
        if (rolled[spot(x, layer, z)]) continue
        airInside += air
        restInside++
        layers[layer]!.open += open
        layers[layer]!.all++
      }
    }
  }
  const open = {
    inside: restInside ? airInside / restInside : 0,
    around: restAround ? airAround / restAround : 0,
  }
  const cavesAround = restAround ? openAround / restAround : 0

  // A spot that was meant to be ore and is open now was dug out, or a cave was there first. Flowing water and a miner's cobblestone are open too. The spots right next to it
  // that never had ore say which: around a cave's they're open as well. Where the stone was dug out too that goes wrong,
  // so the land around the vein gives a second opinion, and the truth is between the two.
  const ores = kinds.map(() => ({ left: 0, open: 0, spots: 0, cave: 0 }))
  for (let layer = 0; layer < LAYERS; layer++) {
    for (let z = north; z < south; z++) {
      for (let x = west; x < east; x++) {
        const ore = rolled[spot(x, layer, z)]!
        if (!ore) continue
        const what = ground.at(x, bottom + layer, z)
        if (what === UNKNOWN) continue
        const code = codeOf[ore]!
        const sum = ores[code - ORE]!
        sum.spots++
        if (what === code) sum.left++
        else if (what === OPEN) sum.open++
        let [near, all] = [0, 0]
        for (let dy = -1; dy <= 1; dy++)
          for (let dz = -1; dz <= 1; dz++)
            for (let dx = -1; dx <= 1; dx++) {
              const [nx, nl, nz] = [x + dx, layer + dy, z + dz]
              if (
                nx >= west &&
                nx < east &&
                nz >= north &&
                nz < south &&
                nl >= 0 &&
                nl < LAYERS &&
                rolled[spot(nx, nl, nz)]
              )
                continue
              const next = ground.at(nx, bottom + nl, nz)
              if (next === UNKNOWN) continue
              all++
              if (next === OPEN) near++
            }
        const { open: some, all: rest } = layers[layer]!
        sum.cave += all ? near / all : rest ? some / rest : 0
      }
    }
  }
  const share = (list: typeof ores): [number, number] => {
    const add = (what: keyof (typeof ores)[number]) => list.reduce((sum, ore) => sum + ore[what], 0)
    const [left, gone, cave, spots] = [add('left'), add('open'), add('cave'), add('spots')]
    const mined = (caves: number) => {
      const dug = Math.max(0, gone - caves)
      return left + dug ? dug / (left + dug) : 0
    }
    return [mined(cave), mined(Math.min(cave, spots * cavesAround))]
  }
  const list = kinds
    .map((material, i) => ({ material, left: ores[i]!.left, mined: share([ores[i]!]) }))
    .sort((a, b) => b.left - a.left)
  return {
    ...base,
    y: [bottom, bottom + LAYERS - 1],
    sides: { x: [west, east - 1], z: [north, south - 1] },
    ores: list,
    left: list.reduce((sum, ore) => sum + ore.left, 0),
    mined: share(ores),
    seen: seen / rolled.length,
    blocks,
    open,
    below: columns ? Math.round(below / columns) - (bottom + LAYERS) : 0,
  }
}

/** How well a roll fits what's in the ground, going by a few chunks. `dug` is how many of its spots are holes in the stone. */
type Fit = { good: number; dug: number; bad: number }

function fit(
  placement: Placement,
  part: Uint8Array,
  chunkX: number,
  chunkZ: number,
  ground: Grid,
  codeOf: number[],
  kinds: number,
  into: Fit,
) {
  const bottom = placement.y - 1
  const [x0, z0] = [chunkX * SIDE + SHIFT, chunkZ * SIDE + SHIFT]
  for (let layer = 0; layer < LAYERS; layer++) {
    let [open, stone, rest] = [0, 0, 0]
    for (let z = 0; z < SIDE; z++) {
      for (let x = 0; x < SIDE; x++) {
        const what = ground.at(x0 + x, bottom + layer, z0 + z)
        if (what === UNKNOWN || what === OTHER) continue
        const ore = part[cell(layer, x, z)]!
        if (ore) {
          if (what === codeOf[ore]) into.good++
          else if (what === OPEN) open++
          // An ore never has stone where it was rolled.
          else into.bad += what === STONE ? 1 : 0.5
        } else if (inBox(placement, x0 + x, z0 + z)) {
          if (what >= ORE && what < ORE + kinds) into.bad += 0.5
          rest++
          if (what === STONE) stone++
        }
      }
    }
    // In a cave or in the air, everything is open and it says nothing.
    if (rest) into.dug += open * (stone / rest) ** 2
  }
}

const inBox = ({ west, east, north, south }: Placement, x: number, z: number) =>
  x >= west && x < east && z >= north && z < south

/** The chunks right around the middle, which every attempt reaches and other veins rarely do. */
const MIDDLE: [number, number][] = [
  [0, 0],
  [-1, 0],
  [0, -1],
  [-1, -1],
]

/** The one that the blocks agree with. Undefined when none does, or when so much is gone that several could be right. */
function best(
  candidates: Placement[],
  type: VeinType,
  vein: FoundVein,
  ground: Grid,
  codeOf: number[],
  kinds: number,
): Placement | undefined {
  const middle = MIDDLE.map(([dx, dz]): [number, number] => [
    vein.chunk[0] + dx,
    vein.chunk[1] + dz,
  ])
  // When those are dug out, or another vein got them first, the rest of it still says enough.
  return (
    bestIn(middle, candidates, type, vein, ground, codeOf, kinds) ??
    bestIn(richest(ground, vein), candidates, type, vein, ground, codeOf, kinds)
  )
}

/** The chunks with the most of the vein's ore in them. */
function richest(ground: Grid, { chunk: [cx, cz] }: FoundVein): [number, number][] {
  const counts = new Map<string, { at: [number, number]; ore: number }>()
  ground.cells.forEach((what, i) => {
    if (what < ORE) return
    const at: [number, number] = [
      (ground.x0 + (i % ground.wide) - SHIFT) >> 4,
      (ground.z0 + (Math.floor(i / ground.wide) % ground.wide) - SHIFT) >> 4,
    ]
    const count = counts.get(at.join()) ?? { at, ore: 0 }
    count.ore++
    counts.set(at.join(), count)
  })
  // Two away is where the next vein's own ore starts.
  return [...counts.values()]
    .filter(({ at: [x, z] }) => Math.abs(x - cx) <= 2 && Math.abs(z - cz) <= 2)
    .sort((a, b) => b.ore - a.ore)
    .slice(0, 4)
    .map(({ at }) => at)
}

function bestIn(
  chunks: [number, number][],
  candidates: Placement[],
  type: VeinType,
  vein: FoundVein,
  ground: Grid,
  codeOf: number[],
  kinds: number,
): Placement | undefined {
  let scored = candidates.map((placement) => ({ placement, good: 0, dug: 0, bad: 0, score: 0 }))
  for (const [x, z] of chunks) {
    for (const each of scored) {
      fit(each.placement, roll(type, each.placement, vein, x, z), x, z, ground, codeOf, kinds, each)
      each.score = each.good + each.dug * 0.25 - each.bad * 2
    }
    scored.sort((a, b) => b.score - a.score)
    // A wrong one is hundreds behind after a single chunk, and rolling them all takes long.
    scored = scored.filter(({ score }) => score > scored[0]!.score - 200)
  }
  const [first, second] = scored
  if (!first || first.score < 20) return undefined
  if (
    second &&
    first.score - second.score < 20 &&
    !(second.placement.y === first.placement.y && second.placement.seed === first.placement.seed)
  )
    return undefined
  return first.placement
}

/** The heights where the ores left are in the layers they'd have, the best few. */
function likelyHeights(
  ground: Grid,
  placement: Placement,
  type: VeinType,
  codeOf: number[],
  vein: FoundVein,
): number[] {
  const part = roll(type, placement, vein, ...vein.chunk)
  const spots: { layer: number; x: number; z: number; code: number }[] = []
  part.forEach((ore, i) => {
    if (ore)
      spots.push({
        layer: Math.floor(i / SIDE / SIDE),
        x: vein.chunk[0] * SIDE + SHIFT + (i % SIDE),
        z: vein.chunk[1] * SIDE + SHIFT + (Math.floor(i / SIDE) % SIDE),
        code: codeOf[ore]!,
      })
  })
  const scores = Array.from({ length: 256 - LAYERS }, (_, i) => {
    const y = i + 1
    let score = 0
    for (const { layer, x, z, code } of spots) {
      const what = ground.at(x, y - 1 + layer, z)
      if (what === code) score++
      else if (what === STONE) score--
    }
    return { y, score }
  })
  return scores
    .sort((a, b) => b.score - a.score)
    .slice(0, 1)
    .filter(({ score }) => score > 0)
    .map(({ y }) => y)
}
