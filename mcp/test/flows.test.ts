import { expect, test } from 'bun:test'
import { type Flows, flowsText, linesThrough, type Machine, roles, together } from '../src/flows.js'

const machine = (id: number, name: string, more: Partial<Machine> = {}): Machine => ({
  id,
  name,
  block: name,
  position: [id, 0, 0],
  ...more,
})
const boiler = (id: number) =>
  machine(id, 'Boiler', { boiler: { temperature: 500 + id, steam: 360, steamWhenNew: 360 } })
const name = (item: string) => item.replace(/^\w+:/, '')
/** Two boilers for a turbine and a grinder. The grinder's ore goes through a pipe to a chest, and a furnace is on its own. */
const base = (): Flows & { dimension: number } => ({
  dimension: 0,
  unloaded: 0,
  machines: [
    boiler(1),
    boiler(2),
    machine(3, 'Turbine', {
      power: { in: 0, out: 32, stored: 5, capacity: 9 },
      burns: { item: 'fluid:steam', now: 1493, most: 1493 },
    }),
    machine(4, 'Grinder', {
      running: { ticks: 20, of: 640, eut: 0, makes: [{ item: 'x:dust', count: 8 }] },
      burns: { item: 'fluid:steam', now: 400 },
    }),
    machine(5, 'Chest', { holds: [] }),
    machine(6, 'Furnace', { idle: true }),
  ],
  links: [
    { kind: 'item', pipes: { 'x:itempipe': 2 }, from: [4], to: [5] },
    { kind: 'fluid', pipes: { 'x:pipe': 7 }, carries: ['fluid:steam'], from: [1, 2], to: [3, 4] },
  ],
})

test('like machines are one line, and links say what goes through them', () => {
  expect(flowsText(together([base()]), name))
    .toBe(`6 machines and what's joined to them. 1 working on a recipe, 0 with a problem.
#1 2 Boiler at 1,0,0; 2,0,0: 501 to 502 °C; makes 360 L/s of steam each
#2 Turbine at 3,0,0: uses 1493 L/s of steam, 1493 at full power; gives 32 EU/t; 5 of 9 EU stored
#3 Grinder at 4,0,0: working: 1 s of 32 s for 8 dust; uses 400 L/s of steam
#4 Chest at 5,0,0: empty
#5 Furnace at 6,0,0: idle

What feeds what, from the source on. Rates are for this moment:
2 Boiler #1 -> 7 pipe -> Turbine #2, Grinder #3: steam (720 L/s made, 1893 L/s used)
Grinder #3 -> 2 itempipe -> Chest #4: items, none right now`)
})

test("lines through a machine have what's before and after it, and the whole pipe's rate", () => {
  const all = together([base()])
  const only = linesThrough(all, new Set([3]))
  expect(only.machines.map((each) => each.name)).toEqual(['Boiler', 'Boiler', 'Turbine'])
  expect(only.links).toHaveLength(1)
  expect(only.links[0]).toMatchObject({
    from: [1, 2],
    to: [3],
    rates: '720 L/s made, 1893 L/s used',
  })
  expect(linesThrough(all, new Set([5])).machines.map((each) => each.name)).toEqual([
    'Boiler',
    'Boiler',
    'Grinder',
    'Chest',
  ])
})

test('bases that overlap have each machine once', () => {
  const second = base()
  // The same blocks, found in another order.
  second.machines.reverse().forEach((each, i) => (each.id = i + 1))
  second.links = second.links.map((link) => ({
    ...link,
    from: link.from.map((id) => 7 - id),
    to: link.to.map((id) => 7 - id),
  }))
  const all = together([base(), second, { ...base(), dimension: -1 }])
  expect(all.machines).toHaveLength(12)
  expect(all.links).toHaveLength(4)
  expect(flowsText(all, name, all.dimensions)).toContain('Turbine at 3,0,0/-1')
})

test('a chest knows what it feeds and what fills it', () => {
  const all = roles(together([base()]))
  expect(all.get('0:5,0,0')).toEqual({ feeds: [], from: ['Grinder'] })
  expect(all.get('0:4,0,0')).toEqual({ feeds: ['Chest'], from: [] })
  // Steam doesn't count.
  expect(all.has('0:1,0,0')).toBe(false)
})

test('a loop comes to an end', () => {
  const loop: Flows = {
    unloaded: 0,
    machines: [machine(1, 'A'), machine(2, 'B')],
    links: [
      { kind: 'item', from: [1], to: [2] },
      { kind: 'item', from: [2], to: [1] },
    ],
  }
  expect(flowsText(loop, name)).toContain('A #1 -> B #2')
  expect(linesThrough(loop, new Set([1])).links).toHaveLength(2)
})
