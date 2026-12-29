import { expect, test } from 'bun:test'
import { comfortOf, minedText, partsOf } from '../src/prospect.js'
import { Land } from '../src/save.js'
import {
  type Block,
  type FoundVein,
  type Material,
  place,
  type Placement,
  roll,
  study,
  type VeinType,
} from '../src/veins.js'

// A copper vein from the playground's world, and what the game really put there: 916 chalcopyrite, 936 iron, 969
// pyrite and 264 copper. Some more were rolled where there was something else than stone.
const SEED = 189n
const vein: FoundVein = { dimension: 0, chunk: [-20, 16], type: 'ore.mix.copper', depleted: false }
const type: VeinType = {
  name: 'Copper',
  size: 24,
  density: 3,
  heights: [[5, 60]],
  ores: ['Chalcopyrite', 'Iron', 'Pyrite', 'Copper'],
  main: 'Copper',
}
const ids: Record<string, number> = { Chalcopyrite: 855, Iron: 32, Pyrite: 834, Copper: 35 }
const materials: Record<string, Material> = Object.fromEntries(
  Object.entries(ids).map(([name, id]) => [
    name,
    { id, name: `${name} Ore`, item: `ore@${id}`, blocks: [`ore@${id}`] },
  ]),
)
const sides = { west: -327, east: -289, north: 241, south: 294 }

const placements = Array.from({ length: 64 }, (_, i) =>
  place(type, ids.Chalcopyrite!, vein, SEED, i, [5, 60]),
)
const real = placements.find((each) => each.y === 18 && each.west === sides.west)!

const spots = (placement: Placement) => {
  const out = new Map<string, string>()
  for (let cx = -24; cx <= -16; cx++)
    for (let cz = 12; cz <= 20; cz++) {
      roll(type, placement, vein, cx, cz).forEach((ore, i) => {
        if (ore)
          out.set(
            [
              cx * 16 + 2 + (i % 16),
              placement.y - 1 + Math.floor(i / 256),
              cz * 16 + 2 + (Math.floor(i / 16) % 16),
            ].join(),
            type.ores[ore - 1]!,
          )
      })
    }
  return out
}

test('a vein is where the game put it, with as much ore', () => {
  expect(real).toMatchObject(sides)
  const counts: Record<string, number> = {}
  for (const ore of spots(real).values()) counts[ore] = (counts[ore] ?? 0) + 1
  const found: Record<string, number> = { Chalcopyrite: 916, Iron: 936, Pyrite: 969, Copper: 264 }
  for (const [ore, count] of Object.entries(found)) {
    expect(counts[ore]).toBeGreaterThanOrEqual(count)
    expect(counts[ore]).toBeLessThan(count * 1.2)
  }
})

/** Block IDs of the world in these tests. */
const [AIR, STONE, LAVA, GRAVEL, SPAWNER] = [0, 1, 10, 13, 52]
const ORE = 3000
const name = (block: number) =>
  block / 65536 >= ORE ? `ore@${block / 65536 - ORE}` : `block${block / 65536}@0`
const BLOCKS: Record<string, Block> = {
  'block0@0': { name: 'Air', hardness: 0, kind: 'air' },
  'block1@0': { name: 'Stone', hardness: 1.5, kind: 'stone', item: 'minecraft:stone@0' },
  'block10@0': { name: 'Lava', hardness: 100, kind: 'lava' },
  'block13@0': { name: 'Gravel', hardness: 0.6, kind: 'falling' },
  'block52@0': { name: 'Monster Spawner', hardness: 5 },
}
const what = (block: number): Block => BLOCKS[name(block)] ?? { name: name(block), hardness: 3 }
const isOre = (block: number) => name(block).startsWith('ore')

/** The vein in solid stone up to y 63, with each block as `change` leaves it. */
function world(
  change: (x: number, y: number, z: number, block: number) => number = (_x, _y, _z, block) => block,
  rolled = spots(real),
): Land {
  const land = new Land()
  for (let cx = -23; cx <= -17; cx++)
    for (let cz = 13; cz <= 19; cz++) {
      const Sections = [0, 1, 2, 3].map((Y) => {
        const [Blocks16, Data16] = [Buffer.alloc(8192), Buffer.alloc(8192)]
        for (let i = 0; i < 4096; i++) {
          const [x, y, z] = [cx * 16 + (i & 15), Y * 16 + (i >> 8), cz * 16 + ((i >> 4) & 15)]
          const ore = rolled.get([x, y, z].join())
          Blocks16.writeUInt16BE(change(x, y, z, ore ? ORE + ids[ore]! : STONE), i * 2)
        }
        return { Y, Blocks16, Data16 }
      })
      land.add(cx, cz, { Sections, HeightMap: Array.from({ length: 256 }, () => 64) })
    }
  return land
}
const look = (land: Land, found = type) =>
  study(vein, found, materials, {
    land,
    seed: SEED,
    block: (block) => BLOCKS[name(block)],
    key: name,
  })
const inVein = (x: number, y: number, z: number) =>
  x >= sides.west && x < sides.east && z >= sides.north && z < sides.south && y >= 17 && y <= 25

test('one that nobody touched', () => {
  const found = look(world())
  expect(found).toMatchObject({
    y: [17, 25],
    sides: { x: [-327, -290], z: [241, 293] },
    left: spots(real).size,
    mined: [0, 0],
    seen: 1,
    below: 38,
    open: { inside: 0, around: 0 },
  })
  expect(found.ores.map((ore) => ore.material)).toEqual([
    'Pyrite',
    'Chalcopyrite',
    'Iron',
    'Copper',
  ])
})

