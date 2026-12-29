// What the chat in the game used: a line for each time it ran Claude Code. Threads can be deleted, and this stays.
import { appendFileSync, mkdirSync } from 'node:fs'
import { dirname } from 'node:path'

export type Purpose = 'answer' | 'suggestions' | 'title'
type Tokens = { input: number; output: number; cacheRead: number; cacheWrite: number; cost: number }
type Run = { at: number; for: Purpose; models: Record<string, Tokens> }

type Sum = { cost: number; tokens: number }
export type Period = Sum & {
  name: string
  bars: (Sum & { label: string })[]
  models: (Tokens & { model: string })[]
  /** The part of it that went to titles and suggestions. */
  extras: Sum
}
export type Usage = { periods: Period[]; all: Sum & { since?: number } }

const number = (value: unknown) => (typeof value === 'number' && value > 0 ? value : 0)

/**
 * Notes what a result of Claude Code says it used. In a conversation that goes on, its `modelUsage` has all of the
 * earlier answers too, so this goes by the other one.
 */
export function note(file: string, purpose: Purpose, result: Record<string, any>): void {
  const used: Record<string, any> = result.model_usage_since_last_result ?? result.modelUsage ?? {}
  const models = Object.fromEntries(
    Object.entries(used).map(([model, each]) => [
      model.replace(/\[.*$/, ''),
      {
        input: number(each.inputTokens),
        output: number(each.outputTokens),
        cacheRead: number(each.cacheReadInputTokens),
        cacheWrite: number(each.cacheCreationInputTokens),
        cost: number(each.costUSD),
      },
    ]),
  )
  if (!Object.keys(models).length) return
  mkdirSync(dirname(file), { recursive: true })
  const run: Run = { at: Date.now(), for: purpose, models }
  appendFileSync(file, `${JSON.stringify(run)}\n`)
}

export async function readRuns(file: string): Promise<Run[]> {
  const source = Bun.file(file)
  if (!(await source.exists())) return []
  return (await source.text()).split('\n').flatMap((line) => {
    try {
      return line ? [JSON.parse(line) as Run] : []
    } catch {
      // Cut off, such as by a full disk. The rest still counts.
      return []
    }
  })
}

const tokensOf = (each: Tokens) => each.input + each.output + each.cacheRead + each.cacheWrite

function sum(runs: Run[]): Sum {
  const all = runs.flatMap((run) => Object.values(run.models))
  return {
    cost: all.reduce((total, each) => total + each.cost, 0),
    tokens: all.reduce((total, each) => total + tokensOf(each), 0),
  }
}

function byModel(runs: Run[]): Period['models'] {
  const models = new Map<string, Tokens & { model: string }>()
  for (const [model, each] of runs.flatMap((run) => Object.entries(run.models))) {
    const total = models.get(model)
    if (!total) models.set(model, { model, ...each })
    else
      for (const key of ['input', 'output', 'cacheRead', 'cacheWrite', 'cost'] as const)
        total[key] += each[key]
  }
  return [...models.values()].sort((a, b) => b.cost - a.cost)
}

/** Days and hours are the player's own. */
export function usage(runs: Run[], now = new Date()): Usage {
  const day = (back: number) =>
    new Date(now.getFullYear(), now.getMonth(), now.getDate() - back).getTime()
  const period = (name: string, starts: number[], label: (start: Date) => string): Period => {
    const mine = runs.filter((run) => run.at >= starts[0]!)
    return {
      name,
      ...sum(mine),
      bars: starts.map((start, i) => ({
        label: label(new Date(start)),
        ...sum(mine.filter((run) => run.at >= start && run.at < (starts[i + 1] ?? Infinity))),
      })),
      models: byModel(mine),
      extras: sum(mine.filter((run) => run.for !== 'answer')),
    }
  }
  const days = (count: number) => Array.from({ length: count }, (_, i) => day(count - 1 - i))
  const date = (start: Date) =>
    start.toLocaleDateString('en-GB', { weekday: 'short', day: 'numeric', month: 'short' })
  const hours = Array.from({ length: 24 }, (_, hour) =>
    new Date(now.getFullYear(), now.getMonth(), now.getDate(), hour).getTime(),
  )
  return {
    periods: [
      period('Today', hours, (start) => `${String(start.getHours()).padStart(2, '0')}:00`),
      period('7 days', days(7), date),
      period('30 days', days(30), date),
    ],
    all: { ...sum(runs), since: runs[0]?.at },
  }
}
