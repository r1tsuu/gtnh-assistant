import { expect, test } from 'bun:test'
import { mkdtemp } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { type Half, Offline, type Recipe, Refused } from '../src/api.js'
import { remembered } from '../src/remembered.js'
import { recipeLine } from '../src/text.js'
import {
  findOres,
  findPlanet,
  fluidText,
  oreText,
  planetText,
  type WorldgenData,
} from '../src/worldgen.js'

const data: WorldgenData = {
  planets: {
    Overworld: { name: 'Overworld', short: 'Ow', tier: 0, ids: [0], veinChance: 100 },
    'The End': {
      name: 'The End',
      short: 'ED',
      tier: 0,
      ids: [1],
      veinChance: 100,
      anyHeight: true,
    },
    EndAsteroid: {
      name: 'Far End Asteroids',
      short: 'EA',
      tier: 0,
      ids: [1],
      veinChance: 100,
      asteroids: true,
    },
    centauribb: { name: 'α Centauri Bb', short: 'CB', tier: 8, ids: [31] },
    moon: { name: 'Moon', short: 'Mo', tier: 1, ids: [28], veinChance: 80 },
  },
  materials: {
    Iron: { name: 'Iron Ore', item: 'gregtech:gt.blockores@32' },
    BandedIron: { name: 'Banded Iron Ore' },
    Ruby: { name: 'Ruby Ore' },
    Tin: { name: 'Tin Ore' },
  },
  veins: [
    {
      id: 'ore.mix.iron',
      name: 'Iron',
      ores: ['Iron', 'BandedIron', 'Iron', 'Tin'],
      weight: 30,
      size: 24,
      density: 2,
      planets: { Overworld: [10, 40], moon: [20, 60] },
    },
    {
      id: 'ore.mix.redstone',
      name: 'Redstone',
      ores: ['Ruby', 'Ruby', 'Tin', 'Tin'],
      weight: 90,
      size: 16,
      density: 3,
      planets: { Overworld: [5, 40], 'The End': [5, 40], EndAsteroid: [5, 40] },
    },
  ],
  small: [{ ore: 'Iron', height: [40, 80], perChunk: 16, planets: ['moon', 'Overworld'] }],
  fluids: {
    'helium-3': { name: 'Helium-3', planets: { moon: { chance: 8333, amount: [0, 425] } } },
    oil: {
      name: 'Oil',
      planets: {
        Overworld: { chance: 2000, amount: [0, 625] },
        moon: { chance: 1667, amount: [10, 20] },
      },
    },
  },
}

test("planets go by name, letters or number, however they're written", () => {
  expect(
    ['moon', 'Mo', '28', 'the end', 'End', 'alpha centauri bb', 'centauri', 'far end'].map((text) =>
      findPlanet(data, text),
    ),
  ).toEqual([
    'moon',
    'moon',
    'moon',
    'The End',
    'The End',
    'centauribb',
    'centauribb',
    'EndAsteroid',
  ])
  expect(() => findPlanet(data, 'o')).toThrow(
    'Overworld, Far End Asteroids, α Centauri Bb, Moon'.slice(0, 9),
  )
  expect(() => findPlanet(data, '99')).toThrow('dimension 99')
  expect(() => findPlanet(data, 'pluto')).toThrow('There are: Overworld')
})

test("an ore's own name wins over the ones that contain it", () => {
  expect(findOres(data, 'iron ore')).toEqual({ ores: ['Iron'], others: ['BandedIron'] })
  expect(findOres(data, 'banded')).toEqual({ ores: ['BandedIron'], others: [] })
  expect(findOres(data, 'gregtech:gt.blockores@32').ores).toEqual(['Iron'])
  expect(findOres(data, 'ore').ores).toEqual([])
})

