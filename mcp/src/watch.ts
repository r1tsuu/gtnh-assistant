// What a watched block, player or mob did, from every value it had each tick: a few lines instead of thousands.

export type Value = boolean | null | number | string
/** Each value a thing had, as [tick, value] from when it changed. */
export type Thing = { name: string; gone?: number; values: Record<string, [number, Value][]> }
export type Watched = {
  ticks: number
  asked: number
  every: number
  tickMs: number[]
  cut?: boolean
  things: Thing[]
  error?: string
}

const MOST_EVENTS = 40
const MOST_MOVING = 40
const MOST_FOUND = 60
/** With more changes than this, one by one they say less than all together. */
const FEW = 8

/** GregTech's own bookkeeping. It changes all the time in every machine, whatever that does. */
const CLOCKWORK =
  /^block\/(mAverageEU(In|Out)put(Index|\/\d+)|cableUpdateDelay|mTickTimer|mInventoryChanged|mLastCheckTick|mAcceptedAmperes|mWorkUpdate|mNeeds\w+|mSendClientData|old\w+)$/

/** Values that always changed together, such as one that's kept in two places, only once. */
function once(all: [string, [number, Value][]][]): [string, [number, Value][]][] {
  const same = new Map<string, [string[], [number, Value][]]>()
  for (const [key, changes] of all) {
    const known = same.get(JSON.stringify(changes))
    if (known) known[0].push(key)
    else same.set(JSON.stringify(changes), [[key], changes])
  }
  return [...same.values()].map(([[key, ...others], changes]) => [
    others.length
      ? `${key} (same for ${others.slice(0, 3).join(', ')}${others.length > 3 ? ` and ${others.length - 3} more` : ''})`
      : key!,
    changes,
  ])
}

const at = (tick: number) => `${(tick / 20).toFixed(tick % 20 ? 2 : 0)} s`
const show = (value: Value) =>
  value === null
    ? 'nothing'
    : typeof value === 'number' && !Number.isInteger(value)
      ? String(Number(value.toFixed(3)))
      : typeof value === 'string' && value.length > 120
        ? `${value.slice(0, 120)}...`
        : String(value)
const middle = (all: number[]) => [...all].sort((a, b) => a - b)[Math.floor(all.length / 2)]!

/** How far apart these ticks are, when it's about the same each time. */
function rhythm(ticks: number[]): string {
  const gaps = ticks.slice(1).map((tick, i) => tick - ticks[i]!)
  if (gaps.length < 2) return ''
  const usual = middle(gaps)
  return usual > 0 && gaps.every((gap) => Math.abs(gap - usual) <= Math.max(1, usual * 0.15))
    ? `, every ${at(usual)}`
    : ''
}

const times = (count: number) => (count === 1 ? 'once' : count === 2 ? 'twice' : `${count} times`)

/** One value that kept changing, in words. */
export function moving(changes: [number, Value][], ticks: number): string {
  const values = changes.map(([, value]) => value)
  const kinds = [...new Set(values)]
  if (!values.every((value) => typeof value === 'number')) {
    const often = `${changes.length - 1} changes${rhythm(changes.slice(1).map(([tick]) => tick))}`
    return kinds.length <= 3
      ? `switches between ${kinds.map(show).join(', ')}: ${often}`
      : `${often}, last ${show(values.at(-1)!)}`
  }
  const numbers = values as number[]
  const steps = numbers.slice(1).map((value, i) => value - numbers[i]!)
  // By the tick, since it may have looked less often after a while.
  const rates = steps.map((step, i) => step / (changes[i + 1]![0] - changes[i]![0]))
  const rate = middle(rates)
  const steady =
    rates.filter((each) => Math.abs(each - rate) <= Math.abs(rate) * 0.15).length / rates.length
  const [low, high] = [Math.min(...numbers), Math.max(...numbers)]
  // A machine's progress, or any clock.
  const back = changes
    .slice(1)
    .filter(
      (_, i) =>
        rate &&
        Math.sign(steps[i]!) === -Math.sign(rate) &&
        Math.abs(steps[i]!) > Math.abs(rate) * 3,
    )
  if (rate && steady >= 0.7 && steady * steps.length + back.length >= steps.length * 0.9) {
    const pace = `${rate > 0 ? 'up' : 'down'} ${show(Math.abs(rate) * 20)} a second`
    return back.length
      ? `goes ${pace} between ${show(low)} and ${show(high)}, and starts over ${times(back.length)}${rhythm(back.map(([tick]) => tick))}`
      : `goes ${pace}, from ${show(numbers[0]!)} to ${show(numbers.at(-1)!)}`
  }
  const empty =
    low === 0 && high > 0
      ? changes.filter(([tick, value], i) => value === 0 && (i > 0 || tick === 0))
      : []
  const zero = empty.length
    ? `, at 0 ${times(empty.length)} (${empty
        .slice(0, 5)
        .map(([tick]) => at(tick))
        .join(', ')}${empty.length > 5 ? ', ...' : ''})${rhythm(empty.map(([tick]) => tick))}`
    : ''
  const last =
    changes.at(-1)![0] < ticks * 0.7 ? `, and stopped changing after ${at(changes.at(-1)![0])}` : ''
  return `from ${show(numbers[0]!)} to ${show(numbers.at(-1)!)}, between ${show(low)} and ${show(high)}, ${changes.length - 1} changes${zero}${last}`
}

