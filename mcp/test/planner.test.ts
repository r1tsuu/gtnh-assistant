import { expect, test } from 'bun:test'
import type { Recipe } from '../src/api.js'
import { type Setup, tight, type Tried } from '../src/machines.js'
import { type Book, broughtIn, leftOver, loops, planBuild, planRate } from '../src/planner.js'
import { rateText } from '../src/text.js'

let next = 0
type Part = [item: string | string[], count: number, extra?: object]
const recipe = (
  map: string,
  inputs: Part[],
  outputs: [string, number, number?][],
  extra: Partial<Recipe> = {},
): Recipe => ({
  id: `r${next++}`,
  map,
  inputs: inputs.map(([options, count, more]) => ({ options: [options].flat(), count, ...more })),
  outputs: outputs.map(([item, count, chance]) => ({ item, count, ...(chance && { chance }) })),
  ...extra,
})
const book = (recipes: Recipe[], ores: Record<string, string[]> = {}): Book => ({
  make: async (item) =>
    recipes.filter((each) => each.outputs.some((output) => output.item === item)),
  use: async (item) =>
    recipes.filter((each) =>
      each.inputs.some((input) => !input.kept && input.options.includes(item)),
    ),
  name: (item) => item,
  ores: (item) => ores[item] ?? [],
})
const row = (rows: { item: string }[], item: string) => rows.find((each) => each.item === item)

test('needs from two places are added up before rounding', async () => {
  const plan = await planBuild(
    { targets: [{ item: 'machine', count: 1 }] },
    book([
      recipe(
        'crafting',
        [
          ['frame', 1],
          ['screw', 3],
        ],
        [['machine', 1]],
      ),
      recipe(
        'crafting',
        [
          ['screw', 3],
          ['plate', 2],
        ],
        [['frame', 1]],
      ),
      recipe('crafting', [['rod', 1]], [['screw', 4]]),
    ]),
  )
  expect(plan.steps.map((step) => [step.item, step.times])).toEqual([
    ['screw', 2],
    ['frame', 1],
    ['machine', 1],
  ])
  expect(row(plan.raw, 'rod')).toMatchObject({ need: 2, have: 0 })
  expect(plan.extra).toEqual([{ item: 'screw', count: 2 }])
})

test('each owned stack is used once, whatever asks for it', async () => {
  const plan = await planBuild(
    {
      targets: [{ item: 'box', count: 1 }],
      stock: new Map([
        ['oak', 3],
        ['spruce', 2],
      ]),
    },
    book([
      recipe(
        'crafting',
        [
          [['oak', 'spruce'], 4],
          ['lid', 1],
        ],
        [['box', 1]],
      ),
      recipe('crafting', [['spruce', 3]], [['lid', 1]]),
    ]),
  )
  expect(row(plan.raw, 'oak')).toMatchObject({ need: 4, have: 4 })
  expect(row(plan.raw, 'spruce')).toMatchObject({ need: 3, have: 1 })
})

test('a target is made even when one is owned', async () => {
  const plan = await planBuild(
    { targets: [{ item: 'box', count: 1 }], stock: new Map([['box', 1]]) },
    book([recipe('crafting', [['oak', 4]], [['box', 1]])]),
  )
  expect(plan.steps[0]).toMatchObject({ item: 'box', times: 1 })
})

test('tools are needed once and buckets come back', async () => {
  const plan = await planBuild(
    { targets: [{ item: 'brick', count: 5 }], stock: new Map([['hammer', 1]]) },
    book([
      recipe(
        'crafting',
        [
          ['clay', 2],
          ['hammer', 1, { kept: true }],
          ['water', 1, { leaves: 'bucket' }],
        ],
        [['brick', 1]],
      ),
    ]),
  )
  expect(plan.tools).toEqual([{ item: 'hammer', need: 1, have: 1 }])
  expect(plan.back).toEqual([{ item: 'bucket', count: 5 }])
})

test('a bucket that comes back is made once per batch', async () => {
  const plan = await planBuild(
    { targets: [{ item: 'wall', count: 100 }] },
    book([
      recipe('crafting', [['mud', 1, { leaves: 'bucket' }]], [['wall', 1]]),
      recipe(
        'crafting',
        [
          ['bucket', 1],
          ['dirt', 1],
        ],
        [['mud', 1]],
      ),
      recipe('crafting', [['iron', 3]], [['bucket', 1]]),
    ]),
  )
  expect(plan.reused).toEqual([{ item: 'bucket', uses: 100, need: 16 }])
  expect(row(plan.raw, 'iron')).toMatchObject({ need: 48 })
})

test('a recipe whose parts nothing makes comes after one that works', async () => {
  const recipes = [
    recipe('crafting', [['relic', 1]], [['brick', 4]]),
    recipe('smelting', [['clay', 1]], [['brick', 1]]),
    recipe('crafting', [['mud', 1]], [['clay', 1]]),
  ]
  const ask = (list: Recipe[], stock?: Map<string, number>) =>
    planBuild({ targets: [{ item: 'brick', count: 4 }], ...(stock && { stock }) }, book(list))
  expect((await ask(recipes)).raw).toMatchObject([{ item: 'mud', need: 4 }])
  expect((await ask(recipes, new Map([['relic', 1]]))).raw).toMatchObject([
    { item: 'relic', need: 1, have: 1 },
  ])
  expect((await ask(recipes.slice(0, 1))).raw).toMatchObject([{ item: 'relic', need: 1 }])
})

