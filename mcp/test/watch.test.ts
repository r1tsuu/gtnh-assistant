import { expect, test } from 'bun:test'
import { moving, type Value, type Watched, watchText } from '../src/watch.js'

const each = (ticks: number, every: number, value: (tick: number) => Value) => {
  const out: [number, Value][] = []
  for (let tick = 0; tick < ticks; tick += every)
    if (out.at(-1)?.[1] !== value(tick)) out.push([tick, value(tick)])
  return out
}
const watched = (
  values: Record<string, [number, Value][]>,
  more: Partial<Watched> = {},
): Watched => ({
  ticks: 200,
  asked: 200,
  every: 1,
  tickMs: [10, 20],
  things: [{ name: 'Macerator at 1, 2, 3', values }],
  ...more,
})

test('a value that keeps moving becomes one line', () => {
  expect(
    moving(
      each(200, 1, (tick) => tick),
      200,
    ),
  ).toBe('goes up 20 a second, from 0 to 199')
  expect(
    moving(
      each(200, 1, (tick) => tick % 40),
      200,
    ),
  ).toBe('goes up 20 a second between 0 and 39, and starts over 4 times, every 2 s')
  expect(
    moving(
      each(200, 1, (tick) => Math.floor(tick / 10) % 2 === 0),
      200,
    ),
  ).toBe('switches between true, false: 19 changes, every 0.50 s')
  expect(
    moving(
      each(200, 1, (tick) => (tick < 100 ? [5, 9, 0, 7][tick % 4]! : 7)),
      200,
    ),
  ).toContain('stopped changing after')
})

test("looking less often after a while doesn't change the pace", () => {
  const changes = [
    ...each(20, 1, (tick) => tick),
    ...each(200, 4, (tick) => tick).filter(([tick]) => tick >= 20),
  ]
  expect(moving(changes, 200)).toBe('goes up 20 a second, from 0 to 196')
})

test('what changed goes by time, and the rest is only counted', () => {
  const text = watchText(
    watched({
      'machine/mEUt': [
        [0, 30],
        [50, 0],
      ],
      'block/mActive': [
        [0, true],
        [50, false],
      ],
      'machine/mTier': [[0, 1]],
      'block/mTickTimer': each(200, 1, (tick) => tick),
    }),
  )
  expect(text).toContain('2.50 s: machine/mEUt 30 -> 0; block/mActive true -> false')
  expect(text).toContain('1 values stayed the same')
  expect(text).not.toContain('mTickTimer')
  expect(text).toContain('15 ms on average, 20 at most')
})

test('a value kept in two places shows once', () => {
  expect(
    watchText(
      watched({
        'machine/a': [
          [0, 1],
          [5, 2],
        ],
        'machine/b': [
          [0, 1],
          [5, 2],
        ],
      }),
    ),
  ).toContain('0.25 s: machine/a (same for machine/b) 1 -> 2')
})

test('find also shows what stayed the same', () => {
  const values = {
    'machine/mEUt': [[0, 30]] as [number, Value][],
    'block/mTickTimer': each(200, 1, (tick) => tick),
  }
  expect(watchText(watched(values), 'eut')).toContain('machine/mEUt: 30')
  expect(watchText(watched(values), 'ticktimer')).toContain('block/mTickTimer: goes up 20 a second')
  expect(watchText(watched(values), 'nope')).toContain('Nothing in it is called nope')
})

test('it says when the server lagged, stood still, or the thing went away', () => {
  expect(watchText(watched({}, { tickMs: [10, 80], ticks: 100 }))).toMatch(
    /1 took over 50 ms.*\n.*should have been 10 s/,
  )
  expect(watchText(watched({}, { ticks: 0, tickMs: [] }))).toContain("didn't run a single tick")
  expect(watchText(watched({}, { things: [{ name: 'Zombie', gone: 40, values: {} }] }))).toContain(
    'Gone after 2 s',
  )
})
