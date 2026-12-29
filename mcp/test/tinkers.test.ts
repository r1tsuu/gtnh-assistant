import { expect, test } from 'bun:test'
import type { Recipe } from '../src/api.js'
import {
  type Attempt,
  changes,
  combinations,
  fill,
  type Kind,
  machineTier,
  newTools,
  type Option,
  type Part,
  type Parts,
  score,
  type Shop,
  type Stats,
  swaps,
  uses,
  varied,
  waysTo,
  wayTo,
  worthTrying,
  xpText,
} from '../src/tinkers.js'

const pickaxe: Kind = {
  key: 'TConstruct:pickaxe',
  name: 'Pickaxe',
  traits: ['harvest'],
  roles: [
    { role: 'head', part: 'Pickaxe Head', counts: 'head' },
    { role: 'handle', part: 'Tool Rod', counts: 'handle' },
    { role: 'accessory', part: 'Binding', counts: 'none' },
  ],
  area: [1, 1, 1],
}
const [WOOD, IRON, FLINT, PAPER, STEEL, DAMASCUS, BONE] = [0, 2, 3, 9, 16, 1634, 5]
const material = (
  name: string,
  durability: number,
  speed: number,
  attack: number,
  level: number,
  handle: number,
  reinforced = 0,
  ability?: string,
) => ({
  name,
  durability,
  speed,
  attack,
  level,
  handle,
  reinforced,
  stonebound: 0,
  ...(ability && { ability }),
})
const part = (
  item: string,
  name: string,
  id: number,
  role: 'accessory' | 'handle' | 'head',
  way: Partial<Part> = {},
): Part => ({ key: `TConstruct:${item}@${id}`, name, material: id, roles: [role], ...way })
const head = (id: number, name: string, way: Partial<Part>) =>
  part('pickaxeHead', `${name} Pickaxe Head`, id, 'head', way)
const cast = (fluid: string, pattern: number) => ({
  casting: [
    { fluid, amount: 144, cast: `clay@${pattern}`, consumed: true },
    { fluid, amount: 144, cast: `cast@${pattern}` },
  ],
})
const built = (cost: number) => ({ builder: [{ pattern: 'pattern@1', cost }] })

const flint = head(FLINT, 'Flint', built(2))
const iron = head(IRON, 'Iron', cast('iron', 2))
const steel = head(STEEL, 'Steel', cast('steel', 2))
const damascus = head(DAMASCUS, 'Damascus Steel', {})
const rods = [
  part('toolRod', 'Wooden Tool Rod', WOOD, 'handle', built(1)),
  part('toolRod', 'Iron Tool Rod', IRON, 'handle', cast('iron', 1)),
  part('toolRod', 'Bone Tool Rod', BONE, 'handle', built(1)),
]
const bindings = [
  part('binding', 'Wooden Binding', WOOD, 'accessory', built(1)),
  part('binding', 'Paper Binding', PAPER, 'accessory', built(1)),
  part('binding', 'Iron Binding', IRON, 'accessory', cast('iron', 9)),
]

const all: Parts = {
  tool: pickaxe.key,
  parts: [flint, iron, steel, damascus, ...rods, ...bindings],
  materials: {
    [WOOD]: material('Wooden', 38, 1.5, 1, 0, 1),
    [IRON]: material('Iron', 188, 6, 3, 3, 1.2, 1),
    [FLINT]: material('Flint', 113, 4, 2, 1, 0.5),
    [PAPER]: material('Paper', 22, 0.5, 0, 0, 0.1, 0, 'Writable'),
    [STEEL]: material('Steel', 300, 7, 3, 5, 1.3, 2),
    [DAMASCUS]: material('Damascus Steel', 1500, 8, 5, 5, 5, 2),
    [BONE]: material('Bone', 50, 1, 1, 0, 1),
  },
  builds: {
    [WOOD]: [
      { item: 'planks@*', value: 2 },
      { item: 'minecraft:stick@0', value: 1 },
    ],
    [FLINT]: [{ item: 'flint@0', value: 2 }],
    [PAPER]: [{ item: 'paper@0', value: 2 }],
    [BONE]: [{ item: 'bone@0', value: 2 }],
  },
  melts: {
    iron: [
      { item: 'ironblock@0', amount: 1296 },
      { item: 'iron@0', amount: 144 },
      { item: 'ironnugget@0', amount: 16 },
    ],
    steel: [{ item: 'steel@0', amount: 144 }],
  },
}
const extruder: Recipe = {
  id: 'x',
  map: 'gregtech:gt.recipe.extruder',
  inputs: [
    { options: ['damascus@0'], count: 1 },
    { options: ['cast@2'], count: 1, kept: true },
  ],
  outputs: [{ item: damascus.key, count: 1 }],
  ticks: 2560,
  eut: 120,
}

