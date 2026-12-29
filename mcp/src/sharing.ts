// One machine that does several steps of a line in turns.
import type { Recipe } from './api.js'
import type { Group, Rate } from './planner.js'
import { hatchFor, roomFor, type Setup, tight, type Tried } from './machines.js'

/** In the order a multiblock looks through them. It takes the first whose inputs are there. */
const COLORS = [
  'black',
  'red',
  'green',
  'brown',
  'blue',
  'purple',
  'cyan',
  'light gray',
  'gray',
  'pink',
  'lime',
  'yellow',
  'light blue',
  'magenta',
  'orange',
  'white',
]
/** A step that's busier than this gets a machine of its own unless it's asked for. */
const BUSY = 0.5

export type Member = {
  rate: Rate
  group: Group
  /** What its buses and hatches are painted, when the machine would mix up the recipes otherwise. */
  color?: string
  /** Circuits, molds and whatever else has to be in there for it. */
  keeps: string[]
}
export type Pool = {
  /** A letter to tell them apart. */
  id: string
  /** Either the plan has them share it, or it only could. */
  isUsed: boolean
  steps: Member[]
  built: number
  /** Of all of them together, where 1 is all the time. */
  busy: number
  /** With what every recipe needs, as the game tried it. */
  hatches?: Record<string, number>
  /** It only has room with a hatch for four fluids to each recipe. */
  quads?: true
  /** Nothing else runs on what some of them take, so they have the same buses and hatches. */
  isMixed?: true
  /** Why they can't all be in there. */
  problem?: string
}

const setupOf = ({ setup, recipe }: Group) => {
  const { count: _, recipe: __, ...machine } = setup!
  return JSON.stringify([recipe.map, machine])
}

/** Steps go together as long as nothing else would run on what's in there then. */
async function together(steps: Member[], mixes: Tools['mixes']): Promise<Member[][]> {
  const colors: Member[][] = []
  for (const step of steps) {
    let found: Member[] | undefined
    for (const some of colors)
      if (!found && !(await mixes([...some, step].map(({ group }) => group.recipe)))) found = some
    if (found) found.push(step)
    else colors.push([step])
  }
  return colors
}

export type Tools = {
  name: (item: string) => string
  run?: ((setup: Setup, recipe?: string) => Promise<Tried>) | undefined
  /** A hatch for four fluids. */
  quad?: string | undefined
  /** Whether another recipe runs on some of what these take. */
  mixes: (recipes: Recipe[]) => Promise<boolean>
}