test('a loop ends in a raw item', async () => {
  const plan = await planBuild(
    { targets: [{ item: 'a', count: 9 }] },
    book([recipe('crafting', [['b', 1]], [['a', 9]]), recipe('crafting', [['a', 9]], [['b', 1]])]),
  )
  expect(plan.raw).toMatchObject([{ item: 'b', need: 1 }])
})

test('planning stops at basic materials unless told to go on', async () => {
  const recipes = book(
    [
      recipe('crafting', [['iron', 2]], [['gear', 1]]),
      recipe('smelting', [['ore', 1]], [['iron', 1]]),
    ],
    { iron: ['ingotIron'], ore: ['oreIron'] },
  )
  const stopped = await planBuild({ targets: [{ item: 'gear', count: 1 }] }, recipes)
  expect(stopped.raw).toMatchObject([{ item: 'iron', need: 2, why: 'a basic material' }])
  const further = await planBuild(
    { targets: [{ item: 'gear', count: 1 }], expand: ['iron'] },
    recipes,
  )
  expect(further.raw).toMatchObject([{ item: 'ore', need: 2 }])
})

test('a choice wins, by map or by ID, and a wrong one is an error', async () => {
  const slow = recipe('gregtech:gt.recipe.lathe', [['bolt', 1]], [['screw', 1]], {
    ticks: 100,
    eut: 4,
  })
  const recipes = book([recipe('crafting', [['bolt', 2]], [['screw', 1]]), slow])
  const ask = (choice?: string) =>
    planBuild(
      { targets: [{ item: 'screw', count: 1 }], ...(choice && { choose: { screw: choice } }) },
      recipes,
    )
  expect((await ask()).raw[0]!.need).toBe(2)
  expect((await ask('lathe')).raw[0]!.need).toBe(1)
  expect((await ask(slow.id)).raw[0]!.need).toBe(1)
  expect(ask('mixer')).rejects.toThrow('no usable recipe mixer')
})

test("recipes that can't be used aren't", async () => {
  const plan = await planBuild(
    { targets: [{ item: 'x', count: 1 }] },
    book([recipe('crafting', [['y', 1]], [['x', 1]], { flags: ['disabled'] })]),
  )
  expect(plan.raw).toMatchObject([{ item: 'x', need: 1, why: 'nothing readable makes it' }])
})

test('chances are averaged, and whole crafts rounded up', async () => {
  const plan = await planBuild(
    { targets: [{ item: 'dust', count: 3 }] },
    book([recipe('gregtech:x', [['ore', 1]], [['dust', 1, 5000]], { ticks: 1, eut: 2 })]),
  )
  expect(plan.steps[0]).toMatchObject({ times: 6, makes: 3 })
})

test('three coke ovens keep up with four blast furnaces', async () => {
  const recipes = book([
    recipe(
      'gregtech:gt.recipe.primitiveblastfurnace',
      [
        ['iron', 1],
        ['coke', 2],
      ],
      [
        ['steel', 1],
        ['ash', 2],
      ],
      { ticks: 4800, eut: 0 },
    ),
    recipe('gregtech:gt.recipe.cokeoven', [['coal', 1]], [['coke', 1]], { ticks: 1800, eut: 0 }),
  ])
  const [steel, coke] = (await planRate({ item: 'steel', machines: 4, make: ['coke'] }, recipes))
    .rates
  expect(steel).toMatchObject({
    perHour: 60,
    uses: [
      { item: 'iron', perHour: 60 },
      { item: 'coke', perHour: 120 },
    ],
  })
  expect(coke!.groups[0]!.machines).toBeCloseTo(3)
  const withCoal = book([
    recipe(
      'gregtech:bbf',
      [
        ['iron', 1],
        ['coal', 4],
      ],
      [['steel', 1]],
      { ticks: 7200, eut: 0 },
    ),
    ...(await recipes.make('steel')),
    ...(await recipes.make('coke')),
  ])
  expect(
    (await planRate({ item: 'steel', machines: 4, make: ['coke'] }, withCoal)).rates.map(
      (rate) => rate.item,
    ),
  ).toEqual(['steel', 'coke'])
  expect(planRate({ item: 'steel', machines: 1, make: ['wood'] }, recipes)).rejects.toThrow(
    'Nothing in the chain uses wood',
  )
})

