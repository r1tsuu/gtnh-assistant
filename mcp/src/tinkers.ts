// Which Tinkers' tool to make, from what, and with which modifiers. The game does the building: this picks what to try,
// checks what the player has for it, and ranks what comes back.
import type { Recipe } from './api.js'
import { tierOf } from './planner.js'
import { rounded, TIERS } from './text.js'

export type Role = 'accessory' | 'extra' | 'handle' | 'head'
export type Goal = 'balanced' | 'damage' | 'durability' | 'level' | 'speed'
/** `counts`: a head's numbers are averaged in, a handle multiplies the durability, and the rest only adds its traits. */
export type Kind = {
  key: string
  name: string
  traits: string[]
  roles: { role: Role; part: string; counts: 'handle' | 'head' | 'none' }[]
  area: [number, number, number]
}
export type Material = {
  name: string
  durability: number
  speed: number
  attack: number
  level: number
  handle: number
  reinforced: number
  stonebound: number
  ability?: string
}
export type Part = {
  key: string
  name: string
  material: number
  roles: Role[]
  builder?: { pattern: string; cost: number }[]
  casting?: { fluid: string; amount: number; cast?: string; consumed?: boolean }[]
}
export type Parts = {
  tool: string
  parts: Part[]
  materials: Record<string, Material>
  /** By material: what the Part Builder takes. */
  builds: Record<string, { item: string; value: number }[]>
  /** By fluid: what the smeltery makes it from. */
  melts: Record<string, { item: string; amount: number }[]>
}
export type Stats = {
  tool: string
  name: string
  materials: Partial<Record<Role, { id: number; name: string }>>
  durability: number
  damage: number
  broken?: boolean
  /** Each level saves a tenth of the wear. */
  reinforced: number
  stonebound: number
  speed: number
  attack: number
  area: [number, number, number]
  slots: number
  level: number
  levelName: string
  /** What it mines once it has the boost that mining or a mob head gives. */
  boosted: number
  boostedName: string
  boostXp?: number
  boostNeeds?: number
  toolLevel?: number
  xp?: number
  xpNeeds?: number
  /** The next tool level that brings a slot, and the XP to there. */
  slotLevel?: number
  slotXp?: number
  effects: string[]
}
export type Used = { item: string; name: string; count: number }
export type Option = {
  id: string
  key: string
  items: Used[]
  slots: number
  full?: boolean
  stats: Stats
}
export type Try = {
  tool?: string
  build?: string[]
  swap?: Partial<Record<Role, string>>
  add?: string[]
  options?: boolean
}
export type Result = {
  error?: string
  stats?: Stats
  added?: { id: string; items: Used[]; slots: number }[]
  options?: Option[]
}
export type Attempt = (tries: Try[]) => Promise<Result[]>

/** What the player has to make parts with. */
export type Shop = {
  stock: ReadonlyMap<string, number>
  /** The names of the machines and Tinkers' blocks they own. */
  machines: string[]
  smeltery: boolean
  name: (item: string) => string
  mapName: (map: string) => string
  /** The items `@*` stands for. */
  variants: (option: string) => string[]
  recipes: Record<string, Recipe[]>
}

export type Way = {
  how: 'builder' | 'casting' | 'have' | 'machine'
  uses: { item: string; count: number }[]
  text: string
  /** What the player doesn't have for it. Without any, they can make it now. */
  lacks: string[]
  /** Kept when used, and cheap to make. */
  also: string[]
}

export const ROLES: Role[] = ['head', 'handle', 'accessory', 'extra']
const MOST = 1500
const BATCH = 300

/** Ammo, bows and shields go by other numbers than these. */
export const isRanked = (kind: Kind) =>
  !kind.traits.some((trait) => ['ammo', 'bow', 'thrown', 'windup'].includes(trait)) &&
  kind.key.startsWith('TConstruct:')
export const isWeapon = (kind: Kind) =>
  kind.traits.includes('weapon') && kind.key !== 'TConstruct:hammer'
/** These need the right mining level, and start one lower until they're boosted. */
const goesByLevel = (kind: Kind) => ['TConstruct:pickaxe', 'TConstruct:hammer'].includes(kind.key)

// What can be made