/** @param find words a value's name has to have, to also see those that stayed the same */
export function watchText(
  { ticks, asked, every, tickMs, cut, things }: Watched,
  find?: string,
): string {
  if (!ticks)
    return "The server didn't run a single tick in that time. It's paused, stuck or very far behind"
  const words = find?.toLowerCase().split(/\s+/).filter(Boolean) ?? []
  const wanted = (key: string) => words.every((word) => key.toLowerCase().includes(word))
  const slow = tickMs.map((ms, tick) => ({ ms, tick })).filter(({ ms }) => ms > 50)
  const lines = [
    `Watched for ${at(ticks)}${every > 1 ? `, looking every ${every} ticks` : ''}. A server tick took ${show(tickMs.reduce((sum, ms) => sum + ms, 0) / tickMs.length)} ms on average, ${show(Math.max(...tickMs))} at most${slow.length ? `. ${slow.length} took over 50 ms, which is lag${rhythm(slow.map(({ tick }) => tick))}` : ''}`,
    ...(ticks < asked
      ? [`It should have been ${at(asked)}, so the server is behind or was paused`]
      : []),
    ...(cut
      ? ['So much changed that the end is missing. Watch fewer things, or for a shorter time']
      : []),
  ]
  for (const { name, gone, values } of things) {
    lines.push(
      '',
      `## ${name}`,
      ...(gone === undefined ? [] : [`Gone after ${at(gone)}: unloaded, removed or dead`]),
    )
    const all = Object.entries(values).filter(
      ([key, changes]) =>
        wanted(key) && (words.length || changes.length < 2 || !CLOCKWORK.test(key)),
    )
    const changed = once(all.filter(([, changes]) => changes.length > 1))
    const few = changed.filter(([, changes]) => changes.length <= FEW)
    const events = new Map<number, string[]>()
    for (const [key, changes] of few)
      for (const [i, [tick, value]] of changes.entries())
        if (i)
          events.set(tick, [
            ...(events.get(tick) ?? []),
            `${key} ${show(changes[i - 1]![1])} -> ${show(value)}`,
          ])
    const order = [...events].sort(([a], [b]) => a - b)
    if (order.length)
      lines.push(
        'What happened, by time:',
        ...order
          .slice(0, MOST_EVENTS)
          .map(
            ([tick, what]) =>
              `${at(tick)}: ${what.slice(0, 12).join('; ')}${what.length > 12 ? `; ${what.length - 12} more` : ''}`,
          ),
        ...(order.length > MOST_EVENTS
          ? [`${order.length - MOST_EVENTS} more times. Use find to narrow it down`]
          : []),
      )
    const many = changed.filter(([, changes]) => changes.length > FEW)
    if (many.length)
      lines.push(
        'Kept changing:',
        ...many.slice(0, MOST_MOVING).map(([key, changes]) => `${key}: ${moving(changes, ticks)}`),
        ...(many.length > MOST_MOVING ? [`${many.length - MOST_MOVING} more. Use find`] : []),
      )
    const still = all.filter(
      ([key, changes]) => changes.length === 1 && !/texture|tooltip/i.test(key),
    )
    if (!changed.length)
      lines.push(
        words.length && !all.length ? `Nothing in it is called ${find}` : 'Nothing changed.',
      )
    if (words.length && still.length)
      lines.push(
        'Stayed the same:',
        ...still.slice(0, MOST_FOUND).map(([key, [first]]) => `${key}: ${show(first![1])}`),
      )
    else if (still.length)
      lines.push(
        `${still.length} values stayed the same. Use find to see some, or live_values for all`,
      )
  }
  return lines.join('\n')
}
