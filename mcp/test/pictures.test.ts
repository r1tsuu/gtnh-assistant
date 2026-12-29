import { createCanvas, loadImage } from '@napi-rs/canvas'
import { expect, test } from 'bun:test'
import { mkdir, mkdtemp } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { Recipe } from '../src/api.js'
import type { Tried } from '../src/machines.js'
import { buildRows, drawMultiblock } from '../src/diagrams.js'
import { chart, drawLine, turns } from '../src/flowchart.js'
import { around, colorOf, drawMap, gridStep, mapFolder, mappedChunks, tint } from '../src/map.js'
import { planBuild, planRate } from '../src/planner.js'

const recipe = (id: string, output: string, inputs: string[], ticks: number): Recipe => ({
  id,
  map: `gregtech:gt.recipe.${id}`,
  ticks,
  inputs: inputs.map((item) => ({ options: [item], count: 2 })),
  outputs: [{ item: output, count: 1 }],
})
const recipes = [recipe('press', 'plate', ['bar'], 20), recipe('wrap', 'box', ['plate', 'bar'], 40)]
const book = {
  make: async (item: string) => recipes.filter((each) => each.outputs[0]!.item === item),
  name: (item: string) => item,
  ores: () => [],
}
const mapName = (map: string) => map.split('.').at(-1)!

test("a build plan's rows point at the step that makes each part", async () => {
  const rows = buildRows(await planBuild({ targets: [{ item: 'box', count: 3 }] }, book), mapName)
  expect(rows.map((row) => row.middle)).toEqual([
    ['press', '6x', '6 s'],
    ['wrap', '3x', '6 s'],
  ])
  expect(rows[1]!.inputs).toEqual([
    { item: 'plate', amount: '6', from: 1 },
    { item: 'bar', amount: '6' },
  ])
})

test("a line's flowchart has each step and each ingredient once", async () => {
  const line = await planRate({ item: 'box', machines: 1, make: ['plate'] }, book)
  const { nodes, edges } = chart(line)
  expect(nodes.map(({ id }) => id).toSorted()).toEqual(['end', 'raw bar', 'step box', 'step plate'])
  expect(nodes.find(({ id }) => id === 'raw bar')).toEqual({
    id: 'raw bar',
    cell: { item: 'bar', perHour: 10800 },
  })
  expect(edges).toContainEqual({
    from: 'step plate',
    to: 'step box',
    carries: { item: 'plate', perHour: 3600 },
  })
  // Two steps use it, so each arrow says how much.
  expect(
    edges.filter(({ from }) => from === 'raw bar').map(({ to, carries }) => [to, carries?.perHour]),
  ).toEqual([
    ['step plate', 7200],
    ['step box', 3600],
  ])
  const canvas = drawLine('Boxes', line, {
    name: (item) => item,
    icons: new Map(),
    mapName,
    shots: new Map(),
  })
  expect(canvas.height).toBeGreaterThan(400)
  // A step that's short passes on what it makes, not what it was asked for.
  const short = await planRate(
    { item: 'box', machines: 1, make: ['plate'], setups: { plate: [{ machine: 'x', count: 1 }] } },
    book,
    async () => ({
      machine: 'x',
      name: 'x',
      ticks: 20,
      uses: { bar: 0.5 },
      makes: { plate: 0.25 },
    }),
  )
  expect(chart(short).edges).toContainEqual({
    from: 'step plate',
    to: 'step box',
    carries: { item: 'plate', perHour: 900 },
  })
})