export async function sharing(
  rates: Rate[],
  share: string[][] | true | undefined,
  { name, run, quad, mixes }: Tools,
): Promise<Pool[]> {
  const groups = rates
    .flatMap((rate) => rate.groups.map((group) => ({ rate, group })))
    .filter(({ group }) => group.setup && !group.setup.burns && group.built)
  type Some = typeof groups
  const pools: Omit<Pool, 'id'>[] = []
  const add = (some: Some, isUsed: boolean) => {
    const all = some.reduce((sum, { group }) => sum + group.machines, 0)
    const count = Math.max(...some.map(({ group }) => group.setup!.count ?? 0))
    const built = count || Math.max(1, Math.ceil(all - 1e-9))
    // The quick ones first, or the busy ones would never let them have a turn.
    const steps = some
      .toSorted((a, b) => a.group.machines - b.group.machines)
      .map((each): Member => ({
        ...each,
        keeps: each.group.recipe.inputs
          .filter((input) => input.kept && input.options.length)
          .map((input) => input.options[0]!),
      }))
    pools.push({ isUsed, steps, built, busy: all / built })
  }
  const taken = new Set<Group>()
  const take = (some: Some, isUsed: boolean) => {
    for (const { group } of some) taken.add(group)
    add(some, isUsed)
  }

  if (Array.isArray(share))
    for (const items of share) {
      const some = items
        .map((item) => {
          const rate = rates.find((each) => [each, ...each.also].some((made) => made.item === item))
          if (!rate)
            throw new Error(
              `No step makes or recycles ${name(item)} (${item}), so it can't share a machine`,
            )
          const found = groups.filter((each) => each.rate === rate)
          if (!found.length)
            throw new Error(`Give ${name(item)} (${item}) a setup, to say which machine it shares`)
          return found
        })
        .flat()
      const unique = [...new Set(some)]
      if (unique.some(({ group }) => taken.has(group))) throw new Error('A step is in share twice')
      const kinds = new Set(unique.map(({ group }) => setupOf(group)))
      if (kinds.size > 1)
        throw new Error(
          `These can't share a machine, since their setups or their kinds of recipe aren't the same: ${unique.map(({ rate, group }) => `${name(rate.item)} in ${group.tried?.name}, ${setupOf(group)}`).join('; ')}`,
        )
      if (unique.length > 1) take(unique, true)
    }
  // A machine that stands there is the same one, whatever the plan says.
  const same = (some: Some, key: (group: Group) => string | undefined) =>
    [
      ...Map.groupBy(
        some.filter(({ group }) => !taken.has(group) && key(group) !== undefined),
        ({ group }) => key(group)!,
      ).values(),
    ].filter((each) => each.length > 1)
  for (const some of same(
    groups,
    ({ setup }) => setup?.position && JSON.stringify([setup.dimension, setup.position]),
  ))
    take(some, true)
  for (const some of same(
    groups.filter(({ group }) => !group.setup!.count && group.machines <= BUSY),
    setupOf,
  ))
    take(some, share === true)

  await Promise.all(
    pools.map(async (pool) => {
      const { steps } = pool
      const [{ group }] = steps as [Member]
      if (!run || group.setup!.position) return
      const { count: _, recipe: __, ...machine } = group.setup!
      const fluids = (some: Member[], kind: 'makes' | 'uses') =>
        new Set(
          some.flatMap((each) =>
            Object.keys(each.group.speed[kind]).filter((item) => item.startsWith('fluid:')),
          ),
        ).size
      /** The most any step needs room for. Doing fewer at once is fine for as long as all of them still get their turn. */
      const most = (kind: 'makes' | 'uses') => {
        const out: Record<string, number> = {}
        for (const { group: each } of steps)
          for (const [item, liters] of Object.entries(
            roomFor(each.speed, each.speed[kind], pool.busy),
          ))
            out[item] = Math.max(out[item] ?? 0, liters)
        return out
      }
      const [uses, makes] = [most('uses'), most('makes')]
      /** The smallest hatch with that much room. */
      const roomy = (side: 'in' | 'out', amounts: Record<string, number>) =>
        hatchFor(
          steps.find((each) => each.group.tried?.tanks?.[side])?.group.tried,
          side,
          Math.max(0, ...Object.values(amounts)),
        )
      /** With a bus and its own tanks for each color, and a tank for each fluid that comes out. */
      const fits = async (colors: Member[][], four: string | undefined) => {
        const hatches = new Map<string, number>()
        for (const { group: each } of steps)
          for (const [hatch, count] of Object.entries(each.tried?.hatches ?? {}))
            hatches.set(hatch, Math.max(hatches.get(hatch) ?? 0, count))
        const set = (kind: RegExp, count: number, as?: string) => {
          const found = [...hatches.keys()].filter((hatch) => kind.test(name(hatch)))
          for (const hatch of found) hatches.delete(hatch)
          if (count && (as ?? found[0])) hatches.set(as ?? found[0]!, count)
        }
        set(
          /^input hatch/i,
          colors.reduce((sum, some) => sum + Math.ceil(fluids(some, 'uses') / (four ? 4 : 1)), 0),
          four ?? roomy('in', uses),
        )
        set(/^input bus/i, colors.length)
        set(/^output hatch/i, fluids(steps, 'makes'), roomy('out', makes))
        const tried = await run(
          { ...machine, hatches: [...hatches].map(([item, count]) => ({ item, count })) },
          group.recipe.id,
        ).catch(() => undefined)
        return tried?.ticks && !tried.noRoomFor && !tight(tried, 1, uses, makes).length
          ? Object.fromEntries(hatches)
          : undefined
      }

      // The fewer colors, the less there is to paint, and with one there's none. It never takes more hatches either.
      const colors = await together(steps, mixes)
      for (const four of quad ? [undefined, quad] : [undefined]) {
        const hatches = colors.length <= COLORS.length && (await fits(colors, four))
        if (!hatches) continue
        if (colors.length > 1)
          colors.forEach((some, i) => some.forEach((each) => (each.color = COLORS[i]!)))
        Object.assign(pool, {
          hatches,
          ...(four && { quads: true }),
          ...(colors.length < steps.length && { isMixed: true }),
        })
        return
      }
      pool.problem = `there's no room for the buses and hatches of all of them${quad ? ', even with quadruple input hatches' : ''}`
    }),
  )
  return pools.map((pool, i) => ({ id: String.fromCharCode(65 + i), ...pool }))
}