// Makes a run of 100 ticks out of any recipe for `gear`, with what each machine is like.
const kinds: Record<string, Partial<Tried>> = {
  slow: { eut: 30, parallel: 1 },
  fast: { eut: 480, parallel: 4 },
  steamy: { steam: 60, parallel: 1 },
  broken: { formed: false, errors: ['Missing Energy Hatch'] },
}
const gears = book([
  recipe('gregtech:gt.recipe.press', [['plate', 1]], [['gear', 1]], { ticks: 200, eut: 30 }),
  recipe('gregtech:gt.recipe.lathe', [['rod', 2]], [['gear', 1]], { ticks: 400, eut: 30 }),
  recipe('gregtech:gt.recipe.bender', [['iron', 1]], [['plate', 1]], { ticks: 100, eut: 16 }),
])
const press = (await gears.make('gear')).find(({ map }) => map.endsWith('press'))!
const game = async ({ machine }: Setup, id?: string): Promise<Tried> => {
  if (machine === 'lathe' && id === press.id)
    return { machine, name: machine, failure: "It doesn't run gt.recipe.press recipes" }
  const { parallel = 1, ...rest } = kinds[machine!] ?? { eut: 120, parallel: 1 }
  if (rest.formed === false) return { machine: machine!, name: machine!, ...rest }
  return {
    machine: machine!,
    name: machine!,
    formed: true,
    ticks: 100,
    uses: id === press.id ? { plate: parallel } : { rod: 2 * parallel },
    makes: { gear: parallel },
    parallel,
    ...rest,
  }
}

test('machines of different kinds add up, and say how short they are', async () => {
  const ask = (perHour: number, setups: { machine: string; count?: number }[]) =>
    planRate({ item: 'gear', perHour, setups: { gear: setups } }, gears, game)
  // 720 an hour from each slow one, and 2,880 from a fast one.
  const both = await ask(3000, [
    { machine: 'slow', count: 2 },
    { machine: 'fast', count: 1 },
  ])
  expect(both.rates[0]).toMatchObject({ perHour: 3000, wanted: 3000 })
  expect(both.power.peak).toBe(540)
  expect(both.power.average).toBeCloseTo((540 * 3000) / 4320)
  expect(both.limit).toBeUndefined()

  const short = await ask(5000, [
    { machine: 'slow', count: 2 },
    { machine: 'fast', count: 1 },
  ])
  expect(short.rates[0]).toMatchObject({
    perHour: 4320,
    wanted: 5000,
    uses: [{ item: 'plate', perHour: 4320 }],
  })
  expect(short.limit).toEqual({ item: 'gear', perHour: 4320 })
  expect(rateText(short, (item) => item)).toContain(
    'gear (gear): 4320/h, 680/h SHORT of the 5000 asked for',
  )

  const filled = await ask(5000, [{ machine: 'slow', count: 2 }, { machine: 'fast' }])
  expect(filled.rates[0]!.groups.map(({ built }) => built)).toEqual([2, 2])
  expect(filled.rates[0]!.perHour).toBe(5000)
  expect(ask(5000, [{ machine: 'slow' }, { machine: 'fast' }])).rejects.toThrow(
    'Give a count for all but one',
  )
  // Without a rate, it's what they make together.
  expect(
    (
      await planRate(
        { item: 'gear', setups: { gear: [{ machine: 'slow', count: 2 }] } },
        gears,
        game,
      )
    ).rates[0]!.perHour,
  ).toBe(1440)
})

test("each machine gets a recipe that it runs, and one that can't be used is an error", async () => {
  const mixed = await planRate(
    {
      item: 'gear',
      setups: {
        gear: [
          { machine: 'lathe', count: 1 },
          { machine: 'steamy', count: 1 },
        ],
      },
    },
    gears,
    game,
  )
  expect(mixed.rates[0]!.uses).toEqual([
    { item: 'rod', perHour: 1440 },
    { item: 'plate', perHour: 720 },
  ])
  expect(mixed.power).toMatchObject({ peak: 120, peakSteam: 60 })
  expect(
    planRate({ item: 'gear', setups: { gear: [{ machine: 'broken' }] } }, gears, game),
  ).rejects.toThrow("broken doesn't form: Missing Energy Hatch")
  expect(
    planRate({ item: 'gear', setups: { plate: [{ machine: 'slow' }] } }, gears, game),
  ).rejects.toThrow('An input with setups goes in make too')
})

test('one step can feed two others, and a short one holds up the line', async () => {
  const recipes = book([
    recipe(
      'gregtech:a',
      [
        ['wire', 1],
        ['plate', 2],
      ],
      [['motor', 1]],
      { ticks: 100, eut: 30 },
    ),
    recipe('gregtech:b', [['plate', 1]], [['wire', 2]], { ticks: 100, eut: 8 }),
    recipe('gregtech:c', [['iron', 1]], [['plate', 1]], { ticks: 100, eut: 16 }),
  ])
  const { rates, power, limit } = await planRate(
    { item: 'motor', machines: 2, make: ['plate', 'wire'] },
    recipes,
  )
  expect(rates.map(({ item }) => item)).toEqual(['motor', 'wire', 'plate'])
  expect(rates[2]!.perHour).toBe(3600)
  expect(rates.map(({ groups }) => groups[0]!.built)).toEqual([2, 1, 5])
  expect(power).toMatchObject({ peak: 60 + 8 + 80, average: 60 + 8 + 80 })
  expect(limit).toBeUndefined()

  // One plate machine of the five.
  const slow = await planRate(
    {
      item: 'motor',
      machines: 2,
      make: ['plate', 'wire'],
      setups: { plate: [{ machine: 'x', count: 1 }] },
    },
    recipes,
    async () => ({
      machine: 'x',
      name: 'x',
      formed: true,
      ticks: 100,
      eut: 16,
      uses: { iron: 1 },
      makes: { plate: 1 },
    }),
  )
  expect(slow.limit!.item).toBe('plate')
  expect(slow.limit!.perHour).toBeCloseTo(1440 / 5)

  const round = book([
    recipe('gregtech:a', [['b', 1]], [['a', 1]], { ticks: 1, eut: 1 }),
    recipe('gregtech:b', [['a', 1]], [['b', 1]], { ticks: 1, eut: 1 }),
  ])
  expect(planRate({ item: 'a', make: ['a', 'b'] }, round)).rejects.toThrow('goes in circles')
})