test("what's recycled goes back up in the flowchart", async () => {
  const of = (id: string, inputs: string[], outputs: string[]): Recipe => ({
    id,
    map: 'gregtech:wash',
    ticks: 20,
    inputs: inputs.map((item) => ({ options: [item], count: 1 })),
    outputs: outputs.map((item) => ({ item, count: 1 })),
  })
  const wash = [of('wash', ['dirty', 'acid'], ['clean', 'slag']), of('split', ['slag'], ['acid'])]
  const known = {
    ...book,
    make: async (item: string) => wash.filter((each) => each.outputs[0]!.item === item),
    use: async (item: string) =>
      wash.filter((each) => each.inputs.some(({ options }) => options.includes(item))),
  }
  const line = await planRate(
    {
      item: 'clean',
      perHour: 100,
      recycle: [{ item: 'slag', recipe: wash[1]!.id, setups: [{ machine: 'x' }] }],
      setups: { clean: [{ machine: 'x' }] },
    },
    known,
    async (_, id): Promise<Tried> => ({
      machine: 'x',
      name: 'x',
      ticks: 20,
      ...(id === wash[1]!.id
        ? { uses: { slag: 1 }, makes: { acid: 2 } }
        : { uses: { dirty: 1, acid: 2 }, makes: { clean: 1, slag: 1 } }),
    }),
  )
  const { nodes, edges } = chart(line)
  expect(nodes.map(({ id }) => id).toSorted()).toEqual([
    'end',
    'raw dirty',
    'step clean',
    'step recycle slag',
  ])
  expect(edges).toContainEqual({
    from: 'step clean',
    to: 'step recycle slag',
    carries: { item: 'slag', perHour: 100 },
  })
  expect(edges).toContainEqual({
    from: 'step recycle slag',
    to: 'step clean',
    carries: { item: 'acid', perHour: 200 },
    back: true,
  })
  expect(
    drawLine('Clean', line, { name: String, icons: new Map(), mapName, shots: new Map() }).height,
  ).toBeGreaterThan(400)
})

test('a machine that several steps share is in the flowchart once', async () => {
  const setups = { box: [{ machine: 'x' }], plate: [{ machine: 'x' }] }
  const same = {
    ...book,
    make: async (item: string) =>
      (await book.make(item)).map((recipe) => ({ ...recipe, map: 'gregtech:same' })),
  }
  const line = await planRate(
    { item: 'box', perHour: 36, make: ['plate'], setups, share: true },
    same,
    async (_, id): Promise<Tried> => ({
      machine: 'x',
      name: 'x',
      ticks: 20,
      ...(id === 'press'
        ? { uses: { bar: 2 }, makes: { plate: 1 } }
        : { uses: { bar: 1, plate: 1 }, makes: { box: 1 } }),
    }),
  )
  expect(line.pools).toMatchObject([{ isUsed: true, built: 1 }])
  // The first step of the chart is the machine, and the next one points to it.
  expect(line.rates.map(({ item, groups }) => [item, turns(line).get(groups[0]!)?.turn])).toEqual([
    ['box', 2],
    ['plate', 1],
  ])
  expect(
    drawLine('Boxes', line, { name: String, icons: new Map(), mapName, shots: new Map() }).height,
  ).toBeGreaterThan(400)
})

test('the area fits its points and the grid stays readable', () => {
  expect(
    around(
      [
        { x: 0, z: 0 },
        { x: 1000, z: 10 },
      ],
      100,
    ),
  ).toEqual({ x: -100, z: -123, width: 1200, height: 256 })
  for (const size of [40, 300, 5000, 16000]) expect(size / gridStep(size)).toBeLessThanOrEqual(10)
})

async function world(id: string) {
  const dir = await mkdtemp(join(tmpdir(), 'gtnh-map-'))
  await mkdir(join(dir, 'journeymap/data/mp/Other_1111'), { recursive: true })
  const tiles = join(dir, 'journeymap/data/mp/Mine_aa~bb/DIM0/day')
  await mkdir(tiles, { recursive: true })
  await Bun.write(
    join(dir, 'config/JourneyMapServer/Skyblock.cfg'),
    JSON.stringify({ WorldID: id }),
  )
  const canvas = createCanvas(512, 512)
  const draw = canvas.getContext('2d')
  draw.fillStyle = '#ff0000'
  draw.fillRect(0, 0, 512, 512)
  await Bun.write(join(tiles, '-1,0.png'), canvas.toBuffer('image/png'))
  return dir
}