/** A single block's tier from its name. Undefined when it isn't a machine for this map. */
export function machineTier(machine: string, map: string): number | undefined {
  if (map === 'Extruder' && machine === 'Industrial Extrusion Machine') return TIERS.length
  const found = machine.match(/^(Basic|Advanced|Elite) (.+?)(?: (II|III|IV|V))?$/)
  if (!found || found[2] !== map) return undefined
  const step = ['', 'II', 'III', 'IV', 'V'].indexOf(found[3] ?? '')
  return { Basic: 1, Advanced: 2, Elite: 6 }[found[1] as 'Basic']! + step
}

const count = (shop: Shop, stock: ReadonlyMap<string, number>, option: string) =>
  shop.variants(option).map((item) => ({ item, has: stock.get(item) ?? 0 }))

/** The first of these the player has enough of, with the least left over. */
function pick(
  shop: Shop,
  stock: ReadonlyMap<string, number>,
  from: { item: string; worth: number }[],
  need: number,
) {
  const fits = from.flatMap(({ item: option, worth }) =>
    count(shop, stock, option).map(({ item, has }) => ({
      item,
      has,
      count: Math.ceil(need / worth),
      waste: Math.ceil(need / worth) * worth - need,
    })),
  )
  return fits
    .filter((each) => each.has >= each.count)
    .sort((a, b) => a.waste - b.waste || a.count - b.count || b.has - a.has)[0]
}

const line = (shop: Shop, uses: Way['uses']) =>
  uses.map((use) => `${use.count} ${shop.name(use.item)}`).join(' + ')

function ways(part: Part, all: Parts, shop: Shop, stock: ReadonlyMap<string, number>): Way[] {
  const out: Way[] = []
  if ((stock.get(part.key) ?? 0) > 0)
    out.push({
      how: 'have',
      uses: [{ item: part.key, count: 1 }],
      text: 'they have one',
      lacks: [],
      also: [],
    })
  // A plain stick is a wooden rod.
  const stick = 'minecraft:stick@0'
  if (part.key === 'TConstruct:toolRod@0' && stock.get(stick))
    out.push({
      how: 'have',
      uses: [{ item: stick, count: 1 }],
      text: 'a plain Stick',
      lacks: [],
      also: [],
    })

  const materials = all.builds[part.material] ?? []
  for (const { pattern, cost } of part.builder ?? []) {
    if (!materials.length) continue
    const found = pick(
      shop,
      stock,
      materials.map((each) => ({ item: each.item, worth: each.value })),
      cost,
    )
    const plain = materials.find((each) => each.value === 2) ?? materials[0]!
    const uses = [
      found
        ? { item: found.item, count: found.count }
        : { item: plain.item, count: Math.ceil(cost / plain.value) },
    ]
    out.push({
      how: 'builder',
      uses,
      text: `Part Builder, ${line(shop, uses)}`,
      lacks: found ? [] : [line(shop, uses)],
      also: stock.get(pattern) ? [] : [patternName(shop.name(pattern))],
    })
  }

  // A clay cast breaks, so it's only for what has no other.
  const casting = [...(part.casting ?? [])].sort(
    (a, b) => Number(a.consumed ?? false) - Number(b.consumed ?? false),
  )[0]
  if (casting) {
    const melts = all.melts[casting.fluid] ?? []
    const found = pick(
      shop,
      stock,
      melts.map((each) => ({ item: each.item, worth: each.amount })),
      casting.amount,
    )
    const plain = melts.find((each) => each.amount === 144 && !each.item.endsWith('@*')) ?? melts[0]
    const uses = found
      ? [{ item: found.item, count: found.count }]
      : plain
        ? [{ item: plain.item, count: Math.ceil(casting.amount / plain.amount) }]
        : []
    const what = uses.length
      ? line(shop, uses)
      : `${casting.amount} L of ${shop.name(`fluid:${casting.fluid}`)}`
    out.push({
      how: 'casting',
      uses,
      text: `smeltery, ${what}`,
      lacks: [...(found ? [] : [what]), ...(shop.smeltery ? [] : ['a smeltery'])],
      also: casting.cast && !stock.get(casting.cast) ? [shop.name(casting.cast)] : [],
    })
  }

  for (const recipe of shop.recipes[part.key] ?? []) {
    const uses: Way['uses'] = []
    const lacks: string[] = []
    const also: string[] = []
    for (const input of recipe.inputs) {
      const options = input.options.flatMap((option) => count(shop, stock, option))
      const found = options.find((option) => option.has >= input.count && option.has > 0)
      const item = found?.item ?? options[0]?.item
      if (!item) continue
      if (input.kept) {
        if (!found) also.push(shop.name(item))
        continue
      }
      uses.push({ item, count: input.count })
      if (!found) lacks.push(line(shop, [{ item, count: input.count }]))
    }
    let where = 'crafting'
    if (recipe.map !== 'crafting') {
      const map = shop.mapName(recipe.map)
      const tier = tierOf(recipe.eut ?? 0)
      where = `${TIERS[tier]} ${map}`
      if (!shop.machines.some((machine) => (machineTier(machine, map) ?? -1) >= tier))
        lacks.push(`${/^[AEIOU]|^[LMH]V/.test(where) ? 'an' : 'a'} ${where}`)
    }
    out.push({ how: 'machine', uses, text: `${where}, ${line(shop, uses)}`, lacks, also })
  }
  return out
}