const shop = (stock: Record<string, number>, more: Partial<Shop> = {}): Shop => ({
  stock: new Map(Object.entries(stock)),
  machines: [],
  smeltery: true,
  name: (item) => item,
  mapName: () => 'Extruder',
  variants: (option) => (option === 'planks@*' ? ['planks@0', 'planks@1'] : [option]),
  recipes: { [damascus.key]: [extruder] },
  ...more,
})

const stats = (more: Partial<Stats> = {}): Stats => ({
  tool: pickaxe.key,
  name: 'Iron Pickaxe',
  materials: {
    head: { id: IRON, name: 'Iron' },
    handle: { id: WOOD, name: 'Wooden' },
    accessory: { id: WOOD, name: 'Wooden' },
  },
  durability: 188,
  damage: 0,
  reinforced: 1,
  stonebound: 0,
  speed: 6,
  attack: 4,
  area: [1, 1, 1],
  slots: 0,
  level: 3,
  levelName: '03-Tin',
  boosted: 3,
  boostedName: '03-Tin',
  toolLevel: 4,
  xp: 100,
  xpNeeds: 756,
  slotLevel: 5,
  slotXp: 656,
  effects: [],
  ...more,
})

/** Like the game, but only as far as these tests look. */
const game =
  (seen: number[] = []): Attempt =>
  async (tries) => {
    seen.push(tries.length)
    return tries.map(({ build, swap }) => {
      const ids = { head: IRON, handle: WOOD, accessory: WOOD }
      const keys = build ? { head: build[0]!, handle: build[1]!, accessory: build[2]! } : swap!
      for (const [role, key] of Object.entries(keys))
        ids[role as 'head'] = Number(key.split('@')[1])
      const of = (id: number) => all.materials[id]!
      const h = of(ids.head)
      return {
        stats: stats({
          materials: {
            head: { id: ids.head, name: h.name },
            handle: { id: ids.handle, name: of(ids.handle).name },
            accessory: { id: ids.accessory, name: of(ids.accessory).name },
          },
          durability: Math.round(h.durability * of(ids.handle).handle),
          speed: h.speed,
          attack: h.attack + 1, // Only a new head has to be boosted.
          level: build || swap!.head ? Math.max(0, h.level - 1) : h.level,
          boosted: h.level,
          slots: ids.accessory === PAPER ? 1 : 0,
          reinforced: Math.max(
            h.reinforced,
            of(ids.handle).reinforced,
            of(ids.accessory).reinforced,
          ),
        }),
      }
    })
  }

test("a machine's tier is in its name", () => {
  expect(machineTier('Basic Extruder', 'Extruder')).toBe(1)
  expect(machineTier('Advanced Extruder', 'Extruder')).toBe(2)
  expect(machineTier('Advanced Extruder III', 'Extruder')).toBe(4)
  expect(machineTier('Elite Extruder II', 'Extruder')).toBe(7)
  expect(machineTier('Industrial Extrusion Machine', 'Extruder')).toBeGreaterThan(9)
  expect(machineTier('Basic Bending Machine', 'Extruder')).toBeUndefined()
})

test("the ways to a part go by what's owned", () => {
  expect(wayTo(steel, all, shop({ 'steel@0': 1, 'cast@2': 1 }))).toMatchObject({
    how: 'casting',
    lacks: [],
    also: [],
    uses: [{ item: 'steel@0', count: 1 }],
  })
  expect(wayTo(steel, all, shop({ 'steel@0': 1 }))).toMatchObject({ lacks: [], also: ['cast@2'] })
  expect(wayTo(steel, all, shop({ 'steel@0': 1 }, { smeltery: false }))!.lacks).toEqual([
    'a smeltery',
  ])
  expect(wayTo(steel, all, shop({}))!.lacks).toEqual(['1 steel@0'])
  expect(wayTo(steel, all, shop({ [steel.key]: 1 }, { smeltery: false }))).toMatchObject({
    how: 'have',
    lacks: [],
  })
  // An ingot rather than a block, and nuggets when there's nothing else.
  expect(wayTo(iron, all, shop({ 'ironblock@0': 5, 'iron@0': 1 }))!.uses).toEqual([
    { item: 'iron@0', count: 1 },
  ])
  expect(wayTo(iron, all, shop({ 'ironblock@0': 5, 'ironnugget@0': 9 }))!.uses).toEqual([
    { item: 'ironnugget@0', count: 9 },
  ])
  expect(wayTo(rods[0]!, all, shop({ 'planks@1': 3 }))!.uses).toEqual([
    { item: 'planks@1', count: 1 },
  ])
  expect(wayTo(rods[0]!, all, shop({ 'minecraft:stick@0': 3 }))).toMatchObject({
    how: 'have',
    uses: [{ item: 'minecraft:stick@0', count: 1 }],
  })
})