// An engine that makes 2,048 EU/t of 40 L of fuel a second, or three times that of twice as much with oxygen.
const plant = async ({ machine, burns, with: extra }: Setup): Promise<Tried> => {
  if (burns?.item !== 'fluid:fuel')
    return {
      machine: machine!,
      name: 'Engine',
      formed: true,
      failure: 'No valid fuel found',
      wants: ['fluid:lubricant'],
    }
  const boosted = extra?.some(({ item }) => item === 'fluid:oxygen')
  return {
    machine: machine!,
    name: 'Engine',
    formed: true,
    ticks: 20,
    dynamos: 8192,
    generates: boosted ? 6144 : 2048,
    uses: { 'fluid:fuel': boosted ? 80 : 40, ...(boosted && { 'fluid:oxygen': 40 }) },
    makes: { 'fluid:exhaust': 2 },
  }
}
const fuels = book([
  recipe('gregtech:gt.recipe.mixer', [['fluid:oil', 3]], [['fluid:fuel', 1]], {
    ticks: 1,
    eut: 480,
  }),
  recipe('gregtech:gt.recipe.electrolyzer', [['water', 1]], [['fluid:oxygen', 100]], {
    ticks: 20,
    eut: 30,
  }),
])

test("generators make power, and their fuel goes back to where it's from", async () => {
  const setups = {
    power: [
      {
        machine: 'engine',
        burns: { item: 'fluid:fuel' },
        with: [{ item: 'fluid:oxygen' }],
        count: 4,
      },
    ],
  }
  const line = await planRate(
    { item: 'power', make: ['fluid:fuel', 'fluid:oxygen'], setups },
    fuels,
    plant,
  )
  expect(line.rates.map(({ item }) => item)).toEqual(['power', 'fluid:oxygen', 'fluid:fuel'])
  expect(line.rates[0]!.perHour).toBe(4 * 6144 * 72000)
  expect(line.rates[0]!.byproducts).toEqual([{ item: 'fluid:exhaust', perHour: 4 * 2 * 3600 }])
  expect(line.rates[2]!.uses).toEqual([{ item: 'fluid:oil', perHour: 320 * 3600 * 3 }])
  // What they make isn't taken off what the rest of the line uses.
  expect(line.power).toMatchObject({ peak: 16 * 480 + 2 * 30, average: 16 * 480 + 1.6 * 30 })
  const text = rateText(line, (item) => (item === 'power' ? 'Power' : item))
  expect(text).toContain(
    'Power: 24,576 EU/t\n  4 x Engine\n    each makes 6,144 EU/t (3 A EV) on 80 L/s',
  )
  expect(text).toContain('On average that leaves 16,848 EU/t of the 24,576.')
})

test("a power plant can be sized by its EU/t, and says when it's short", async () => {
  const ask = (eut: number, count?: number) =>
    planRate(
      {
        item: 'power',
        perHour: eut * 72000,
        setups: {
          power: [{ machine: 'engine', burns: { item: 'fluid:fuel' }, ...(count && { count }) }],
        },
      },
      fuels,
      plant,
    )
  expect((await ask(5000)).rates[0]!.groups[0]!.built).toBe(3)
  expect(rateText(await ask(5000), String)).toContain('81% of what they can do')
  expect(rateText(await ask(5000, 2), String)).toContain(
    'Power: 4,096 EU/t, 904 EU/t SHORT of the 5,000 asked for',
  )
  expect(planRate({ item: 'power' }, fuels, plant)).rejects.toThrow('Power needs setups')
  expect(
    planRate(
      { item: 'power', setups: { power: [{ machine: 'engine', burns: { item: 'fluid:oil' } }] } },
      fuels,
      plant,
    ),
  ).rejects.toThrow("Engine doesn't start: No valid fuel found. It asked for fluid:lubricant")
  expect(
    planRate(
      {
        item: 'fluid:steam',
        setups: { 'fluid:steam': [{ machine: 'engine', burns: { item: 'fluid:fuel' } }] },
      },
      fuels,
      plant,
    ),
  ).rejects.toThrow("Engine doesn't give fluid:steam")
})

