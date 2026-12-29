import { expect, test } from 'bun:test'
import {
  type Biome,
  biomeAt,
  type Biomes,
  biomeText,
  colorsOf,
  compass,
  extent,
  findBiomes,
  forestryClimate,
  type Ground,
  paint,
  patches,
  REGION,
  REST,
  sameName,
  within,
} from '../src/biomes.js'

const biome = (name: string, types: string[] = [], temperature = 0.5, rainfall = 0.5): Biome => ({
  name,
  types,
  temperature,
  rainfall,
  weather: 'rain',
  mobs: {},
})
const known: Biomes = {
  0: biome('Ocean', ['ocean']),
  37: biome('Mesa', ['mesa', 'dry'], 2, 0),
  39: biome('Mesa Plateau', ['mesa', 'dry'], 2, 0),
  200: biome('Ocean', ['ocean']),
}

/** Fills blocks from one corner to the other, both included. */
function fill(ground: Ground, id: number, [x0, z0]: [number, number], [x1, z1]: [number, number]) {
  for (let z = z0; z <= z1; z++)
    for (let x = x0; x <= x1; x++) {
      const key = `${x >> 9},${z >> 9}`
      if (!ground.has(key)) ground.set(key, new Uint16Array(REGION * REGION))
      ground.get(key)![(z & 511) * REGION + (x & 511)] = id + 1
    }
}

test('a patch goes on across four regions, and knows its size, edges, nearest spot and middle', () => {
  const ground: Ground = new Map()
  fill(ground, 37, [-20, -10], [19, 29])
  fill(ground, 0, [100, 100], [103, 103])
  const [sea, mesa] = patches(ground, (id) => id, [10, 200]).sort((a, b) => a.blocks - b.blocks)
  expect(mesa).toEqual({
    id: 37,
    blocks: 1600,
    nearest: [10, 29],
    away: 171,
    x: [-20, 19],
    z: [-10, 29],
    room: { x: -1, z: 9, size: 40 },
  })
  expect(sea).toMatchObject({ id: 0, blocks: 16, nearest: [100, 103] })
  expect(biomeAt(ground, -20, -10)).toBe(37)
  expect(biomeAt(ground, -21, -10)).toBeUndefined()
  expect(biomeAt(ground, 5000, 5000)).toBeUndefined()
})

test('arms that only meet at the end, and corners that touch, are one patch', () => {
  const ground: Ground = new Map()
  // A U over the edge between two regions, and a block at its corner.
  fill(ground, 1, [500, 0], [501, 20])
  fill(ground, 1, [520, 0], [521, 20])
  fill(ground, 1, [500, 21], [521, 22])
  fill(ground, 1, [522, 23], [522, 23])
  // To the north east of a region's last column.
  fill(ground, 2, [1023, 512], [1023, 512])
  fill(ground, 2, [1024, 511], [1024, 511])
  expect(
    patches(ground, (id) => id)
      .map(({ id, blocks }) => [id, blocks] as const)
      .sort(([a], [b]) => a - b),
  ).toEqual([
    [1, 42 * 2 + 44 + 1],
    [2, 2],
  ])
})

test('the sizes add up to every block, whatever the shape', () => {
  const ground: Ground = new Map()
  let seed = 7
  const next = () => (seed = (seed * 48271) % 2147483647)
  for (const key of ['0,0', '1,0', '0,1', '-1,0'])
    ground.set(
      key,
      new Uint16Array(REGION * REGION).map(() => next() % 3),
    )
  const all = patches(ground, (id) => id)
  const count = [...ground.values()].reduce((sum, region) => sum + region.filter(Boolean).length, 0)
  expect(all.reduce((sum, { blocks }) => sum + blocks, 0)).toBe(count)
  for (const { id, nearest, room } of all)
    expect([biomeAt(ground, ...nearest), biomeAt(ground, room.x, room.z)]).toEqual([id, id])
})