test('a GregTech part takes a machine of its voltage', () => {
  const stock = { 'damascus@0': 1, 'cast@2': 1 }
  expect(wayTo(damascus, all, shop(stock, { machines: ['Basic Extruder'] }))!.lacks).toEqual([
    'an MV Extruder',
  ])
  expect(wayTo(damascus, all, shop(stock, { machines: ['Advanced Extruder'] }))).toMatchObject({
    how: 'machine',
    lacks: [],
    also: [],
  })
  expect(
    wayTo(damascus, all, shop({ 'cast@2': 1 }, { machines: ['Advanced Extruder II'] }))!.lacks,
  ).toEqual(['1 damascus@0'])
})

test('nothing is used for two parts', () => {
  const two = waysTo([iron, rods[1]!], all, shop({ 'iron@0': 1 }))
  expect(two.map((way) => way!.lacks.length)).toEqual([0, 1])
  expect(
    waysTo([iron, rods[1]!], all, shop({ 'iron@0': 2 })).every((way) => !way!.lacks.length),
  ).toBe(true)
})

test('only parts that are best at something are tried', () => {
  expect(worthTrying([flint, iron, steel, damascus], 'head', all)).toEqual([damascus])
  expect(worthTrying([flint, iron], 'head', all)).toEqual([iron])
  // Wood and bone are the same here, and the first one stays. Paper gives a slot, so it does too.
  expect(worthTrying([rods[0]!, rods[2]!], 'handle', all)).toEqual([rods[0]!])
  expect(worthTrying(bindings, 'none', all).map((each) => each.material)).toEqual([PAPER, IRON])
})

test('too many combinations lose the last of the longest list', () => {
  const list = (count: number) =>
    Array.from({ length: count }, (_, i) => part('binding', `${i}`, i, 'accessory'))
  const some = combinations([list(20), list(3), list(3)], 100)
  expect(some.length).toBe(99)
  expect(Math.max(...some.map(([first]) => first!.material))).toBe(10)
  expect(combinations([list(2), list(3)]).length).toBe(6)
})

test("the best new tool from what's there", async () => {
  const stock = { 'steel@0': 2, 'iron@0': 2, 'flint@0': 4, 'planks@0': 8, 'paper@0': 1 }
  const { builds, empty } = await newTools(
    { kind: pickaxe, all, shop: shop(stock), goal: 'balanced', owned: true },
    game(),
  )
  expect(empty).toEqual([])
  expect(builds[0]!.parts.map((each) => each.name)).toEqual([
    'Steel Pickaxe Head',
    'Iron Tool Rod',
    'Paper Binding',
  ])
  expect(builds.every((build) => build.ways.every((way) => !way!.lacks.length))).toBe(true)
  // One ingot of iron isn't enough for a rod and a binding.
  const less = await newTools(
    { kind: pickaxe, all, shop: shop({ ...stock, 'iron@0': 1 }), goal: 'balanced', owned: true },
    game(),
  )
  expect(
    less.builds.some(
      (build) => build.parts[1]!.material === IRON && build.parts[2]!.material === IRON,
    ),
  ).toBe(false)
  const none = await newTools(
    { kind: pickaxe, all, shop: shop({ 'steel@0': 1 }), goal: 'balanced', owned: true },
    game(),
  )
  expect(none).toMatchObject({ builds: [], empty: ['handle', 'accessory'] })
})