test('a step that makes two things the line needs is there once', async () => {
  const oil = book([
    recipe(
      'gregtech:gt.recipe.mixer',
      [
        ['fluid:light', 5],
        ['fluid:heavy', 1],
      ],
      [['fluid:fuel', 6]],
      { ticks: 20, eut: 120 },
    ),
    recipe(
      'gregtech:gt.recipe.distillationtower',
      [['fluid:oil', 50]],
      [
        ['fluid:heavy', 20],
        ['fluid:light', 50],
        ['fluid:gas', 60],
      ],
      { ticks: 20, eut: 96 },
    ),
  ])
  const ask = (setups = {}) =>
    planRate(
      { item: 'fluid:fuel', perHour: 6000, make: ['fluid:light', 'fluid:heavy'], setups },
      oil,
      async () => ({
        machine: 'tower',
        name: 'Tower',
        formed: true,
        ticks: 20,
        eut: 96,
        uses: { 'fluid:oil': 50 },
        makes: { 'fluid:heavy': 20, 'fluid:light': 50, 'fluid:gas': 60 },
      }),
    )
  const line = await ask()
  expect(line.rates).toHaveLength(2)
  expect(line.rates[1]).toMatchObject({
    item: 'fluid:light',
    perHour: 5000,
    also: [{ item: 'fluid:heavy', perHour: 1000, wanted: 1000 }],
    uses: [{ item: 'fluid:oil', perHour: 5000 }],
  })
  expect(line.rates[1]!.byproducts).toEqual([
    { item: 'fluid:heavy', perHour: 1000 },
    { item: 'fluid:gas', perHour: 6000 },
  ])
  expect(rateText(line, String)).toContain(
    'and from the same machines, fluid:heavy (fluid:heavy): 1000 L/h',
  )
  // Said of either one, the machines are for both.
  for (const item of ['fluid:light', 'fluid:heavy'])
    expect((await ask({ [item]: [{ machine: 'tower' }] })).rates[1]).toMatchObject({
      item: 'fluid:light',
      groups: [{ tried: { name: 'Tower' } }],
      also: [{ item: 'fluid:heavy' }],
    })
  expect(
    (
      await ask({
        'fluid:light': [{ machine: 'tower', count: 1 }],
        'fluid:heavy': [{ machine: 'tower', count: 2 }],
      })
    ).rates,
  ).toHaveLength(3)
})

// Taking the sulfur out of fuel uses hydrogen, and what comes off gives all of it back.
const [cleaning, splitting, scrubbing] = [
  recipe(
    'gregtech:gt.recipe.largechemicalreactor',
    [
      ['fluid:sour', 12000],
      ['fluid:hydrogen', 2000],
    ],
    [
      ['fluid:sweet', 12000],
      ['fluid:sulfide', 1000],
    ],
    { ticks: 160, eut: 30 },
  ),
  recipe(
    'gregtech:gt.recipe.electrolyzer',
    [['fluid:sulfide', 1000]],
    [
      ['sulfur', 1],
      ['fluid:hydrogen', 2000],
    ],
    { ticks: 72, eut: 120 },
  ),
  recipe(
    'gregtech:gt.recipe.largechemicalreactor',
    [
      ['fluid:sulfide', 1000],
      ['fluid:oxygen', 4000],
    ],
    [['fluid:acid', 1000]],
    { ticks: 480, eut: 30 },
  ),
]
const refinery = book([cleaning!, splitting!, scrubbing!])

test("a leftover that's recycled feeds the step it came from", async () => {
  const plain = await planRate({ item: 'fluid:sweet', perHour: 960_000 }, refinery)
  expect(Object.fromEntries(broughtIn(plain))).toEqual({
    'fluid:sour': 960_000,
    'fluid:hydrogen': 160_000,
  })
  // It says so by itself, with the one that covers the most.
  expect(await loops(plain, refinery)).toMatchObject([
    {
      item: 'fluid:sulfide',
      perHour: 80_000,
      recipe: { id: splitting!.id },
      gives: [{ item: 'fluid:hydrogen', perHour: 160_000, share: 1 }],
      also: [],
    },
  ])

  const line = await planRate(
    {
      item: 'fluid:sweet',
      perHour: 960_000,
      recycle: [{ item: 'fluid:sulfide', recipe: splitting!.id }],
    },
    refinery,
  )
  expect(Object.fromEntries(broughtIn(line))).toEqual({ 'fluid:sour': 960_000 })
  expect(Object.fromEntries(leftOver(line))).toEqual({ sulfur: 80 })
  expect(line.rates[1]).toMatchObject({
    item: 'fluid:sulfide',
    recycles: true,
    perHour: 80_000,
    groups: [{ machines: 0.08, built: 1 }],
  })
  expect(await loops(line, refinery)).toEqual([])
  const text = rateText(line, String)
  expect(text).toContain(
    'of that, 160000 L fluid:hydrogen is left over from recycling fluid:sulfide',
  )
  expect(text).toContain('Brought in per hour, for all of it: 960000 L fluid:sour')
  expect(
    planRate({ item: 'fluid:sweet', recycle: [{ item: 'sulfur', recipe: 'nope' }] }, refinery),
  ).rejects.toThrow('No machine recipe nope takes sulfur')
  expect(
    planRate(
      { item: 'fluid:sweet', recycle: [{ item: 'fluid:oxygen', recipe: scrubbing!.id }] },
      refinery,
    ),
  ).rejects.toThrow(
    'Nothing in the line leaves fluid:oxygen (fluid:oxygen) over. What it does leave: fluid:sulfide (fluid:sulfide)',
  )
})