test("the map comes from the folder with the world's ID, never another world's", async () => {
  const ours = await world('aa-bb')
  expect(await mapFolder(ours, ours, '/server/Skyblock')).toEndWith('Mine_aa~bb')
  const other = await world('cc-dd')
  await expect(mapFolder(other, other, '/server/Skyblock')).rejects.toThrow('no map of this world')
})

test('a tile lands on its own blocks', async () => {
  const dir = await world('aa-bb')
  // Tile -1,0 is x -512 to -1, so ground west of 0 is mapped and the rest isn't.
  const { canvas, mapped } = await drawMap({
    folder: await mapFolder(dir, dir, '/server/Skyblock'),
    dimension: 0,
    layer: 'day',
    area: { x: -100, z: 100, width: 200, height: 200 },
    marks: [],
    title: '',
  })
  expect(mapped).toBe(1)
  const red = (x: number) =>
    canvas.getContext('2d').getImageData(64 + (x + 100) * 7 + 3, 56 + 53 * 7, 1, 1).data[0]!
  expect([red(-3), red(3)].map((value) => value > 200)).toEqual([true, false])
})

test("only chunks with something on a layer count as mapped, a cave's too", async () => {
  const dir = await world('aa-bb')
  const folder = await mapFolder(dir, dir, '/server/Skyblock')
  for (const [layer, name] of [
    ['3', '-1,0'],
    ['3', '4,-2'],
    ['waypoints', '9,9'],
  ] as const) {
    const canvas = createCanvas(512, 512)
    // A few blocks of chunk 2, 1.
    canvas.getContext('2d').fillRect(36, 20, 5, 5)
    await mkdir(join(folder, 'DIM0', layer), { recursive: true })
    await Bun.write(join(folder, 'DIM0', layer, `${name}.png`), canvas.toBuffer('image/png'))
  }
  const mapped = await mappedChunks(folder, 0)
  expect(
    [...mapped].map(([tile, chunks]) => [
      tile,
      chunks.reduce((sum, on) => sum + on, 0),
      chunks[32 + 2],
    ]),
  ).toEqual([
    ['-1,0', 1024, 1],
    ['4,-2', 1, 1],
  ])
  expect((await mappedChunks(folder, 7)).size).toBe(0)
})

test('colors go over the ground, also where the layer has no tile, and the list goes beside it', async () => {
  const dir = await world('aa-bb')
  const cover = createCanvas(512, 512)
  const draw = cover.getContext('2d')
  draw.fillStyle = '#0000ff'
  draw.fillRect(0, 0, 512, 512)
  const area = { x: -100, z: 100, width: 200, height: 200 }
  const options = {
    folder: await mapFolder(dir, dir, '/server/Skyblock'),
    dimension: 0,
    layer: 'day',
    area,
    title: '',
    marks: [{ x: 50, z: 200, label: 'Sea', color: '#ffffff', plain: true }],
  }
  const plain = await drawMap(options)
  const { canvas, mapped } = await drawMap({
    ...options,
    cover: {
      tiles: new Map([
        ['-1,0', cover],
        ['0,0', cover],
      ]),
      list: Array.from({ length: 90 }, (_, i) => ({ color: '#00ff00', label: `Biome ${i}` })),
    },
  })
  expect([plain.mapped, mapped]).toEqual([1, 2])
  expect(canvas.width).toBe(plain.canvas.width + 270)
  const at = (x: number) =>
    canvas
      .getContext('2d')
      .getImageData(64 + (x + 100) * 7 + 3, 56 + 53 * 7, 1, 1)
      .data.slice(0, 3)
  const [mixed, alone] = [at(-3), at(3)]
  expect([mixed[0]! > 50, mixed[2]! > 150, alone[0]! < 50, alone[2]! > 150]).toEqual([
    true,
    true,
    true,
    true,
  ])
  expect([...canvas.getContext('2d').getImageData(64 + 1400 + 28, 56 + 12, 1, 1).data]).toEqual([
    0, 255, 0, 255,
  ])
})