/** The server has no translation for most of these. */
const patternName = (name: string) => (/^item\.|:/.test(name) ? 'pattern for it' : name)

const ORDER: Way['how'][] = ['have', 'builder', 'casting', 'machine']

/** The easiest way to a part with this stock. Undefined when nothing makes it. */
export function wayTo(part: Part, all: Parts, shop: Shop, stock = shop.stock): undefined | Way {
  return ways(part, all, shop, stock).sort(
    (a, b) =>
      a.lacks.length - b.lacks.length ||
      ORDER.indexOf(a.how) - ORDER.indexOf(b.how) ||
      a.also.length - b.also.length,
  )[0]
}

/** One way for each part, where no item is used twice. */
export function waysTo(parts: Part[], all: Parts, shop: Shop): (undefined | Way)[] {
  const left = new Map(shop.stock)
  return parts.map((part) => {
    const way = wayTo(part, all, shop, left)
    for (const use of way?.lacks.length ? [] : (way?.uses ?? []))
      left.set(use.item, (left.get(use.item) ?? 0) - use.count)
    return way
  })
}

// What's good

/** How many blocks it lasts. Reinforced saves some of the wear. */
export const uses = ({ durability, reinforced }: Pick<Stats, 'durability' | 'reinforced'>) =>
  reinforced >= 10 ? 1e7 : durability / (1 - reinforced / 10)

type Weights = { speed: number; uses: number; level: number; attack: number; slots: number }
function weights(kind: Kind, goal: Goal): Weights {
  const base = isWeapon(kind)
    ? { speed: 0, uses: 0.5, level: 0, attack: 1.5, slots: 0.15 }
    : { speed: 1, uses: 0.5, level: goesByLevel(kind) ? 0.3 : 0.05, attack: 0, slots: 0.15 }
  if (goal === 'speed') return { ...base, speed: 3 }
  if (goal === 'durability') return { ...base, uses: 2 }
  if (goal === 'level') return { ...base, level: 1.5 }
  if (goal === 'damage') return { ...base, attack: 4 }
  return base
}

const log = (value: number) => Math.log(Math.max(value, 0.01))

/** Higher is better. Only for comparing tools of one kind. With `now`, mining less than that one costs a lot. */
export function score(stats: Stats, kind: Kind, goal: Goal, now?: Stats): number {
  const by = weights(kind, goal)
  const good =
    by.speed * log(stats.speed) +
    by.uses * log(uses(stats)) +
    by.level * stats.boosted +
    by.attack * log(stats.attack) +
    by.slots * stats.slots
  if (!now || !goesByLevel(kind)) return good
  return good - Math.max(0, now.level - stats.boosted) - 0.15 * Math.max(0, now.level - stats.level)
}

const NO_BONUS = /^(stonebound|jagged|splintering|reinforced)?$/i