test('an ore says which veins have it, where, and how likely', () => {
  const text = oreText(data, 'ruby')
  expect(text).toContain(
    'Redstone: top Ruby Ore, middle Tin Ore, bottom Ruby Ore, all through it Tin Ore | size 16, density 3, weight 90',
  )
  expect(text).toContain('Overworld (T0): 75%. Redstone 75% y 5 to 40')
  expect(text).toContain("The End (T0): 100%. Redstone 100% at the ground's height")
  expect(text).toContain('Far End Asteroids (T0): 100%. Redstone 100% in asteroids')
  expect(oreText(data, 'iron')).toContain(
    'Iron Ore: y 40 to 80, up to 16 a chunk, on Overworld (T0), Moon (T1)',
  )
  expect(oreText(data, 'iron', 'moon')).not.toContain('Overworld')
  expect(oreText(data, 'ruby', 'moon')).toContain('No vein on Moon has it.')
  expect(oreText(data, 'redstone vein')).toContain('No ore is called that, but a vein is: Redstone')
  expect(() => oreText(data, 'platinum')).toThrow('get_recipes')
})

test('a fluid lists the best planet first', () => {
  expect(fluidText(data, 'fluid:oil').split('\n').slice(0, 3)).toEqual([
    '## Oil (fluid:oil)',
    'Overworld (T0): 20% of the fields, 0 to 625 L',
    'Moon (T1): 17% of the fields, 10 to 20 L',
  ])
  expect(fluidText(data, 'helium', 'Overworld')).toContain("Not on Overworld. It's on Moon")
  expect(() => fluidText(data, 'honey')).toThrow('Helium-3, Oil')
})

test('a planet has its veins, small ores and fluids', () => {
  const text = planetText(data, 'moon')
  expect(text).toStartWith('Moon (T1, dimension 28). 80% of the places')
  expect(text).toContain('100% Iron: top Iron Ore')
  expect(text).toContain('| y 20 to 60 |')
  expect(text).toContain('Helium-3: 83% of the fields, 0 to 425 L')
  expect(planetText(data, 'centauribb')).toContain('## 0 kinds of veins')
  // Two lists for one dimension, and its number means the first.
  expect(planetText(data, findPlanet(data, '1'))).toContain('also has Far End Asteroids')
})

test('fuels say what they give, and fusion what it needs to start', () => {
  const recipe = (rest: Partial<Recipe>): Recipe => ({
    id: 'a',
    map: 'gregtech:gt.recipe.x',
    inputs: [{ options: ['cell'], count: 1 }],
    outputs: [],
    ticks: 0,
    eut: 0,
    ...rest,
  })
  expect(recipeLine(recipe({ fuel: { eu: 20, fluid: 'fluid:gas' } }), (item) => item)).toEndWith(
    '(burns for 20 EU per L of fluid:gas (fluid:gas))',
  )
  expect(recipeLine(recipe({ fuel: { eu: 24000 } }), (item) => item)).toEndWith(
    '(burns for 24000 EU each)',
  )
  expect(recipeLine(recipe({ ticks: 10, eut: 4096, start: 40_000_000 }), (item) => item)).toEndWith(
    '(0.5 s, 4096 EU/t IV, needs 40000000 EU stored to start)',
  )
  expect(recipeLine(recipe({ ticks: 20, eut: 120, special: 1800 }), (item) => item)).toEndWith(
    '(1 s, 120 EU/t MV, special 1800)',
  )
  expect(recipeLine(recipe({}), (item) => item)).toEndWith('-> ')
})

test("the server's lists are still there when it's off, and an error of its own isn't hidden", async () => {
  const folder = await mkdtemp(join(tmpdir(), 'gtnh-remembered-'))
  const half = (answer: () => unknown) => ({ call: async () => answer() }) as unknown as Half
  const fail = (error: Error) =>
    half(() => {
      throw error
    })
  const off = fail(new Offline("The server isn't running"))
  await expect(remembered(off, '/a', 'biomes', folder)).rejects.toThrow('needed once')
  expect(
    await remembered<{ a: number }>(
      half(() => ({ a: 1 })),
      '/a',
      'biomes',
      folder,
    ),
  ).toEqual({ data: { a: 1 }, old: false })
  expect(await remembered<{ a: number }>(off, '/a', 'biomes', folder)).toEqual({
    data: { a: 1 },
    old: true,
  })
  expect((await remembered(fail(new Refused(404, 'older')), '/a', 'biomes', folder)).old).toBe(true)
  await expect(remembered(off, '/b', 'biomes', folder)).rejects.toThrow('needed once')
  await expect(
    remembered(fail(new Refused(500, 'broken')), '/a', 'biomes', folder),
  ).rejects.toThrow('broken')
})