test('ore that was dug out counts as mined, each kind by itself', () => {
  const found = look(
    world((x, _y, _z, block) => (block === ORE + ids.Iron! && x < -308 ? AIR : block)),
  )
  const iron = [...spots(real)].filter(([, ore]) => ore === 'Iron')
  const gone = iron.filter(([at]) => Number(at.split(',')[0]) < -308).length
  const ore = (material: string) => found.ores.find((each) => each.material === material)!
  expect(ore('Iron').left).toBe(iron.length - gone)
  expect(ore('Iron').mined[0]).toBeCloseTo(gone / iron.length, 2)
  expect(ore('Pyrite').mined).toEqual([0, 0])
})

test("a miner's cobblestone and a hole are the same", () => {
  const cobble = look(world((_x, _y, _z, block) => (block >= ORE ? 4 : block)))
  expect(cobble.y).toBeUndefined()
  BLOCKS['block4@0'] = { name: 'Cobblestone', hardness: 2, kind: 'cobble' }
  expect(look(world((_x, _y, _z, block) => (block >= ORE ? 4 : block)))).toMatchObject({
    left: 0,
    mined: [1, 1],
    y: [17, 25],
  })
})

test("a cave isn't mined ore", () => {
  const cave = (x: number, y: number, z: number) => Math.hypot(y - 21, z - 265) < 5.5 && x > -345
  const found = look(world((x, y, z, block) => (cave(x, y, z) ? AIR : block)))
  expect(found.open.inside).toBeGreaterThan(0.1)
  expect(found.mined[0]).toBeLessThan(0.03)
})

test('a lava lake was there before the ore', () => {
  const found = look(world((x, y, z, block) => (inVein(x, y, z) && x < -308 ? LAVA : block)))
  expect(found.mined).toEqual([0, 0])
  expect(found.left).toBeLessThan(spots(real).size)
})

test("a quarry could be a cave, so it's a range with the truth in it", () => {
  const found = look(world((x, y, z, block) => (inVein(x, y, z) && x < -308 ? AIR : block)))
  const truth = 1 - found.left / spots(real).size
  expect(found.mined[0]).toBeLessThan(truth)
  expect(found.mined[1]).toBeCloseTo(truth, 1)
  expect(minedText(found.mined)).toContain(' to ')
})

test('without the middle, the edges still say which one it is', () => {
  const found = look(
    world((x, _y, z, block) => (x >= -334 && x < -302 && z >= 242 && z < 274 ? AIR : block)),
  )
  expect(found.y).toEqual([17, 25])
})

test('other land than the seed makes says nothing about mining', () => {
  const other = look(
    world(
      (_x, _y, _z, block) => block,
      spots(placements.find((each) => Math.abs(each.y - real.y) > 12)!),
    ),
    { ...type, ores: ['Iron', 'Chalcopyrite', 'Pyrite', 'Copper'] },
  )
  expect(other.y).toBeUndefined()
  expect(other.left).toBeGreaterThan(0)
})

test("where the ground decides the height, it's found by looking", () => {
  const end = Array.from({ length: 64 }, (_, i) =>
    place(type, ids.Chalcopyrite!, vein, SEED, i, undefined),
  )[5]!
  // Far outside the heights the type has.
  const found = look(
    world((_x, _y, _z, block) => block, spots({ ...end, y: 50 })),
    { ...type, heights: [[5, 14]] },
  )
  expect(found).toMatchObject({ y: [49, 57], mined: [0, 0] })
})

test("how nice it is to mine goes by what's in the way", () => {
  const easy = look(world())
  expect(comfortOf(easy, what, isOre)).toMatchObject({ label: 'Easy' })
  const bad = look(
    world((x, y, z, block) =>
      !inVein(x, y, z) || block !== STONE
        ? block
        : x === -308
          ? SPAWNER
          : x % 7 === 0
            ? LAVA
            : x % 3 === 0
              ? GRAVEL
              : block,
    ),
  )
  const { label, reasons } = comfortOf(bad, what, isOre)!
  expect(['Rough', 'Slog']).toContain(label)
  expect(reasons.join()).toMatch(/lava.*gravel.*spawner/)
  const parts = partsOf(bad, what, isOre)
  expect(parts.reduce((sum, part) => sum + part.share, 0)).toBeCloseTo(1)
  expect(parts.find((part) => part.name === "the vein's ore")!.share).toBeCloseTo(
    bad.left / (38 * 53 * 9),
  )
})

test("the save's older ways to write a block's number", () => {
  const land = new Land()
  const [Blocks, Data, Add, BlocksB2Hi] = [
    Buffer.alloc(4096),
    Buffer.alloc(2048),
    Buffer.alloc(2048),
    Buffer.alloc(2048),
  ]
  const at = (3 << 8) | (2 << 4) | 5
  Blocks[at] = 0x2f
  Add[at >> 1] = 0xc0
  BlocksB2Hi[at >> 1] = 0x10
  Data[at >> 1] = 0x70
  land.add(0, 0, { Sections: [{ Y: 1, Blocks, Add, BlocksB2Hi, Data }] })
  expect(land.column(5, 2)!(19)).toBe(0x1c2f * 65536 + 7)
  expect(land.column(5, 2)!(100)).toBe(0)
  expect(land.column(16, 2)).toBeUndefined()
})