/** Without the parts where another is at least as good at everything. Of equal ones, the first stays. */
export function worthTrying(
  parts: Part[],
  counts: Kind['roles'][number]['counts'],
  all: Parts,
): Part[] {
  const numbers = (part: Part) => {
    const of = all.materials[part.material]!
    if (counts === 'head') return [of.durability, of.speed, of.attack, of.level, of.reinforced]
    return counts === 'handle' ? [of.handle, of.reinforced] : [of.reinforced]
  }
  const bonus = (part: Part) => all.materials[part.material]!.ability ?? ''
  return parts.filter((part, i) => {
    const mine = numbers(part)
    return !parts.some((other, j) => {
      if (i === j || (!NO_BONUS.test(bonus(part)) && bonus(part) !== bonus(other))) return false
      const theirs = numbers(other)
      const same = theirs.every((value, k) => value === mine[k])
      // With equal numbers, what isn't stonebound or jagged goes first: that changes as the tool wears.
      const wear = (each: Part) => Math.abs(all.materials[each.material]!.stonebound)
      if (same)
        return bonus(other) === bonus(part) || NO_BONUS.test(bonus(part))
          ? wear(other) < wear(part) || (wear(other) === wear(part) && j < i)
          : false
      return theirs.every((value, k) => value >= mine[k]!)
    })
  })
}

/** Roughly how much a material brings to a role, to try the likely ones when there are too many. */
function promise(
  part: Part,
  counts: Kind['roles'][number]['counts'],
  kind: Kind,
  goal: Goal,
  all: Parts,
): number {
  const of = all.materials[part.material]!
  const by = weights(kind, goal)
  const bonus = NO_BONUS.test(of.ability ?? '') ? 0 : 0.15
  if (counts === 'head')
    return (
      by.speed * log(of.speed) +
      by.uses * log(uses(of)) +
      by.level * of.level +
      by.attack * log(of.attack) +
      bonus
    )
  return (counts === 'handle' ? by.uses * log(of.handle) : 0) + of.reinforced * 0.05 + bonus
}

/** Every combination of these, with the likely ones only when that's too many for the game to try. */
export function combinations(choices: Part[][], most = MOST): Part[][] {
  const lists = choices.map((list) => [...list])
  const total = () => lists.reduce((product, list) => product * list.length, 1)
  while (total() > most)
    lists.reduce((long, list) => (list.length > long.length ? list : long)).pop()
  return lists.reduce<Part[][]>(
    (done, list) => done.flatMap((start) => list.map((part) => [...start, part])),
    [[]],
  )
}

export async function inBatches(attempt: Attempt, tries: Try[]): Promise<Result[]> {
  const out: Result[] = []
  for (let i = 0; i < tries.length; i += BATCH)
    out.push(...(await attempt(tries.slice(i, i + BATCH))))
  return out
}

export type Build = { parts: Part[]; ways: (undefined | Way)[]; stats: Stats; score: number }
export type Search = {
  kind: Kind
  all: Parts
  shop: Shop
  goal: Goal
  /** Only what the player can make now. */
  owned: boolean
  /** The tool to compare with. */
  now?: Stats | undefined
  /** Only these materials, and all of them, however bad. */
  allowed?: (material: Material) => boolean
}

/** What each role can be made from. With `owned`, only what the player can make now. */
export function choices({
  kind,
  all,
  shop,
  owned,
  allowed = () => true,
}: Search): { role: Role; counts: Kind['roles'][number]['counts']; parts: Part[] }[] {
  const reachable = new Map(all.parts.map((part) => [part, wayTo(part, all, shop)]))
  return kind.roles.map(({ role, counts }) => {
    const parts = all.parts.filter(
      (part) =>
        part.roles.includes(role) &&
        allowed(all.materials[part.material]!) &&
        reachable.get(part) &&
        (!owned || !reachable.get(part)!.lacks.length),
    )
    // The easy ones first, so that those stay when others are no better.
    const effort = (part: Part) =>
      reachable.get(part)!.lacks.length * 10 + ORDER.indexOf(reachable.get(part)!.how)
    return { role, counts, parts: parts.sort((a, b) => effort(a) - effort(b)) }
  })
}