test("leftovers cover a part, all, or more than what's needed", async () => {
  // Each blend takes hydrogen of its own.
  const ask = async (hydrogen: number) => {
    const all = book([
      recipe(
        'gregtech:mixer',
        [
          ['fluid:sweet', 12000],
          ['fluid:hydrogen', hydrogen],
        ],
        [['fluid:blend', 12000]],
        { ticks: 20, eut: 8 },
      ),
      recipe(
        'gregtech:lcr',
        [['fluid:sour', 12000]],
        [
          ['fluid:sweet', 12000],
          ['fluid:sulfide', 1000],
        ],
        { ticks: 160, eut: 30 },
      ),
      splitting!,
    ])
    const line = await planRate(
      {
        item: 'fluid:blend',
        perHour: 12000,
        make: ['fluid:sweet'],
        recycle: [{ item: 'fluid:sulfide', recipe: splitting!.id }],
      },
      all,
    )
    return [broughtIn(line).get('fluid:hydrogen') ?? 0, leftOver(line).get('fluid:hydrogen') ?? 0]
  }
  expect(await ask(5000)).toEqual([3000, 0])
  expect(await ask(2000)).toEqual([0, 0])
  expect(await ask(500)).toEqual([0, 1500])
})

test('a leftover goes straight to a step that can use it, before that one is made', async () => {
  const all = book([
    recipe(
      'gregtech:a',
      [
        ['fluid:acid', 100],
        ['fluid:oxygen', 60],
      ],
      [['end', 1]],
      { ticks: 20, eut: 8 },
    ),
    recipe(
      'gregtech:b',
      [['ore', 1]],
      [
        ['fluid:acid', 100],
        ['fluid:oxygen', 20],
      ],
      { ticks: 20, eut: 8 },
    ),
    recipe('gregtech:c', [['water', 1]], [['fluid:oxygen', 10]], { ticks: 20, eut: 8 }),
  ])
  const line = await planRate(
    {
      item: 'end',
      perHour: 10,
      make: ['fluid:acid', 'fluid:oxygen'],
      choose: { 'fluid:oxygen': 'gregtech:c' },
    },
    all,
  )
  expect(line.rates.find(({ item }) => item === 'fluid:oxygen')).toMatchObject({
    wanted: 400,
    perHour: 400,
  })
  expect(leftOver(line).size).toBe(0)
  // One that gives back more than it takes has no end.
  const magic = [
    recipe(
      'gregtech:d',
      [
        ['ore', 1],
        ['a', 1],
      ],
      [
        ['gem', 1],
        ['b', 1],
      ],
      { ticks: 20 },
    ),
    recipe('gregtech:e', [['b', 1]], [['b2', 2]], { ticks: 20 }),
    recipe('gregtech:f', [['b2', 1]], [['b', 1]], { ticks: 20 }),
  ]
  expect(
    planRate(
      {
        item: 'gem',
        perHour: 1,
        recycle: [
          { item: 'b', recipe: magic[1]!.id },
          { item: 'b2', recipe: magic[2]!.id },
        ],
      },
      book(magic),
    ),
  ).rejects.toThrow('grows with every turn')
})

