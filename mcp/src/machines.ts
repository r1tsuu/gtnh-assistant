// How fast a machine really runs a recipe. GregTech's own code works that out in the game, on a copy of the machine.
import type { Recipe } from './api.js'

/** A machine to try: one in the world, or one that's described. */
export type Setup = {
  position?: [number, number, number]
  dimension?: number
  machine?: string
  hatches?: { item: string; count: number }[]
  /** Its coils, glass and whatever else comes in tiers. */
  blocks?: string[]
  size?: number
  holds?: string
  parallel?: number
  /** For a generator or a boiler, in place of a recipe. Without a rate it gets all it takes. */
  burns?: Supply
  /** Whatever it gets besides the fuel: oxygen, lubricant, water. */
  with?: Supply[]
  /** A turbine's. */
  rotor?: { size: string; material: string }
}
type Supply = { item: string; perSecond?: number }

/** Stands for energy where an item's key would go, counted in EU. */
export const POWER = 'power'
/** In ticks. */
export const HOUR = 72000

/** One setup in a plan. Without a count, the plan works out how many it takes. */
export type Choice = Setup & { count?: number; recipe?: string }

/** What the game answers. `uses` and `makes` are for one run, with all its parallels. */
export type Tried = {
  machine: string
  name: string
  formed?: boolean
  errors?: string[]
  gaveUp?: boolean
  noRoomFor?: Record<string, number>
  added?: Record<string, number>
  hatches?: Record<string, number>
  blocks?: string[]
  /** The most its biggest hatch holds of one fluid, in liters, and what the usual kinds hold from small to big. Not there for hatches with no limit of their own. */
  tanks?: Partial<Record<'in' | 'out', { holds: number; kinds: Record<string, number> }>>
  volts?: number
  amps?: number
  maintenance?: number
  cleanroom?: boolean
  failure?: string
  ticks?: number
  /** One of these: EU/t, or liters of steam a tick. */
  eut?: number
  steam?: number
  uses?: Record<string, number>
  makes?: Record<string, number>
  /** How many of the recipe a run is, and what a single run is like for a machine in batch mode, which bundles short ones. */
  parallel?: number
  once?: { ticks: number; parallel: number }
  /** Fluids that a tower has no layer for. */
  loses?: string[]
  /** Its first run, for one that gets up to speed in so many seconds. */
  cold?: { ticks: number; eut?: number; steam?: number; parallel: number; seconds: number }
  /** Its blocks as a structure GuideNH reads, when that's asked for, and where the controller faces. */
  model?: string
  facing?: string
  /** It didn't keep running the same way, so the numbers are for its first run. */
  changes?: boolean

  // Only for one that burns something. `uses` and `makes` are for a second then.
  /** EU/t. It's 0 for a boiler, as its steam is in `makes`. */
  generates?: number
  /** What its dynamo hatches take, in EU/t, and the one that was picked when none was given. */
  dynamos?: number
  pickedDynamo?: string
  /** In seconds, until it's up to speed. */
  warmUp?: number
  /** It got the flow that its rotor is best at. */
  rated?: boolean
  /** Fluids it doesn't go without, that nobody gave it, and ones it asked for but does without. */
  needs?: string[]
  couldUse?: string[]
  /** The same when it doesn't run, and what's still wrong with all of those. */
  wants?: string[]
  still?: { with: string[]; failure: string }
  /** Not one of its fuel was used up in this many seconds. */
  lastsOver?: number
}

/** `ticks` and `parallel` are for a run, `volts` is what the machine takes. */
export type Speed = {
  once?: Tried['once']
  volts?: number
  generates?: number
  ticks: number
  eut: number
  steam: number
  uses: Record<string, number>
  makes: Record<string, number>
  parallel: number
}

/** A recipe at its own speed, once at a time. */
export const ownSpeed = (recipe: Recipe): Speed => {
  const sum = (parts: { item: string; count: number; chance?: number }[]) => {
    const out: Record<string, number> = {}
    for (const part of parts)
      out[part.item] = (out[part.item] ?? 0) + (part.count * (part.chance ?? 10000)) / 10000
    return out
  }
  const uses = sum(
    recipe.inputs
      .filter((input) => !input.kept && input.options.length)
      .map((input) => ({ ...input, item: input.options[0]! })),
  )
  return {
    ticks: recipe.ticks!,
    eut: recipe.eut ?? 0,
    steam: 0,
    uses,
    makes: sum(recipe.outputs),
    parallel: 1,
  }
}