/** The best new tools, best first, and how many the game built to find them. */
export async function newTools(
  search: Search,
  attempt: Attempt,
): Promise<{ builds: Build[]; tried: number; empty: Role[] }> {
  const { kind, all, shop, goal, owned, now } = search
  const roles = choices(search)
  const empty = roles.filter(({ parts }) => !parts.length).map(({ role }) => role)
  if (empty.length) return { builds: [], tried: 0, empty }
  const lists = roles.map(({ counts, parts }) =>
    (search.allowed ? parts : worthTrying(parts, counts, all)).sort(
      (a, b) => promise(b, counts, kind, goal, all) - promise(a, counts, kind, goal, all),
    ),
  )
  const tries = combinations(lists)
  const results = await inBatches(
    attempt,
    tries.map((parts) => ({ build: parts.map((part) => part.key) })),
  )
  const builds = results
    .flatMap(({ stats }, i) =>
      stats ? [{ parts: tries[i]!, stats, score: score(stats, kind, goal, now) }] : [],
    )
    .sort((a, b) => b.score - a.score)
    .map((build) => ({ ...build, ways: waysTo(build.parts, all, shop) }))
    // Two parts can each be possible, and not both.
    .filter((build) => !owned || build.ways.every((way) => way && !way.lacks.length))
  return { builds, tried: tries.length, empty }
}

/** The best build for each head, since the same head with another binding is hardly another option. */
export function varied(builds: Build[], limit: number): Build[] {
  const heads = new Set<number>()
  return builds
    .filter((build) => !heads.has(build.parts[0]!.material) && heads.add(build.parts[0]!.material))
    .slice(0, limit)
}

export type Swap = { role: Role; part: Part; way?: undefined | Way; stats: Stats; score: number }

/** Other parts for a tool, best first. Only those the game takes. */
export async function swaps(
  search: Search & { ref: string; now: Stats },
  attempt: Attempt,
): Promise<{ found: Swap[]; together?: { swaps: Swap[]; stats: Stats; score: number } }> {
  const { kind, all, shop, goal, now, ref } = search
  const tries = choices(search).flatMap(({ role, counts, parts }) => {
    const other = parts.filter((part) => part.material !== now.materials[role]?.id)
    return (search.allowed ? other : worthTrying(other, counts, all)).map((part) => ({
      role,
      part,
    }))
  })
  const results = await inBatches(
    attempt,
    tries.map(({ role, part }) => ({ tool: ref, swap: { [role]: part.key } })),
  )
  const found = results
    .flatMap(({ stats }, i) =>
      stats
        ? [
            {
              ...tries[i]!,
              way: wayTo(tries[i]!.part, all, shop),
              stats,
              score: score(stats, kind, goal, now),
            },
          ]
        : [],
    )
    .sort((a, b) => b.score - a.score)
  const start = score(now, kind, goal, now)
  // The best for each role that helps, all at once.
  const best = kind.roles.flatMap(
    ({ role }) => found.find((swap) => swap.role === role && swap.score > start) ?? [],
  )
  if (best.length < 2) return { found }
  const [both] = await attempt([
    { tool: ref, swap: Object.fromEntries(best.map((swap) => [swap.role, swap.part.key])) },
  ])
  const paid = waysTo(
    best.map((swap) => swap.part),
    all,
    shop,
  )
  if (!both?.stats || (search.owned && paid.some((way) => !way || way.lacks.length)))
    return { found }
  return {
    found,
    together: { swaps: best, stats: both.stats, score: score(both.stats, kind, goal, now) },
  }
}

const NUMBERS = ['speed', 'durability', 'attack', 'level', 'boosted', 'reinforced'] as const
/** Whether a modifier shows in the numbers. The others, such as Silky or Luck, are a matter of taste. */
export const changesNumbers = (option: Option, now: Stats) =>
  NUMBERS.some((name) => option.stats[name] !== now[name]) ||
  String(option.stats.area) !== String(now.area)

export const canPay = (option: Pick<Option, 'items'>, shop: Shop) =>
  option.items.every(({ item, count: need }) =>
    count(shop, shop.stock, item).some(({ has }) => has >= need),
  )

/** Fills the free slots one by one with what helps the goal most. `items` are used up along the way. */
export async function fill(
  start: Try,
  now: Stats,
  kind: Kind,
  goal: Goal,
  shop: Shop,
  owned: boolean,
  attempt: Attempt,
): Promise<{ steps: { option: Option; from: Stats }[]; stats: Stats }> {
  const steps: { option: Option; from: Stats }[] = []
  const left = new Map(shop.stock)
  let stats = now
  while (stats.slots > 0 && steps.length < 12) {
    const [result] = await attempt([
      {
        ...start,
        add: [...(start.add ?? []), ...steps.map((step) => step.option.id)],
        options: true,
      },
    ])
    const good = (result?.options ?? [])
      .filter(
        (option) =>
          !option.full &&
          option.slots > 0 &&
          changesNumbers(option, stats) &&
          (!owned || canPay(option, { ...shop, stock: left })),
      )
      .map((option) => ({
        option,
        gain:
          score(option.stats, kind, goal, now) -
          score(stats, kind, goal, now) +
          weights(kind, goal).slots * option.slots,
      }))
      .sort((a, b) => b.gain - a.gain)[0]
    if (!good || good.gain <= 0) break
    steps.push({ option: good.option, from: stats })
    for (const { item, count: used } of good.option.items) {
      const from = count(shop, left, item).find(({ has }) => has >= used)
      if (from) left.set(from.item, from.has - used)
    }
    stats = good.option.stats
  }
  return { steps, stats }
}