test("marks, arrows and boxes go where they're meant to", async () => {
  const dir = await world('aa-bb')
  const area = { x: -100, z: 100, width: 200, height: 200 }
  const options = {
    folder: await mapFolder(dir, dir, '/server/Skyblock'),
    dimension: 0,
    layer: 'day',
    area,
    title: '',
  }
  const pixel = (
    canvas: {
      getContext(kind: '2d'): {
        getImageData(x: number, y: number, w: number, h: number): { data: ArrayLike<number> }
      }
    },
    x: number,
    z: number,
  ) =>
    Array.from(
      canvas
        .getContext('2d')
        .getImageData(
          Math.round(64 + (x + 100 + 0.5) * 7),
          Math.round(56 + (z - 100 + 0.5) * 7),
          1,
          1,
        ).data,
    ).slice(0, 3)
  const red = [255, 0, 0]
  const { canvas } = await drawMap({
    ...options,
    marks: [
      { x: 20, z: 120, color: '#ff0000', size: 'normal' },
      { x: 80, z: 120, color: '#ff0000', size: 'normal' },
      { x: 50, z: 250, color: '#ff0000', size: 'big', plain: true, label: 'IIIIIIII' },
    ],
    lines: [
      {
        through: [
          [20, 120],
          [80, 120],
        ],
        color: '#00ff00',
        arrows: true,
      },
    ],
    zones: [{ from: [40, 160], to: [31, 151], color: '#0000ff' }],
  })
  expect([pixel(canvas, 20, 120), pixel(canvas, 80, 120), pixel(canvas, 50, 120)]).toEqual([
    red,
    red,
    [0, 255, 0],
  ])
  // The arrow stops before the mark, and the box has all 10 blocks each way in it, whichever corner came first.
  expect(pixel(canvas, 77.6, 120)).not.toEqual([0, 255, 0])
  const [inside, edge, outside] = [
    pixel(canvas, 36, 156),
    pixel(canvas, 40.5, 153),
    pixel(canvas, 41.5, 156),
  ]
  expect([inside[2]! > 80, edge, outside[2]! > 80]).toEqual([true, [0, 0, 255], false])
})

test('only ore with a color of its own gets one behind it', async () => {
  const icon = async (...colors: string[]) => {
    const canvas = createCanvas(16, 16)
    const draw = canvas.getContext('2d')
    colors.forEach((color, i) => {
      draw.fillStyle = color
      draw.fillRect(0, i * 4, 16, 16)
    })
    return loadImage(canvas.toBuffer('image/png'))
  }
  expect(tint(await icon('#808080', '#ff8000'))).toBe('rgb(255,128,0)')
  expect(tint(await icon('#808080', '#303234'))).toBeUndefined()
  expect([colorOf('Red'), colorOf('#ABCDEF')]).toEqual(['#ff6b5e', '#abcdef'])
})

test('equal layers are drawn once', async () => {
  const shot = (name: string, color: string) => {
    const canvas = createCanvas(60, 60)
    const draw = canvas.getContext('2d')
    draw.fillStyle = color
    draw.fillRect(5, 5, 40, 40)
    return { name, png: canvas.toBuffer('image/png').toString('base64') }
  }
  const look = { name: (item: string) => item, icons: new Map() }
  let machines: { item: string; x: number; y: number; z: number }[] = []
  const height = async (...colors: string[]) =>
    (
      await drawMultiblock(
        '',
        {
          images: [shot('all', 'red'), ...colors.map((color, i) => shot(String(i), color))],
          size: [1, 60, 1],
          pixels: 40,
          machines,
        },
        [],
        '',
        look,
      )
    ).height
  expect(await height(...Array(60).fill('blue'))).toBe(await height('blue'))
  expect(
    await height(...Array.from({ length: 60 }, (_, i) => (i % 2 ? 'blue' : 'green'))),
  ).toBeGreaterThan(await height('blue'))
  // A hatch in the wall sets a layer apart, though from above it looks like the others.
  const plain = await height(...Array(12).fill('blue'))
  machines = [2, 4, 6, 8].map((y) => ({ item: 'hatch', x: 0, y, z: 0 }))
  expect(await height(...Array(12).fill('blue'))).toBeGreaterThan(plain)
})