/** Why there are no numbers, or nothing when there are. */
export function problem(tried: Tried): string | undefined {
  if (tried.ticks) return undefined
  const room = tried.noRoomFor
    ? `. No place takes these: ${Object.entries(tried.noRoomFor)
        .map(([hatch, count]) => `${count} ${hatch}`)
        .join(', ')}`
    : ''
  if (tried.formed === false)
    return `${tried.name} doesn't form: ${tried.errors?.join('; ').replaceAll('\n', ' ') || "the game doesn't say why"}${room}${tried.gaveUp ? ". It's a big one, and finding places for its hatches took too long. Try one that's built in the world" : ''}`
  const still = tried.still
    ? `. With ${tried.still.with.join(' and ')} too: ${tried.still.failure}`
    : tried.wants?.length
      ? `. It asked for ${tried.wants.join(' and ')}`
      : ''
  return `${tried.name} doesn't start: ${tried.failure ?? "the game doesn't say why"}${still}${room}`
}

export type Tight = {
  item: string
  takes: boolean
  liters: number
  holds: number
  stops: boolean
  /** The smallest hatch that has room. */ hatch?: string
}

/** The smallest usual hatch that holds this much. */
export const hatchFor = (tried: Tried | undefined, side: 'in' | 'out', liters: number) =>
  Object.entries(tried?.tanks?.[side]?.kinds ?? {})
    .toSorted(([, a], [, b]) => a - b)
    .find(([, holds]) => holds >= liters)?.[0]

/**
 * How much of each fluid a hatch has to hold, in liters: once the recipe to start at all, and what it does at once when
 * it's busy all the time. With less room it does fewer at once. A batch is only that, one after the other.
 */
export const roomFor = (
  { parallel = 1, once }: Pick<Tried, 'once' | 'parallel'>,
  amounts: Record<string, number> = {},
  busy = 1,
): Record<string, number> =>
  Object.fromEntries(
    Object.entries(amounts)
      .filter(([item]) => item.startsWith('fluid:'))
      .map(([item, liters]) => [
        item,
        (liters / (parallel || 1)) * Math.max(1, (once?.parallel ?? parallel) * Math.min(1, busy)),
      ]),
  )

/** Fluids that none of the hatches has room for. Unless `stops`, it runs, but too slowly for what it has to do. */
export const tight = (
  tried: Tried,
  busy = 1,
  uses = roomFor(tried, tried.uses, busy),
  makes = roomFor(tried, tried.makes, busy),
): Tight[] =>
  (
    [
      ['in', uses, tried.uses],
      ['out', makes, tried.makes],
    ] as const
  ).flatMap(([side, fluids, all]) => {
    const holds = tried.tanks?.[side]?.holds
    if (holds === undefined || tried.generates !== undefined) return []
    return Object.entries(fluids)
      .filter(([, liters]) => liters > holds * (1 + 1e-9))
      .map(([item, liters]) => {
        const hatch = hatchFor(tried, side, liters)
        return {
          item,
          takes: side === 'in',
          liters,
          holds,
          stops: (all?.[item] ?? 0) / (tried.parallel || 1) > holds,
          ...(hatch && { hatch }),
        }
      })
  })

/** It's the wrong machine for the recipe, so another recipe may do. */
export const isWrongRecipe = (tried: Tried) => !!tried.failure?.startsWith("It doesn't run ")

export const speedOf = (tried: Tried): Speed => ({
  ...(tried.once && { once: tried.once }),
  ...(tried.volts && { volts: tried.volts }),
  ...(tried.generates !== undefined && { generates: tried.generates }),
  ticks: tried.ticks!,
  eut: tried.eut ?? 0,
  steam: tried.steam ?? 0,
  uses: tried.uses ?? {},
  makes: { ...tried.makes, ...(tried.generates && { [POWER]: tried.generates * tried.ticks! }) },
  parallel: tried.parallel ?? 1,
})

/** What a generator does, in the shape of a recipe, so that a plan can go on from what it uses. */
export const burning = (tried: Tried, fuel: string): Recipe => ({
  id: `${tried.name} on ${fuel}`,
  map: tried.name,
  inputs: Object.entries(tried.uses ?? {}).map(([item, count]) => ({ options: [item], count })),
  outputs: Object.entries(tried.makes ?? {}).map(([item, count]) => ({ item, count })),
  ticks: tried.ticks!,
})