test('steps with the same setup can take turns in one machine', async () => {
  const circuit = (n: number): Part => [`Programmed Circuit ${n}`, 1, { kept: true }]
  const lcr = 'gregtech:gt.recipe.largechemicalreactor'
  const all = book([
    recipe(lcr, [['fluid:b', 10], circuit(24)], [['fluid:a', 10]], { ticks: 20, eut: 30 }),
    recipe(lcr, [['fluid:c', 10], circuit(1)], [['fluid:b', 10]], { ticks: 20, eut: 30 }),
    recipe(lcr, [['fluid:d', 10], circuit(4)], [['fluid:c', 10]], { ticks: 20, eut: 30 }),
    // What would come out if all of that were in one bus.
    ...[
      ['fluid:d', 24],
      ['fluid:d', 1],
      ['fluid:c', 24],
      ['fluid:c', 4],
      ['fluid:b', 4],
    ].map(([item, n]) =>
      recipe(lcr, [[item as string, 10], circuit(n as number)], [['fluid:mess', 10]], {
        ticks: 20,
        eut: 30,
      }),
    ),
  ])
  const tries: Setup[] = []
  const game = async (setup: Setup, id?: string): Promise<Tried> => {
    tries.push(setup)
    const [out, use] = [{ 'fluid:a': 'fluid:b', 'fluid:b': 'fluid:c', 'fluid:c': 'fluid:d' }, id]
    const made = (Object.keys(out) as (keyof typeof out)[]).find((key) => key === names[use!])!
    return {
      machine: 'lcr',
      name: 'Large Chemical Reactor',
      formed: true,
      ticks: 20,
      eut: 480,
      uses: { [out[made]]: 100 },
      makes: { [made]: 100 },
      hatches: {
        'Energy Hatch': 1,
        'Input Hatch': 1,
        'Input Bus': 1,
        'Output Hatch': 1,
        Maintenance: 1,
      },
      ...((setup.hatches ?? []).reduce((sum, { count }) => sum + count, 0) > (setup.size ?? 99) && {
        noRoomFor: { 'Input Hatch': 1 },
      }),
    }
  }
  const names: Record<string, string> = {}
  for (const item of ['fluid:a', 'fluid:b', 'fluid:c'])
    for (const { id } of await all.make(item)) names[id] = item
  // Each is busy a tenth of the time.
  const ask = (setup: Setup & { count?: number }, share?: string[][] | true, perHour = 36_000) =>
    planRate(
      {
        item: 'fluid:a',
        perHour,
        make: ['fluid:b', 'fluid:c'],
        setups: Object.fromEntries(
          ['fluid:a', 'fluid:b', 'fluid:c'].map((item) => [item, [setup]]),
        ),
        ...(share && { share }),
      },
      all,
      game,
    )

  const could = await ask({ machine: 'lcr' })
  expect(could.pools).toMatchObject([{ isUsed: false, built: 1 }])
  expect(could.power.peak).toBe(3 * 480)
  expect(rateText(could, String)).toContain(
    'Could share: 1 x Large Chemical Reactor would do 3 of these steps, busy 30% in all',
  )

  const shared = await ask({ machine: 'lcr' }, true)
  expect(shared.pools[0]).toMatchObject({
    id: 'A',
    isUsed: true,
    built: 1,
    hatches: {
      'Energy Hatch': 1,
      'Input Hatch': 3,
      'Input Bus': 3,
      'Output Hatch': 3,
      Maintenance: 1,
    },
  })
  expect(shared.pools[0]!.busy).toBeCloseTo(0.3)
  expect(shared.pools[0]!.steps.map(({ color }) => color)).toEqual(['black', 'red', 'green'])
  expect(shared.power.peak).toBe(480)
  expect(shared.power.average).toBeCloseTo(could.power.average)
  expect(rateText(shared, String)).toMatch(
    /Machine A: .* does 3 steps in turns, busy 30% in all: .*\(black, Programmed Circuit \d+\)/,
  )
  expect((await ask({ machine: 'lcr' }, [['fluid:a', 'fluid:c']])).pools).toMatchObject([
    { isUsed: true, steps: [{}, {}] },
  ])
  expect((await ask({ machine: 'lcr', size: 10 }, true)).pools[0]!.problem).toContain('no room')
  // Busy ones stay on their own, unless that's what was asked for.
  expect((await ask({ machine: 'lcr' }, true, 216_000)).pools).toEqual([])
  expect((await ask({ machine: 'lcr' }, [['fluid:a', 'fluid:b']], 216_000)).pools).toMatchObject([
    { built: 2 },
  ])

  // The same built machine in three steps is still one machine.
  const built = await ask({ position: [1, 2, 3], count: 1 }, undefined, 180_000)
  expect(built.pools).toMatchObject([{ isUsed: true, built: 1 }])
  expect(built.pools[0]!.busy).toBeCloseTo(1.5)
  expect(built.limit!.perHour).toBeLessThan(180_000)
  expect(rateText(built, String)).toContain('MORE THAN IT HAS TIME FOR')
  expect(ask({ machine: 'lcr' }, [['fluid:a', 'fluid:x']])).rejects.toThrow(
    'No step makes or recycles fluid:x',
  )
})