// How it reads

const LEVEL = /^\d+\s*-\s*/
/** "4 (Redstone)", for what it can mine at that level. The highest ones have no name. */
const named = (level: number, name: string) =>
  name === String(level) ? name : `${level} (${name.replace(LEVEL, '')})`
const roman = (value: number) =>
  ['', 'I', 'II', 'III', 'IV', 'V', 'VI', 'VII', 'VIII', 'IX', 'X'][value] ?? String(value)
export const whole = (value: number) => Math.round(value).toLocaleString('en-US')
const materialsOf = (stats: Stats, kind: Kind) =>
  kind.roles
    .flatMap(({ role, part }) =>
      stats.materials[role] ? [`${stats.materials[role]!.name} ${part}`] : [],
    )
    .join(', ')

function levelText(stats: Stats, kind: Kind): string {
  const now = `mining level ${named(stats.level, stats.levelName)}`
  if (stats.boosted === stats.level || !goesByLevel(kind)) return now
  return `${now}, ${named(stats.boosted, stats.boostedName)} once boosted`
}

/** What it does, in a line. */
export function statsText(stats: Stats, kind: Kind): string {
  const lasts =
    stats.reinforced >= 10
      ? 'unbreakable'
      : `durability ${whole(stats.durability)}${stats.reinforced ? ` (Reinforced ${roman(stats.reinforced)}, so about ${whole(uses(stats))} uses)` : ''}`
  const wear =
    stats.stonebound > 0
      ? [`stonebound ${rounded(stats.stonebound)} (faster and weaker as it wears)`]
      : stats.stonebound < 0
        ? [`jagged ${rounded(-stats.stonebound)} (slower and stronger as it wears)`]
        : []
  const numbers = isWeapon(kind)
    ? [`attack ${stats.attack}`, lasts]
    : [`speed ${rounded(stats.speed)}`, lasts, levelText(stats, kind), `attack ${stats.attack}`]
  const area = Math.max(...stats.area) > 1 ? [`mines ${stats.area.join('x')}`] : []
  return [
    ...numbers,
    ...area,
    ...wear,
    `${stats.slots} free modifier slot${stats.slots === 1 ? '' : 's'}`,
  ].join(', ')
}

/** Its level, and what's left to the boost and the next slot. */
export function xpText(stats: Stats): string {
  if (stats.toolLevel === undefined) return "It doesn't gain XP."
  const out = [`Tool level ${stats.toolLevel}, ${whole(stats.xp!)} of ${whole(stats.xpNeeds!)} XP`]
  if (stats.slotLevel)
    out.push(`the next slot comes at level ${stats.slotLevel}, ${whole(stats.slotXp!)} XP away`)
  if (stats.boostNeeds !== undefined)
    out.push(
      `the mining level boost needs ${whole(Math.max(0, stats.boostNeeds - (stats.boostXp ?? 0)))} more XP of mining, or a mob head`,
    )
  return `${out.join('; ')}.`
}

