import { createCanvas, loadImage } from '@napi-rs/canvas'
import { expect, test } from 'bun:test'
import { mkdtemp } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { drawMap, type Mark } from '../src/map.js'
import { herds, type Mob, type Mobs, mobsText, type Where } from '../src/mobs.js'

let next = 1
const mob = (
  type: string,
  x: number,
  z: number,
  where: undefined | Where,
  more: Partial<Mob> = {},
): Mob => ({
  id: next++,
  type,
  name: type.split('.').at(-1)!,
  kind: 'monster',
  position: [x, 66, z],
  ...(where && { where }),
  health: 20,
  maxHealth: 20,
  ...more,
})
const around = (mobs: Mob[], hasSky = true): Mobs => ({
  dimension: 0,
  center: [0, 0],
  radius: 64,
  hasSky,
  left: 0,
  mobs,
})

test("the ones underground are counted, and their places aren't given unless asked for", () => {
  const all = around([
    ...Array.from({ length: 6 }, (_, i) => mob('Skeleton', 5 + i, 0, 'underground')),
    mob('Skeleton', 0, -23, 'surface', { hunts: 'Alex' }),
    mob('Zombie', 1, 1, 'underground'),
    mob('Cow', -9, 0, 'roof', { kind: 'animal', baby: true, health: 4, maxHealth: 10 }),
  ])
  const text = mobsText(all, false)
  expect(text).toContain('9 loaded mobs')
  expect(text).toContain('1 surface, 1 under a roof, 7 underground')
  expect(text).toMatch(
    /7 Skeleton \(1 surface, 6 underground\), monster: 23 blocks north at 0, 66, -23 \(id \d+, is after Alex\)\n/,
  )
  expect(text).toMatch(
    /1 Cow .*9 blocks west at -9, 66, 0 \(id \d+, under a roof, health 4 of 10, baby\)/,
  )
  expect(text).toContain('Only underground')
  expect(text).toContain(': 1 Zombie.')
  expect(text).not.toContain('at 5, 66, 0')
  expect(mobsText(all, true)).toMatch(/at 5, 66, 0 \(id \d+, underground\)/)
})

test('without a sky, every place is given and nothing is called underground', () => {
  const text = mobsText(around([mob('Ghast', 10, 0, undefined)], false), false)
  expect(text).toContain('has no sky')
  expect(text).toContain('1 Ghast, monster: 10 blocks east at 10, 66, 0')
  expect(text).not.toContain('underground')
})

test('a herd is one kind, on the surface or not, close together', () => {
  const found = herds(
    [
      mob('Zombie', 1, 0, 'underground'),
      mob('Sheep', 0, 0, 'surface'),
      mob('Sheep', 4, 0, 'surface'),
      mob('Sheep', 40, 0, 'surface'),
      mob('Sheep', 2, 0, 'underground'),
    ],
    10,
  )
  expect(found.map(({ x, mobs }) => [x, mobs.length, mobs[0]!.type, mobs[0]!.where])).toEqual([
    [2, 2, 'Sheep', 'surface'],
    [40, 1, 'Sheep', 'surface'],
    [1, 1, 'Zombie', 'underground'],
    [2, 1, 'Sheep', 'underground'],
  ])
})

/** The middle of everything in a color. */
async function middleOf(marks: Mark[], [r, g, b]: [number, number, number]) {
  const { canvas } = await drawMap({
    folder: await mkdtemp(join(tmpdir(), 'gtnh-mobs-')),
    dimension: 0,
    layer: 'day',
    area: { x: 0, z: 0, width: 200, height: 200 },
    marks,
    title: '',
  })
  const { data, width } = canvas.getContext('2d').getImageData(0, 0, canvas.width, canvas.height)
  let [count, x, y] = [0, 0, 0]
  for (let i = 0; i < data.length; i += 4)
    if (data[i] === r && data[i + 1] === g && data[i + 2] === b) {
      count++
      x += (i / 4) % width
      y += Math.floor(i / 4 / width)
    }
  return { count, x: x / count, y: y / count }
}

const face = async (color: string) => {
  const canvas = createCanvas(16, 16)
  const draw = canvas.getContext('2d')
  draw.fillStyle = color
  draw.fillRect(0, 0, 16, 16)
  return loadImage(canvas.toBuffer('image/png'))
}

test('mobs at one spot move apart, and the one on the surface stays', async () => {
  const at = { x: 100, z: 100, size: 'small', color: '#ffffff', mob: true } as const
  const marks: Mark[] = [
    { ...at, icon: await face('#ff0000'), where: 'surface' },
    { ...at, icon: await face('#0000ff'), where: 'surface' },
  ]
  const [first, second] = [await middleOf(marks, [255, 0, 0]), await middleOf(marks, [0, 0, 255])]
  // 7 pixels a block, from the map's corner at 64, 56.
  expect(first.x).toBeCloseTo(64 + 100.5 * 7, -1)
  expect(first.y).toBeCloseTo(56 + 100.5 * 7, -1)
  expect(second.count).toBeGreaterThan(400)
  const away = Math.hypot(second.x - first.x, second.y - first.y)
  expect(away).toBeGreaterThan(34)
  expect(away).toBeLessThan(80)
})

test("a label stays next to its icon when it's crowded", async () => {
  const crowd: Mark[] = Array.from({ length: 80 }, (_, i) => ({
    x: 80 + (i % 9) * 5,
    z: 80 + Math.floor(i / 9) * 5,
    size: 'small',
    color: '#808080',
    label: 'Crowd',
  }))
  const { x, y, count } = await middleOf(
    [...crowd, { x: 100, z: 100, size: 'small', color: '#00ff00', ink: '#ff00ff', label: 'Here' }],
    [255, 0, 255],
  )
  expect(count).toBeGreaterThan(0)
  expect(Math.hypot(x - (64 + 100.5 * 7), y - (56 + 100.5 * 7))).toBeLessThan(70)
})