test('steps go in the same buses when nothing else runs on the mix', async () => {
  const lcr = 'gregtech:gt.recipe.largechemicalreactor'
  const circuit = (n: number): Part => [`Programmed Circuit ${n}`, 1, { kept: true }]
  const steps = [
    recipe(lcr, [['fluid:x', 1], ['fluid:heavy', 1], circuit(24)], [['fluid:y', 1]], { ticks: 20 }),
    recipe(lcr, [['fluid:light', 1], ['fluid:hydrogen', 1], circuit(4)], [['fluid:x', 1]], {
      ticks: 20,
    }),
  ]
  const other = recipe(
    lcr,
    [
      ['fluid:light', 1],
      ['fluid:heavy', 1],
    ],
    [['fluid:mess', 1]],
    { ticks: 20 },
  )
  const game = async ({ size, hatches }: Setup, id?: string): Promise<Tried> =>
    ({
      machine: 'lcr',
      name: 'lcr',
      ticks: 2,
      ...((hatches ?? []).reduce((sum, { count }) => sum + count, 0) > (size ?? 99) && {
        noRoomFor: { 'Input Hatch': 1 },
      }),
      ...(id === steps[0]!.id
        ? { uses: { 'fluid:x': 1, 'fluid:heavy': 1 }, makes: { 'fluid:y': 1 } }
        : { uses: { 'fluid:light': 1, 'fluid:hydrogen': 1 }, makes: { 'fluid:x': 1 } }),
      hatches: { 'Input Hatch': 2, 'Input Bus': 1, 'Output Hatch': 1 },
    }) as Tried
  const ask = (recipes: Recipe[], size = 99) =>
    planRate(
      {
        item: 'fluid:y',
        perHour: 3600,
        make: ['fluid:x'],
        share: true,
        setups: { 'fluid:y': [{ machine: 'lcr', size }], 'fluid:x': [{ machine: 'lcr', size }] },
      },
      book(recipes),
      game,
      'Quadruple Input Hatch',
    )
  const mixed = await ask(steps)
  expect(mixed.pools[0]).toMatchObject({
    isMixed: true,
    hatches: { 'Input Hatch': 4, 'Input Bus': 1, 'Output Hatch': 2 },
  })
  expect(rateText(mixed, String)).toContain('no paint needed')
  expect(rateText(mixed, String)).toContain(
    'To build: 1 machine for 2 steps, with 3 things brought in and 0 left over',
  )
  // One hatch that holds four fluids can stand in for single ones when room runs out.
  expect((await ask(steps, 5)).pools[0]).toMatchObject({
    quads: true,
    hatches: { 'Quadruple Input Hatch': 1, 'Input Bus': 1, 'Output Hatch': 2 },
  })
  expect((await ask(steps, 3)).pools[0]!.problem).toContain('even with quadruple')
  const painted = (await ask([...steps, other])).pools[0]!
  expect(painted.hatches).toMatchObject({ 'Input Hatch': 4, 'Input Bus': 2 })
  expect(painted.steps.map(({ color }) => color)).toEqual(['black', 'red'])
})

test("a shared machine's hatches have room for a whole run of every step", async () => {
  const lcr = 'gregtech:gt.recipe.largechemicalreactor'
  const steps = [
    recipe(lcr, [['fluid:x', 24_000]], [['fluid:y', 24_000]], { ticks: 20 }),
    recipe(lcr, [['fluid:z', 1000]], [['fluid:x', 1000]], { ticks: 20 }),
  ]
  const sizes: Record<string, number> = {
    'Input Hatch (LV)': 16_000,
    'Input Hatch (MV)': 32_000,
    'Output Hatch (LV)': 16_000,
    'Output Hatch (MV)': 32_000,
  }
  const kinds = (side: string) =>
    Object.fromEntries(Object.entries(sizes).filter(([hatch]) => hatch.startsWith(side)))
  const game = async ({ hatches }: Setup, id?: string): Promise<Tried> => {
    // Without hatches of its own, it gets ones for this recipe only.
    const all = hatches
      ? Object.fromEntries(hatches.map(({ item, count }) => [item, count]))
      : { 'Input Hatch (LV)': 1, 'Output Hatch (LV)': 1 }
    const holds = (side: string) => ({
      holds: Math.max(
        ...Object.keys(all)
          .filter((hatch) => hatch.startsWith(side))
          .map((hatch) => sizes[hatch]!),
      ),
      kinds: kinds(side),
    })
    return {
      machine: 'lcr',
      name: 'lcr',
      ticks: 2,
      hatches: all,
      tanks: { in: holds('Input'), out: holds('Output') },
      ...(id === steps[0]!.id
        ? { uses: { 'fluid:x': 24_000 }, makes: { 'fluid:y': 24_000 } }
        : { uses: { 'fluid:z': 1000 }, makes: { 'fluid:x': 1000 } }),
    }
  }
  const setup = (hatches?: Setup['hatches']) => ({ machine: 'lcr', ...(hatches && { hatches }) })
  const line = await planRate(
    {
      item: 'fluid:y',
      perHour: 3600,
      make: ['fluid:x'],
      share: true,
      setups: { 'fluid:y': [setup()], 'fluid:x': [setup()] },
    },
    book(steps),
    game,
  )
  expect(line.pools[0]!.hatches).toEqual({ 'Input Hatch (MV)': 2, 'Output Hatch (MV)': 2 })
  // One that does several at once can do with less, as long as it isn't busy.
  const wide = {
    machine: 'x',
    name: 'x',
    ticks: 20,
    parallel: 8,
    uses: { 'fluid:x': 80_000 },
    tanks: { in: { holds: 16_000, kinds: kinds('Input') } },
  }
  expect(tight(wide, 0.1)).toEqual([])
  expect(tight(wide, 0.3)).toMatchObject([
    { liters: 24_000, stops: false, hatch: 'Input Hatch (MV)' },
  ])
  expect(tight({ ...wide, once: { ticks: 2, parallel: 1 } })).toEqual([])
  expect(tight({ ...wide, parallel: 2 }, 0.1)).toMatchObject([{ liters: 40_000, stops: true }])
  // On its own, it says which hatch is too small.
  expect(rateText(line, String)).toContain(
    "WON'T START like this: it takes 24000 L of fluid:x at a time, and its biggest input hatch holds 16000 L. It needs at least Input Hatch (MV)",
  )
})
