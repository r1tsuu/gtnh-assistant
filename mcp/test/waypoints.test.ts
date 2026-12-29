import { expect, test } from 'bun:test'
import { mkdir, mkdtemp } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import {
  ago,
  oldDeaths,
  pick,
  placeIn,
  placesText,
  readWaypoints,
  type Waypoint,
  waypointsText,
} from '../src/waypoints.js'

const names = (dimension: number) =>
  ({ 0: 'the overworld', [-1]: 'the Nether', 29: 'Mars' })[dimension] ?? String(dimension)
const point = (
  name: string,
  kept: [number, number, number],
  more: Partial<Waypoint> = {},
): Waypoint => ({
  id: `${name}_${kept}`,
  name,
  kept,
  color: '#ff0000',
  shown: true,
  death: false,
  dimensions: [0],
  ...more,
})
const NOW = 1_800_000_000_000
const points = [
  point('Base', [0, 70, 0]),
  point('Oil', [300, 64, -400]),
  point('Oil', [900, 64, 0], { shown: false }),
  point('Portal', [-85, 80, 160], { dimensions: [-1, 0] }),
  point('Fortress', [800, 60, 80], { dimensions: [-1] }),
  point('Tungsten', [10, 40, 10], { dimensions: [29] }),
  point('Death 1', [5, 5, 5], { death: true, made: NOW - 3 * 86_400_000 }),
  point('Death 2', [50, 5, 5], { death: true, made: NOW - 600_000 }),
  point('Death 0', [9, 5, 5], { death: true }),
]

test("waypoints are read from JourneyMap's files, and a broken one is skipped", async () => {
  const dir = await mkdtemp(join(tmpdir(), 'gtnh-waypoints-'))
  expect(await readWaypoints(dir)).toEqual([])
  await mkdir(join(dir, 'waypoints'))
  const file = {
    id: 'Oil_1,2,3',
    name: 'Oil',
    icon: 'waypoint-normal.png',
    x: 1,
    y: 2,
    z: 3,
    r: 0,
    g: 171,
    b: 255,
    enable: false,
    type: 'Normal',
    origin: 'JourneyMap',
    dimensions: [0, -1],
    creationTime: 5,
  }
  await Bun.write(join(dir, 'waypoints', 'Oil_1,2,3.json'), JSON.stringify(file))
  await Bun.write(join(dir, 'waypoints', 'half.json'), '{"id": "ha')
  await Bun.write(join(dir, 'waypoints', 'notes.txt'), '{}')
  expect(await readWaypoints(dir)).toEqual([
    {
      id: 'Oil_1,2,3',
      name: 'Oil',
      kept: [1, 2, 3],
      color: '#00abff',
      shown: false,
      death: false,
      dimensions: [-1, 0],
      made: 5,
    },
  ])
})

test("the Nether's places are an eighth, cut off as the game does", () => {
  expect(placeIn(points[3]!, -1)).toEqual([-10, 80, 20])
  expect(placeIn(points[3]!, 0)).toEqual([-85, 80, 160])
})

test('the closest come first, and other dimensions have no distance', () => {
  const lines = waypointsText(points, names, { dimension: 0, at: [0, 0] }, 25, NOW).split('\n')
  expect(lines[0]).toBe(
    '9 waypoints, 3 of them death points. Distances are from 0, 0 in the overworld',
  )
  expect(lines[1]).toBe('Base | 0, 70, 0 in the overworld | 0 blocks away | color #ff0000')
  expect(lines).toContain(
    'Portal | -85, 80, 160 in the overworld, which is -10, 80, 20 in the Nether. Shows in the Nether and the overworld | 181 blocks away | color #ff0000',
  )
  expect(lines).toContain(
    'Oil | 900, 64, 0 in the overworld | 900 blocks away | color #ff0000 | turned off',
  )
  expect(lines).toContain('Tungsten | 10, 40, 10 in Mars | color #ff0000')
  expect(lines).toContain(
    'Death 2 | 50, 5, 5 in the overworld | 50 blocks away | death point, 10 min ago',
  )
  expect(waypointsText(points, names, undefined, 2, NOW).split('\n').at(-1)).toBe('and 7 more')
  // From the Nether, distances are the Nether's.
  expect(waypointsText(points, names, { dimension: -1, at: [100, 10] }, 25, NOW)).toContain(
    'Fortress | 100, 60, 10 in the Nether | 0 blocks away',
  )
})

test('a name that several have has to say which', () => {
  expect(pick(points, ['base', 'BASE']).map(({ id }) => id)).toEqual(['Base_0,70,0'])
  expect(() => pick(points, ['Oil'])).toThrow(
    '2 waypoints are called "Oil". Say which: Oil@300,64,-400; Oil@900,64,0',
  )
  expect(pick(points, ['oil@900, 64, 0'])).toEqual([points[2]!])
  expect(pick(points, ['Portal@-10,80,20', 'Portal@-85,80,160'])).toEqual([points[3]!])
  expect(() => pick(points, ['Base', 'Tung'])).toThrow(
    'There\'s no waypoint called "Tung". Close: Tungsten. Nothing was changed',
  )
})

test('cleaning up keeps the newest deaths, and only takes deaths', () => {
  expect(oldDeaths(points, 1).map(({ name }) => name)).toEqual(['Death 1', 'Death 0'])
  expect(oldDeaths(points, 0)).toHaveLength(3)
  expect(oldDeaths(points, 9)).toEqual([])
})

test("the chat's list has no deaths, so dying doesn't change it", () => {
  expect(placesText(points)).toStartWith(
    '6 on JourneyMap, as name x,y,z and /dimension outside the overworld: Base 0,70,0; Oil 300,64,-400; Oil 900,64,0; Portal -85,80,160; Fortress 100,60,10/-1; Tungsten 10,40,10/29.',
  )
  expect(placesText(points.slice(6))).toStartWith('They have no waypoints of their own')
})

test('ages', () => {
  expect([0, 59, 60, 47 * 60, 72 * 60].map((minutes) => ago(minutes * 60_000))).toEqual([
    '0 min ago',
    '59 min ago',
    '1 h ago',
    '47 h ago',
    '3 days ago',
  ])
})