/** Only what's different. */
export function changes(from: Stats, to: Stats, kind: Kind): string {
  const out: string[] = []
  const step = (name: string, a: number, b: number, show: (value: number) => string = rounded) => {
    if (show(a) !== show(b)) out.push(`${name} ${show(a)} -> ${show(b)}`)
  }
  if (!isWeapon(kind)) step('speed', from.speed, to.speed)
  step('durability', from.durability, to.durability, whole)
  step('Reinforced', from.reinforced, to.reinforced)
  if (!isWeapon(kind) && (from.level !== to.level || from.boosted !== to.boosted)) {
    out.push(
      `mining level ${from.level} -> ${to.boosted > to.level && goesByLevel(kind) ? `${to.level}, ${named(to.boosted, to.boostedName)} once boosted (${whole(Math.max(0, (to.boostNeeds ?? 0) - (to.boostXp ?? 0)))} XP of mining, or a mob head)` : named(to.level, to.levelName)}`,
    )
  }
  step('attack', from.attack, to.attack)
  step(
    from.stonebound < 0 || to.stonebound < 0 ? 'jagged' : 'stonebound',
    Math.abs(from.stonebound),
    Math.abs(to.stonebound),
  )
  if (String(from.area) !== String(to.area))
    out.push(`mines ${from.area.join('x')} -> ${to.area.join('x')}`)
  step('free slots', from.slots, to.slots)
  return out.join(', ') || 'none of the numbers'
}

/** What a swap costs in XP. */
export function xpChange(from: Stats, to: Stats): string {
  if (from.xp === undefined || to.xp === undefined) return ''
  const next =
    to.slotXp === undefined
      ? ''
      : `, next slot ${whole(from.slotXp ?? 0)} -> ${whole(to.slotXp)} XP away`
  return `tool XP ${whole(from.xp)} -> ${whole(to.xp)}${next}`
}

export const wayText = (way: undefined | Way) => {
  if (!way) return 'nothing makes it'
  const lacks = way.lacks.length ? ` (missing: ${way.lacks.join(', ')})` : ''
  return `${way.text}${lacks}${way.also.length ? `, and a ${way.also.join(' and a ')}, which they don't have` : ''}`
}

export function buildText(build: Build, kind: Kind): string[] {
  return [
    materialsOf(build.stats, kind),
    `   ${statsText(build.stats, kind)}`,
    `   ${xpText(build.stats)}`,
    ...build.parts.map((part, i) => `   ${part.name}: ${wayText(build.ways[i])}`),
  ]
}

export const swapText = (swap: Swap, now: Stats, kind: Kind): string[] => [
  `${swap.part.name} as the ${swap.role}: ${changes(now, swap.stats, kind)}`,
  `   ${[xpChange(now, swap.stats), wayText(swap.way)].filter(Boolean).join('. ')}`,
]

const itemsText = (items: Used[]) =>
  items.map(({ count: used, name }) => `${used} ${name}`).join(' + ')

/** What a modifier adds, by its new tooltip lines and the numbers that change. */
export function optionText(option: Option, now: Stats, kind: Kind, shop: Shop): string {
  const added = option.stats.effects.filter((effect) => !now.effects.includes(effect))
  const numbers = changesNumbers(option, now)
    ? changes({ ...now, slots: 0 }, { ...option.stats, slots: 0 }, kind)
    : ''
  const slot =
    option.slots > 0
      ? ''
      : option.slots < 0
        ? `gives ${-option.slots} slot${option.slots === -1 ? '' : 's'}`
        : 'takes no slot'
  const what = [added.join(', '), numbers === 'none of the numbers' ? '' : numbers, slot]
    .filter(Boolean)
    .join('; ')
  return `${itemsText(option.items)}: ${what || option.key}${canPay(option, shop) ? '' : ' (not owned)'} [${option.id}]`
}

/** Of modifiers that end up the same, the one the player has, or else the first. */
export function distinct(options: Option[], now: Stats, shop: Shop): Option[] {
  const by = new Map<string, Option>()
  for (const option of options) {
    // Some do something only the tooltip of the item says, or nothing at all.
    if (
      !option.slots &&
      !changesNumbers(option, now) &&
      String(option.stats.effects) === String(now.effects)
    )
      continue
    const same = `${option.stats.effects.map((effect) => effect.replace(/\d+\/\d+/, '')).join()}|${option.slots}|${option.slots < 0 ? option.id : option.stats.boosted}`
    const other = by.get(same)
    if (!other || (!canPay(other, shop) && canPay(option, shop))) by.set(same, option)
  }
  return [...by.values()]
}

export const heading = (stats: Stats, kind: Kind) => `${stats.name} (${materialsOf(stats, kind)})`
export const wornText = (stats: Stats) =>
  (stats.broken ? "It's broken. " : '') +
  (stats.damage
    ? `${whole(stats.durability - stats.damage)} of ${whole(stats.durability)} durability left. `
    : '')