test('biomes with the same name count as one', () => {
  const ground: Ground = new Map()
  fill(ground, 0, [0, 0], [9, 9])
  fill(ground, 200, [10, 0], [19, 9])
  expect(patches(ground, sameName(known))).toMatchObject([{ id: 0, blocks: 200 }])
  expect(sameName(known)(999)).toBe(999)
})

test("only what's inside an area is left", () => {
  const ground: Ground = new Map()
  fill(ground, 37, [-100, -100], [100, 100])
  const cut = within(ground, { x: -5, z: 3, width: 10, height: 4 })
  expect(patches(cut, (id) => id)).toMatchObject([{ blocks: 40, x: [-5, 4], z: [3, 6] }])
  expect(cut.size).toBe(2)
  expect(biomeAt(ground, -100, -100)).toBe(37)
  const chunks: Ground = new Map()
  fill(chunks, 1, [-32, 16], [-17, 31])
  fill(chunks, 1, [512, 48], [527, 63])
  expect(extent(chunks)).toEqual({ x: -32, z: 16, width: 560, height: 48 })
})

test('a name finds its biome first, then a type or a climate does', () => {
  expect(findBiomes(known, 'Mesa')).toEqual({ ids: [37, 39], by: 'name' })
  expect(findBiomes(known, 'mesa plateau')).toEqual({ ids: [39], by: 'whole' })
  expect(findBiomes(known, 'ocean')).toEqual({ ids: [0, 200], by: 'whole' })
  expect(findBiomes(known, 'hot, arid')).toEqual({ ids: [37, 39], by: 'type' })
  expect(findBiomes(known, 'volcano').ids).toEqual([])
  expect(findBiomes(known, ' ').ids).toEqual([])
})

test('the climate is what Forestry makes of it', () => {
  const climate = (temperature: number, rainfall: number, types: string[] = []) =>
    Object.values(forestryClimate(biome('x', types, temperature, rainfall)))
  expect(climate(2, 0)).toEqual(['Hot', 'Arid'])
  expect(climate(1, 0.3)).toEqual(['Warm', 'Normal'])
  expect(climate(0.85, 0.86)).toEqual(['Normal', 'Damp'])
  expect(climate(0.35, 0.85)).toEqual(['Cold', 'Normal'])
  expect(climate(0, 1)).toEqual(['Icy', 'Damp'])
  expect(climate(2, 0, ['nether'])).toEqual(['Hellish', 'Arid'])
})

test('everything about a biome, with its mobs by how common they are', () => {
  const text = biomeText(37, {
    ...known[37]!,
    ground: 'Red Sand',
    weather: 'none',
    mobs: { monster: { Witch: 5, Zombie: 95 }, waterCreature: { Squid: 10 } },
  })
  expect(text).toContain('## Mesa (biome 37)\nTemperature 2, rainfall 0, no rain or snow\n')
  expect(text).toContain('Hot, humidity Arid')
  expect(text).toContain('Ground: Red Sand\nMonsters: Zombie 95%, Witch 5%\nIn water: Squid 100%')
})

test('biomes get colors of their own, until those run out', () => {
  const colors = colorsOf([0, 37, 39], known)
  expect(colors.get(0)).toBe('#4c8dff')
  expect(new Set(colors.values()).size).toBe(3)
  const many = colorsOf(
    Array.from({ length: 40 }, (_, i) => i + 1000),
    known,
  )
  expect(many.get(1039)).toBe(REST)
  const region = new Uint16Array(REGION * REGION)
  region[1] = 1
  const pixels = paint(region, () => '#4c8dff')
  expect(Array.from(pixels.slice(0, 8))).toEqual([0, 0, 0, 0, 0x4c, 0x8d, 0xff, 255])
})

test('north is up on the map', () => {
  expect(
    [
      [0, -9],
      [9, -9],
      [9, 1],
      [9, 9],
      [1, 9],
      [-9, 9],
      [-9, 0],
      [-9, -9],
    ].map((to) => compass([0, 0], to as [number, number])),
  ).toEqual(['north', 'northeast', 'east', 'southeast', 'south', 'southwest', 'west', 'northwest'])
})