test('asking for materials compares all of them', async () => {
  const allowed = (each: { name: string }) =>
    ['Flint', 'Damascus Steel', 'Wooden'].includes(each.name)
  const { builds } = await newTools(
    { kind: pickaxe, all, shop: shop({}), goal: 'balanced', owned: false, allowed },
    game(),
  )
  expect(varied(builds, 5).map((build) => build.stats.materials.head!.name)).toEqual([
    'Damascus Steel',
    'Flint',
  ])
  expect(builds[0]!.ways[0]!.lacks).toEqual(['1 damascus@0', 'an MV Extruder'])
})

test('a pickaxe that mines less than the one now is worse, however fast', () => {
  const now = stats({ level: 5, boosted: 5 })
  const fast = stats({ speed: 10, level: 2, boosted: 3 })
  expect(score(fast, pickaxe, 'balanced', now)).toBeLessThan(score(now, pickaxe, 'balanced', now))
  expect(score(fast, pickaxe, 'balanced')).toBeLessThan(score(fast, pickaxe, 'speed'))
  expect(uses({ durability: 300, reinforced: 2 })).toBeCloseTo(375)
  expect(uses({ durability: 1, reinforced: 10 })).toBeGreaterThan(1e6)
})

test("swaps leave out the material that's on it, and pay for all at once", async () => {
  const now = stats()
  const search = { kind: pickaxe, all, goal: 'balanced' as const, owned: true, now, ref: 'slot:0' }
  const { found, together } = await swaps(
    { ...search, shop: shop({ 'steel@0': 1, 'iron@0': 2, 'planks@0': 1 }) },
    game(),
  )
  expect(found.map((swap) => swap.part.name)).not.toContain('Wooden Tool Rod')
  expect(found[0]!.part).toBe(steel)
  expect(together!.swaps.map((swap) => swap.part.name)).toContain('Iron Tool Rod')
  const { together: poor } = await swaps(
    { ...search, shop: shop({ 'ironnugget@0': 9, 'steel@0': 0, 'planks@0': 1 }) },
    game(),
  )
  expect(poor).toBeUndefined()
})

test('free slots go to what helps most, and an item is used once', async () => {
  const option = (item: string, count: number, slots: number, more: Partial<Stats>): Option => ({
    id: item,
    key: item,
    items: [{ item, name: item, count }],
    slots,
    stats: stats(more),
  })
  const asked: string[][] = []
  const attempt: Attempt = async ([only]) => {
    const added = only!.add ?? []
    asked.push(added)
    const slots = 2 - added.length
    const speed = 6 + 4 * added.filter((id) => id === 'redstone').length
    return [
      {
        options: [
          option('redstone', 50, 1, { speed: speed + 4, slots: slots - 1 }),
          option('quartz', 72, 1, { speed, attack: 8, slots: slots - 1 }),
          option('emerald', 1, 1, { speed, durability: 282, slots: slots - 1 }),
          option('moss', 1, 1, { speed, slots: slots - 1, effects: ['Auto-Repair'] }),
        ],
      },
    ]
  }
  const start = { tool: 'slot:0' }
  const now = stats({ slots: 2 })
  const rich = await fill(
    start,
    now,
    pickaxe,
    'speed',
    shop({ redstone: 100, emerald: 1 }),
    true,
    attempt,
  )
  expect(rich.steps.map((step) => step.option.id)).toEqual(['redstone', 'redstone'])
  expect(asked).toEqual([[], ['redstone']])
  const poor = await fill(
    start,
    now,
    pickaxe,
    'speed',
    shop({ redstone: 60, emerald: 1 }),
    true,
    attempt,
  )
  expect(poor.steps.map((step) => step.option.id)).toEqual(['redstone', 'emerald'])
  expect(
    (await fill(start, now, pickaxe, 'speed', shop({ quartz: 72 }), true, attempt)).steps,
  ).toEqual([])
})

test("only what's different is told", () => {
  const now = stats()
  const steeled = stats({
    speed: 7,
    durability: 360,
    level: 4,
    levelName: '04-Redstone',
    boosted: 5,
    boostedName: '05-Obsidian',
    boostXp: 200,
    boostNeeds: 800,
  })
  expect(changes(now, steeled, pickaxe)).toBe(
    'speed 6 -> 7, durability 188 -> 360, mining level 3 -> 4, 5 (Obsidian) once boosted (600 XP of mining, or a mob head)',
  )
  expect(changes(now, now, pickaxe)).toBe('none of the numbers')
  expect(xpText(steeled)).toBe(
    'Tool level 4, 100 of 756 XP; the next slot comes at level 5, 656 XP away; the mining level boost needs 600 more XP of mining, or a mob head.',
  )
})
