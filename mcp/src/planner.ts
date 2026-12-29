// Works out what a build needs. No game access of its own, so it can be tested with made-up recipes.
import type { Input, Output, Recipe } from './api.js'
import {
  burning,
  type Choice,
  HOUR,
  isWrongRecipe,
  ownSpeed,
  POWER,
  problem,
  type Setup,
  type Speed,
  speedOf,
  type Tried,
} from './machines.js'
import { type Pool, sharing } from './sharing.js'

/** What the planner asks about items. */
export type Book = {
  /** Every recipe that makes an item. */
  make(item: string): Promise<Recipe[]>
  /** Every recipe that takes one. Only for what's left over. */
  use?(item: string): Promise<Recipe[]>
  name(item: string): string
  /** Ore dictionary names. */
  ores(item: string): readonly string[]
}

export type Target = { item: string; count: number }
export type Request = {
  targets: Target[]
  /** By item: a recipe's ID, a recipe map such as `crafting`, or `raw` to stop there. */
  choose?: Record<string, string>
  /** Items to make even though planning stops at them by default, such as an ingot. */
  expand?: string[]
  /** What's owned. */
  stock?: ReadonlyMap<string, number>
}

export type Step = {
  item: string
  recipe: Recipe
  times: number
  /** How many of `item` that makes. */
  makes: number
  /** What each input was filled with, for the whole step. */
  uses: { item: string; count: number }[]
  others: number
}
export type Need = { item: string; need: number; have: number }
export type Raw = Need & { why: string; suggestion?: Recipe }
export type Plan = {
  /** In the order to make them. */
  steps: Step[]
  raw: Raw[]
  /** Everything needed at any level, made or not. */
  all: Need[]
  /** Needed, and not used up. */
  tools: Need[]
  /** Empty buckets and the like. */
  back: Target[]
  /** Parts that come back, so that fewer than `uses` of them do. */
  reused: { item: string; uses: number; need: number }[]
  /** Made and not needed: rounding and byproducts. */
  extra: Target[]
}

/** Recipe maps that take things apart, or that only fill containers. Not how anyone makes an item on purpose. */
const ODD_MAPS =
  /arcfurnace|fluidextractor|disassembler|unpackager|packager|replicator|scrapbox|eyeofharmony|massfab|canner|recycl|implosion/i
const STORAGE = /^(block|nugget|dustSmall|dustTiny|crate)/
/** Where planning stops: materials you mine, smelt or grind in bulk rather than craft for one build. */
/** Metal, not the fired clay that also goes by `ingot`. */
const INGOT = /^ingot(?!.*([Bb]rick|[Cc]lay))/
const MATERIAL =
  /^(ingot(?!.*([Bb]rick|[Cc]lay))|gem|dust|ore|rawOre|crushed|log|sand|cobblestone|stone|nugget|crop|itemClay|itemFlint)([A-Z0-9]|$)/
/** Filled in the world, not crafted. */
const FILLED = /^(bucketWater|bucketLava|bucketMilk|listAllwater)$/
const ORE_LIKE = /^(ore|rawOre|dust|crushed|cluster|itemClay)/

const usable = (recipe: Recipe) => !recipe.flags?.length
const expected = (part: Input | Output) => (part.count * (part.chance ?? 10000)) / 10000
/** GregTech's voltage tier: 0 is ULV, 1 is LV. */
export const tierOf = (eut: number) =>
  Math.max(0, Math.ceil(Math.log(Math.abs(eut) / 8) / Math.log(4)))

export const shortMap = (map: string) =>
  map.replace(/^gregtech:(gt\.recipe\.|gtpp\.recipe\.|bw\.recipe\.)?/, '')

const ODD = 300

/** How odd a way to make `item` this is. The lowest wins, and from ODD up it's no recipe to pick unasked. */
export function rank(
  recipe: Recipe,
  item: string,
  book: Book,
  stock: ReadonlyMap<string, number>,
): number {
  let score = 0
  if (recipe.map === 'smelting') {
    score += 1
    // Smelting a spring into an ingot is recycling. Smelting its dust or ore isn't.
    if (book.ores(item).some((ore) => INGOT.test(ore))) {
      const from = recipe.inputs[0]?.options.flatMap((option) => book.ores(option)) ?? []
      if (!from.some((ore) => ORE_LIKE.test(ore))) score += ODD
    }
  } else if (recipe.map !== 'crafting') {
    score += 10 + 6 * tierOf(recipe.eut ?? 0)
  }
  if (ODD_MAPS.test(recipe.map)) score += ODD
  if (
    /macerator|hammer$/.test(recipe.map) &&
    !recipe.inputs.some((input) =>
      input.options.some((option) => book.ores(option).some((ore) => ORE_LIKE.test(ore))),
    )
  )
    score += ODD
  const used = recipe.inputs.filter((input) => !input.kept)
  if (
    used.length === 1 &&
    used[0]!.options.some((option) => book.ores(option).some((ore) => STORAGE.test(ore)))
  )
    score += ODD
  if (used.length === 0) score += ODD
  if (used.some((input) => input.leaves)) score += 5
  if (recipe.outputs[0]?.item !== item) score += 30
  if ((recipe.outputs.find((output) => output.item === item)?.chance ?? 10000) < 10000) score += 30
  // Parts to mine or already owned beat parts that need crafting themselves.
  score +=
    2 *
    used.filter(
      (input) =>
        !input.options.some(
          (option) =>
            stock.get(option) ||
            option.startsWith('fluid:') ||
            book.ores(option).some((ore) => MATERIAL.test(ore)),
        ),
    ).length
  const owned = used.filter((input) =>
    input.options.some((option) => (stock.get(option) ?? 0) > 0),
  ).length
  return score + used.length * 0.1 - (used.length ? (3 * owned) / used.length : 0)
}

export const matchesChoice = (recipe: Recipe, choice: string) =>
  recipe.id === choice || recipe.map === choice || shortMap(recipe.map) === choice

/** The recipes for `item`, the best first, without the ones that can't be used. */
export async function ranked(
  item: string,
  book: Book,
  stock: ReadonlyMap<string, number>,
): Promise<{ recipe: Recipe; score: number }[]> {
  const all = (await book.make(item)).filter(
    (recipe) =>
      usable(recipe) && !recipe.inputs.some((input) => !input.kept && input.options.includes(item)),
  )
  return all
    .map((recipe) => ({ recipe, score: rank(recipe, item, book, stock) }))
    .sort((a, b) => a.score - b.score)
}

export const MOST_ITEMS = 500
/** How many of something that comes back to plan for: a stack of buckets. */
const BATCH = 16

export async function planBuild(request: Request, book: Book): Promise<Plan> {
  const { targets, choose = {}, expand = [], stock: owned = new Map() } = request
  const wanted = new Set(targets.map((target) => target.item))

  // First pick a recipe for every item, so that each is worked out after everything that uses it.
  type Node = { recipe?: Recipe; picks: string[]; others: number; why: string; suggestion?: Recipe }
  const nodes = new Map<string, Node>()
  const order: string[] = []
  const path = new Set<string>()

  /** Which of an input's options to go for: a chosen one, then the one there's most of. */
  const pick = (input: Input): string => {
    const chosen = input.options.find((option) => choose[option] || expand.includes(option))
    if (chosen) return chosen
    let best = input.options[0]!
    if (input.kept)
      best = input.options.find((option) => !book.name(option).startsWith('Single Use')) ?? best
    for (const option of input.options)
      if ((owned.get(option) ?? 0) > (owned.get(best) ?? 0)) best = option
    return best
  }

  const isGettable = async (recipe: Recipe): Promise<boolean> => {
    for (const input of recipe.inputs) {
      if (input.kept) continue
      const item = pick(input)
      if (
        item.startsWith('fluid:') ||
        owned.get(item) ||
        choose[item] ||
        book.ores(item).some((ore) => MATERIAL.test(ore))
      )
        continue
      if (!(await book.make(item)).some(usable)) return false
    }
    return true
  }

  const visit = async (item: string): Promise<void> => {
    if (nodes.has(item)) return
    const node: Node = { picks: [], others: 0, why: '' }
    const choice = choose[item]
    if (nodes.size >= MOST_ITEMS) node.why = `the plan stops at ${MOST_ITEMS} items`
    else if (choice === 'raw') node.why = 'you said so'
    else {
      path.add(item)
      const options = await ranked(item, book, owned)
      const picked =
        choice === undefined
          ? options
          : options.filter(({ recipe }) => matchesChoice(recipe, choice))
      if (choice !== undefined && !picked.length)
        throw new Error(`${book.name(item)} (${item}) has no usable recipe ${choice}`)
      const asked = choice !== undefined || wanted.has(item) || expand.includes(item)
      const best = picked[0]
      if (!best) node.why = 'nothing readable makes it'
      else if (!asked && item.startsWith('fluid:')) node.why = 'a fluid'
      else if (!asked && book.ores(item).some((ore) => MATERIAL.test(ore)))
        node.why = 'a basic material'
      else if (!asked && book.ores(item).some((ore) => FILLED.test(ore)))
        node.why = 'filled in the world, so you need the container'
      else if (!asked && best.score >= ODD)
        node.why = 'only made by recycling, filling or unpacking'
      else {
        // One that needs something this is for would go round in circles.
        const straights = picked.filter(
          ({ recipe }) => !recipe.inputs.some((input) => !input.kept && path.has(pick(input))),
        )
        // Nor is one much use when nothing makes what it needs. That's fine for a pearl or a hide, if there's no other way.
        let straight = straights[0]
        for (const each of straights.slice(0, 10)) {
          if (each.score >= ODD && straight!.score < ODD) break
          if (await isGettable(each.recipe)) {
            straight = each
            break
          }
        }
        if (straight && (asked || straight.score < ODD)) {
          node.recipe = straight.recipe
          node.others = options.length - 1
          node.picks = straight.recipe.inputs.map(pick)
          for (const [i, input] of straight.recipe.inputs.entries())
            if (!input.kept) await visit(node.picks[i]!)
        } else node.why = "its recipes need something it's used for"
      }
      if (!node.recipe && best) {
        node.suggestion = best.recipe
        node.others = options.length - 1
      }
      path.delete(item)
    }
    nodes.set(item, node)
    order.push(item)
  }
  for (const { item } of targets) await visit(item)

  // Then go from the targets down. Everything that uses an item comes before it.
  const left = new Map(owned)
  const needs = new Map<string, Need>()
  const tools = new Map<string, Need>()
  const todo = new Map<string, number>()
  const back = new Map<string, number>()
  const spare = new Map<string, number>()
  const bump = (map: Map<string, number>, item: string, count: number) =>
    map.set(item, (map.get(item) ?? 0) + count)
  for (const { item, count } of targets) bump(todo, item, count)

  const take = (options: string[], first: string, count: number): number => {
    let taken = 0
    for (const option of [first, ...options]) {
      const some = Math.min(count - taken, left.get(option) ?? 0)
      if (some > 0) {
        left.set(option, left.get(option)! - some)
        taken += some
      }
    }
    return taken
  }

  const steps: Step[] = []
  const raw: Raw[] = []
  const reused: Plan['reused'] = []
  for (const item of order.toReversed()) {
    const node = nodes.get(item)!
    let missing = todo.get(item) ?? 0
    // What the later steps hand back does for the next craft.
    const returned = back.get(item) ?? 0
    if (returned > 0 && missing > BATCH && !wanted.has(item)) {
      const enough = Math.max(BATCH, missing - returned)
      reused.push({ item, uses: missing, need: enough })
      const need = needs.get(item)
      if (need) needs.set(item, { ...need, need: need.need - (missing - enough) })
      missing = enough
    }
    // A byproduct of an earlier step counts too.
    const byproduct = Math.min(missing, spare.get(item) ?? 0)
    if (byproduct > 0) {
      missing -= byproduct
      bump(spare, item, -byproduct)
    }
    if (!node.recipe) {
      const need = needs.get(item)
      if (need || missing > 0)
        raw.push({
          ...(need ?? { item, need: missing, have: 0 }),
          why: node.why,
          suggestion: node.suggestion,
        })
      continue
    }
    if (missing <= 0) continue
    const { recipe } = node
    const each = recipe.outputs
      .filter((output) => output.item === item)
      .reduce((sum, output) => sum + expected(output), 0)
    const times = Math.ceil(missing / each - 1e-9)
    const uses: Step['uses'] = []
    for (const [i, input] of recipe.inputs.entries()) {
      const first = node.picks[i]
      if (first === undefined) continue
      if (input.kept) {
        const have = input.options.reduce((sum, option) => sum + (owned.get(option) ?? 0), 0)
        const before = tools.get(first)?.need ?? 0
        tools.set(first, { item: first, need: Math.max(before, input.count), have })
        continue
      }
      const count = Math.ceil(expected(input) * times - 1e-9)
      uses.push({ item: first, count })
      const have = take(input.options, first, count)
      const need = needs.get(first) ?? { item: first, need: 0, have: 0 }
      needs.set(first, { item: first, need: need.need + count, have: need.have + have })
      bump(todo, first, count - have)
      if (input.leaves) bump(back, input.leaves, count)
    }
    for (const output of recipe.outputs)
      if (output.item !== item) bump(spare, output.item, Math.floor(expected(output) * times))
    bump(spare, item, Math.floor(each * times - missing + 1e-9))
    steps.push({
      item,
      recipe,
      times,
      makes: Math.floor(each * times + 1e-9),
      uses,
      others: node.others,
    })
  }
  const listed = (map: Map<string, number>) =>
    [...map].filter(([, count]) => count > 0).map(([item, count]) => ({ item, count }))
  return {
    steps: steps.reverse(),
    raw,
    all: [...needs.values()],
    tools: [...tools.values()],
    back: listed(back),
    reused,
    extra: listed(spare),
  }
}

export type RateRequest = {
  item: string
  /** Machines running, or how many of `item` an hour. */
  machines?: number
  perHour?: number
  choose?: Record<string, string>
  /** Inputs to work out machines for too. */
  make?: string[]
  /** By item: the machines that make it. More than one kind adds up. */
  setups?: Record<string, Choice[]>
  /** What to do with something that's left over: the recipe's ID, or setups that burn it. */
  recycle?: { item: string; recipe?: string; setups?: Choice[] }[]
  /** Which steps go in one machine, by what they make or recycle. With `true`, all that aren't busy. */
  share?: string[][] | true
}
type Flow = { item: string; perHour: number }
/** What goes where. Without `from` it's brought in, and without `to` it's the end product or left over. */
export type Way = Flow & { from?: string; to?: string }
/** Machines of one kind, all on the same recipe. */
export type Group = {
  recipe: Recipe
  /** The game's answer, for a setup that was given. Without one, the recipe's own speed counts. */
  tried?: Tried
  setup?: Choice
  speed: Speed
  /** How many each machine makes in an hour. */
  each: number
  /** Before rounding up. */
  machines: number
  /** How many stand there: the setup's count, or enough of them. */
  built: number
}
export type Rate = {
  id: string
  /** What it makes. A step that recycles is there for what it takes, so then it's that. */
  item: string
  recycles?: true
  /** What's asked of it, and what comes out. That's less when the given machines can't keep up. */
  wanted: number
  perHour: number
  /** What else in the chain comes out of the same machines, such as heavy fuel with the light. */
  also: { item: string; wanted: number; perHour: number }[]
  groups: Group[]
  uses: Flow[]
  /** What nothing else in the line takes. */
  byproducts: Flow[]
}
export type Line = {
  /** The end product first, and everything after what it's for. */
  rates: Rate[]
  ways: Way[]
  /** Machines that do more than one of the steps, or could. */
  pools: Pool[]
  /** With everything running at once, and on average. In EU/t, and liters of steam a tick. */
  power: { peak: number; average: number; peakSteam: number; averageSteam: number }
  /** What the end product really gets to when some step is short, and which one that is. */
  limit?: { item: string; perHour: number }
}

/** How many machines keep up. `run` has the game try a setup, and `quad` is a hatch for four fluids. */
export async function planRate(
  request: RateRequest,
  book: Book,
  run?: (setup: Setup, recipe?: string) => Promise<Tried>,
  quad?: string,
): Promise<Line> {
  const { choose = {}, make = [], setups = {} } = request
  const optionOf = (input: Input) =>
    input.options.find((option) => make.includes(option) || choose[option]) ?? input.options[0]!

  // First what makes each item, and what that needs.
  type Node = {
    items: string[]
    groups: Omit<Group, 'built' | 'each' | 'machines'>[]
    uses: string[]
  }
  const nodes = new Map<string, Node>()
  const order: Node[] = []
  const path: string[] = []

  const recipesFor = async (item: string, choice: string | undefined): Promise<Recipe[]> => {
    const machined = (await ranked(item, book, new Map()))
      .map(({ recipe }) => recipe)
      .filter((recipe) => recipe.ticks)
    const fitting =
      choice === undefined ? machined : machined.filter((recipe) => matchesChoice(recipe, choice))
    if (!fitting.length)
      throw new Error(
        `${book.name(item)} (${item}) has no ${choice && machined.length ? `recipe ${choice}, but it's made in ${[...new Set(machined.map((recipe) => shortMap(recipe.map)))].join(', ')}` : 'machine recipe'}`,
      )
    // Asking to make coke means the recipe that burns coke.
    const feeds = (recipe: Recipe) =>
      recipe.inputs.some((input) => input.options.some((option) => make.includes(option)))
    return fitting.toSorted((a, b) => Number(feeds(b)) - Number(feeds(a)))
  }

  const burned = async (item: string, setup: Choice): Promise<Node['groups'][number]> => {
    if (!run) throw new Error("There's no game to try that machine in")
    const { count: _, recipe: __, ...machine } = setup
    const tried = await run(machine)
    const wrong = problem(tried)
    if (wrong) throw new Error(wrong)
    const speed = speedOf(tried)
    if (!speed.makes[item])
      throw new Error(
        `${tried.name} doesn't give ${book.name(item)} (${item}) from ${book.name(setup.burns!.item)}, but ${
          Object.keys(speed.makes)
            .map((made) => `${book.name(made)} (${made})`)
            .join(', ') || 'nothing'
        }`,
      )
    return { recipe: burning(tried, setup.burns!.item), speed, tried, setup }
  }

  const grouped = async (item: string, setup?: Choice): Promise<Node['groups'][number]> => {
    if (setup?.burns) return burned(item, setup)
    if (item === POWER)
      throw new Error('Power needs setups that say what makes it: each a machine and what it burns')
    const options = await recipesFor(item, setup?.recipe ?? choose[item])
    let recipe = options[0]!
    let tried: Tried | undefined
    if (setup) {
      if (!run) throw new Error("There's no game to try that machine in")
      const { count: _, recipe: __, ...machine } = setup
      // The best recipe may be another machine's, so this looks at one of each map.
      const maps = [...Map.groupBy(options, (option) => option.map).values()].map(
        ([first]) => first!,
      )
      for (const option of maps.slice(0, 20)) {
        recipe = option
        tried = await run(machine, option.id)
        if (!isWrongRecipe(tried)) break
      }
      const wrong = problem(tried!)
      if (wrong)
        throw new Error(
          `${isWrongRecipe(tried!) ? `${tried!.name} runs none of the recipes for ${book.name(item)}` : wrong}. That's for ${book.name(item)}, recipe ${recipe.id}`,
        )
    }
    const speed = tried ? speedOf(tried) : ownSpeed(recipe)
    if (!speed.makes[item])
      throw new Error(
        `${tried?.name ?? 'That machine'} doesn't give ${book.name(item)} (${item}) from recipe ${recipe.id}, but ${
          Object.keys(speed.makes)
            .map((made) => `${book.name(made)} (${made})`)
            .join(', ') || 'nothing'
        }`,
      )
    return { recipe, speed, ...(tried && { tried }), ...(setup && { setup }) }
  }

  const circle = (item: string) =>
    new Error(
      `This chain goes in circles: ${[...path.slice(path.indexOf(item)), item].map((each) => book.name(each)).join(' is made from ')}. Take one of them out of make. What a step leaves over is used without being in there, and recycle is for turning it into something else first`,
    )
  const kindsOf = (groups: Node['groups']) => JSON.stringify(groups.map(({ recipe }) => recipe.id))
  const setupsOf = (groups: Node['groups']) =>
    JSON.stringify(groups.map(({ setup }) => setup ?? null))
  /** The step that makes this along the way, on the same recipe and the same machines. */
  const alongside = (groups: Node['groups']): Node | undefined =>
    [...new Set(nodes.values())].find(
      (node) =>
        kindsOf(node.groups) === kindsOf(groups) &&
        (setupsOf(node.groups) === setupsOf(groups) ||
          [node.groups, groups].some((some) => some.every(({ setup }) => !setup))),
    )

  const visit = async (item: string): Promise<void> => {
    if (path.includes(item)) throw circle(item)
    if (nodes.has(item)) return
    path.push(item)
    const groups: Node['groups'] = []
    const given = setups[item]
    if (given?.length) for (const setup of given) groups.push(await grouped(item, setup))
    else groups.push(await grouped(item))
    const shared = alongside(groups)
    if (shared) {
      shared.items.push(item)
      if (given?.length) shared.groups = groups
      nodes.set(item, shared)
      path.pop()
      return
    }
    const uses = [
      ...new Set(
        groups.flatMap(({ recipe }) =>
          recipe.inputs.filter((input) => !input.kept && input.options.length).map(optionOf),
        ),
      ),
    ]
    nodes.set(item, { items: [item], groups, uses })
    for (const use of uses) if (make.includes(use)) await visit(use)
    path.pop()
    order.unshift(nodes.get(item)!)
  }
  await visit(request.item)

  // And what's left over, turned into something of use.
  type Step = Omit<Node, 'uses'> & { id: string; takes?: string }
  const recyclers: Step[] = []
  const recycled = async (
    item: string,
    id: string | undefined,
    setup?: Choice,
  ): Promise<Node['groups'][number]> => {
    const wrongly = (tried: Tried) => {
      const wrong = problem(tried)
      if (wrong) throw new Error(`${wrong}. That's for recycling ${book.name(item)}`)
    }
    let group: Node['groups'][number]
    const { count: _, recipe: own, ...machine } = setup ?? {}
    if (setup && !run) throw new Error("There's no game to try that machine in")
    if (setup?.burns) {
      const tried = await run!(machine)
      wrongly(tried)
      group = { recipe: burning(tried, setup.burns.item), speed: speedOf(tried), tried, setup }
    } else {
      const choice = own ?? id
      if (!choice)
        throw new Error(
          `Say how to recycle ${book.name(item)}: the ID of a recipe that takes it, or setups that burn it`,
        )
      const recipe = (await book.use?.(item))?.find((each) => each.id === choice)
      if (!recipe?.ticks)
        throw new Error(`No machine recipe ${choice} takes ${book.name(item)} (${item})`)
      if (setup) {
        const tried = await run!(machine, recipe.id)
        wrongly(tried)
        group = { recipe, speed: speedOf(tried), tried, setup }
      } else group = { recipe, speed: ownSpeed(recipe) }
    }
    if (!group.speed.uses[item]) {
      const input = group.recipe.inputs.find((each) => !each.kept && each.options.includes(item))
      const same = input?.options.find((option) => group.speed.uses[option])
      if (!same)
        throw new Error(
          `${group.tried?.name ?? 'That recipe'} doesn't use up any ${book.name(item)} (${item})`,
        )
    }
    return group
  }
  for (const { item, recipe, setups: given } of request.recycle ?? []) {
    if (recyclers.some(({ takes }) => takes === item))
      throw new Error(`${book.name(item)} is in recycle twice`)
    const groups: Node['groups'] = []
    if (given?.length) for (const setup of given) groups.push(await recycled(item, recipe, setup))
    else groups.push(await recycled(item, recipe))
    recyclers.push({ id: `recycle ${item}`, items: [item], takes: item, groups })
    for (const { recipe } of groups)
      for (const input of recipe.inputs)
        if (!input.kept && input.options.length && make.includes(optionOf(input)))
          await visit(optionOf(input))
  }

  const missed = [...new Set([...make, ...Object.keys(setups)])].filter((item) => !nodes.has(item))
  if (missed.length) {
    const list = (keys: string[]) =>
      [...new Set(keys)].map((item) => `${book.name(item)} (${item})`).join(', ')
    throw new Error(
      `Nothing in the chain uses ${list(missed)}. ${[...nodes].map(([item, { groups }]) => `${book.name(item)} is made by recipe ${groups.map(({ recipe }) => recipe.id).join(' and ')}`).join(', ')}, which uses ${list([...nodes.values()].flatMap(({ uses }) => uses))}. Choose another recipe by its ID, or fix make${missed.some((item) => setups[item] && !make.includes(item)) ? '. An input with setups goes in make too' : ''}`,
    )
  }

  // The end product stays in front. Where the others are in the list doesn't matter for the sums.
  const end = nodes.get(request.item)!
  const steps: Step[] = [end, ...order.filter((node) => node !== end)].map(({ items, groups }) => ({
    id: items[0]!,
    items,
    groups,
  }))
  steps.push(...recyclers)
  for (const { items, groups } of steps)
    if (groups.filter(({ setup }) => setup?.count === undefined).length > 1)
      throw new Error(
        `Give a count for all but one of the setups for ${book.name(items[0]!)}. To compare them, use try_machine`,
      )

  // What one machine of each kind takes and gives in an hour.
  const produced = new Set(
    steps.flatMap(({ groups }) => groups.flatMap(({ speed }) => Object.keys(speed.makes))),
  )
  type Hourly = Record<'makes' | 'uses', Map<string, number>>
  const hourly = steps.map(({ groups, takes }) =>
    groups.map(({ recipe, speed }): Hourly => {
      // A recipe's input can be any of a few items, and the game used one of them.
      const named = new Map<string, string>()
      for (const input of recipe.inputs) {
        if (input.kept || !input.options.length) continue
        const chosen =
          input.options.find(
            (option) => option === takes || make.includes(option) || choose[option],
          ) ??
          input.options.find((option) => produced.has(option)) ??
          input.options[0]!
        for (const option of input.options)
          if (option in speed.uses && !named.has(option)) named.set(option, chosen)
      }
      const uses = new Map<string, number>()
      for (const [item, count] of Object.entries(speed.uses))
        bump(uses, named.get(item) ?? item, (count * HOUR) / speed.ticks)
      return {
        uses,
        makes: new Map(
          Object.entries(speed.makes).map(([item, count]) => [item, (count * HOUR) / speed.ticks]),
        ),
      }
    }),
  )

  // Everything hangs together, since a step can live off what a later one leaves over. So each is set to what the
  // others need of it, again and again, until nothing changes.
  const busy = steps.map(({ groups }) => groups.map(() => 0))
  const total = (at: number, kind: keyof Hourly, item: string) =>
    hourly[at]!.reduce((sum, each, i) => sum + (each[kind].get(item) ?? 0) * busy[at]![i]!, 0)
  const all = (
    kind: keyof Hourly,
    item: string,
    counts: (step: Step, at: number) => boolean = () => true,
  ) => steps.reduce((sum, step, at) => (counts(step, at) ? sum + total(at, kind, item) : sum), 0)
  const direct = (item: string) => all('uses', item, ({ takes }) => takes !== item)
  const wanted = steps.map(() => new Map<string, number>())
  const settle = (at: number): number[] => {
    const { items, groups, takes } = steps[at]!
    const kind = takes ? 'uses' : 'makes'
    const last = groups.findIndex(({ setup }) => setup?.count === undefined)
    const each = (group: number, item: string) => hourly[at]![group]![kind].get(item) ?? 0
    const capacity = (item: string) =>
      groups.reduce((sum, { setup }, i) => sum + (setup?.count ?? 0) * each(i, item), 0)
    for (const item of items) {
      const elsewhere = all('makes', item, (_, other) => other !== at)
      let need = takes ? elsewhere - direct(item) : direct(item) - elsewhere
      if (Math.abs(need) <= elsewhere * 1e-9) need = 0
      if (item === request.item && !takes)
        need =
          request.perHour !== undefined
            ? need + request.perHour
            : capacity(item) +
              (last < 0 ? 0 : (request.machines ?? (capacity(item) ? 0 : 1)) * each(last, item))
      wanted[at]!.set(item, Math.max(0, need))
    }
    // The ones that are there share the work, and the open kind does the rest. Whatever takes the most of them decides.
    const want = (item: string) => wanted[at]!.get(item)!
    const share = Math.max(
      ...items.map((item) => (capacity(item) ? Math.min(1, want(item) / capacity(item)) : 0)),
    )
    const more =
      last < 0
        ? 0
        : Math.max(0, ...items.map((item) => (want(item) - capacity(item)) / each(last, item)))
    return groups.map(({ setup }, i) => (i === last ? more : setup!.count! * share))
  }
  let isSettled = false
  for (let round = 0; round < 3000 && !isSettled; round++) {
    isSettled = true
    for (const at of steps.keys())
      busy[at] = settle(at).map((next, i) => {
        const before = busy[at]![i]!
        // Two that feed each other can swing back and forth. Halfway there settles that.
        const now = round < 50 ? next : (before + next) / 2
        if (!(Math.abs(now - before) <= 1e-12 * Math.max(now, 1e-3))) isSettled = false
        return now
      })
  }
  if (!isSettled)
    throw new Error(
      "What goes around in this line grows with every turn, so there's no steady rate for it. Take something out of recycle or make",
    )

  const ways: Way[] = []
  const everything = new Set(
    hourly.flatMap((groups) =>
      groups.flatMap(({ uses, makes }) => [...makes.keys(), ...uses.keys()]),
    ),
  )
  const isFixed = request.perHour === undefined
  for (const item of everything) {
    type End = { at: number; left: number }
    const ends = (kind: keyof Hourly, counts: (step: Step) => boolean): End[] =>
      steps.flatMap((step, at) =>
        counts(step) && total(at, kind, item) > 0 ? [{ at, left: total(at, kind, item) }] : [],
      )
    const isMaker = ({ takes, items }: Step) => !takes && items.includes(item)
    const [spare, own] = [ends('makes', (step) => !isMaker(step)), ends('makes', isMaker)]
    const [users, takers] = [
      ends('uses', ({ takes }) => takes !== item),
      ends('uses', ({ takes }) => takes === item),
    ]
    const most = Math.max(...[...spare, ...own, ...users, ...takers].map(({ left }) => left), 0)
    const some = (count: number) => count > most * 1e-9
    const move = (from: End | undefined, to: End | undefined, perHour: number) => {
      if (!some(perHour)) return
      if (from) from.left -= perHour
      if (to) to.left -= perHour
      ways.push({
        item,
        perHour,
        ...(from && { from: steps[from.at]!.id }),
        ...(to && to.at >= 0 && { to: steps[to.at]!.id }),
      })
    }
    // Its own step first, then in turn, so that there are few pipes.
    const pour = (sources: End[], targets: End[]) => {
      for (const from of sources)
        for (const to of targets)
          if (from.at === to.at) move(from, to, Math.min(from.left, to.left))
      for (const from of sources)
        for (const to of targets) move(from, to, Math.min(from.left, to.left))
    }
    const asked: End[] = item === request.item ? [{ at: -1, left: wantedOf(item) }] : []
    pour(spare, isFixed ? users : [...asked, ...users])
    // One that's short gives each of them less.
    const targets = [...asked, ...users]
    const need = targets.reduce((sum, { left }) => sum + Math.max(0, left), 0)
    const part = Math.min(1, own.reduce((sum, { left }) => sum + left, 0) / (need || 1))
    for (const from of own) for (const to of targets) move(from, to, to.left * part)
    pour([...own, ...spare], takers)
    for (const from of [...own, ...spare]) move(from, undefined, from.left)
    if (!own.length) for (const to of users) move(undefined, to, to.left)
  }
  function wantedOf(item: string) {
    return request.perHour ?? wanted[0]!.get(item)!
  }

  const rates = steps.map(({ id, items, groups, takes }, at): Rate => {
    const reaches = items.map((item) => {
      const [want, got] = [wanted[at]!.get(item)!, total(at, takes ? 'uses' : 'makes', item)]
      return {
        item,
        wanted: want,
        perHour: Math.abs(got - want) <= got * 1e-9 ? want : Math.min(want, got),
      }
    })
    const flows = (kind: keyof Hourly) =>
      [...new Set(hourly[at]!.flatMap((each) => [...each[kind].keys()]))].map((item) => ({
        item,
        perHour: total(at, kind, item),
      }))
    const isEnd = (way: Way) => at === 0 && way.item === request.item
    const over = (item: string) => {
      const out = ways
        .filter((way) => way.from === id && !way.to && way.item === item)
        .reduce((sum, { perHour }) => sum + perHour, 0)
      return isEnd({ item, perHour: 0 }) ? out - reaches[0]!.perHour : out
    }
    return {
      id,
      ...reaches[0]!,
      ...(takes && { recycles: true as const }),
      also: reaches.slice(1),
      groups: groups.map((group, i) => ({
        ...group,
        each: hourly[at]![i]![takes ? 'uses' : 'makes'].get(items[0]!)!,
        machines: busy[at]![i]!,
        built: group.setup?.count ?? Math.ceil(busy[at]![i]! - 1e-9),
      })),
      uses: flows('uses').filter(({ perHour }) => perHour),
      byproducts: flows('makes')
        .map(({ item, perHour }) => ({
          item,
          perHour: over(item) > perHour * 1e-9 ? over(item) : 0,
        }))
        .filter(({ perHour }) => perHour),
    }
  })
  const missing = recyclers.filter(
    ({ takes }) =>
      !steps.some((step, at) => step.takes !== takes && total(at, 'makes', takes!) > 0),
  )
  if (missing.length)
    throw new Error(
      `Nothing in the line leaves ${missing.map(({ takes }) => `${book.name(takes!)} (${takes})`).join(', ')} over. What it does leave: ${[...new Set(rates.flatMap(({ byproducts }) => byproducts.map(({ item }) => `${book.name(item)} (${item})`)))].join(', ') || 'nothing'}`,
    )

  const pools = await sharing(rates, request.share, {
    name: (item) => book.name(item),
    run,
    quad,
    mixes: (recipes) => mixes(recipes, book),
  })
  const power = { peak: 0, average: 0, peakSteam: 0, averageSteam: 0 }
  for (const { speed, machines, built } of rates.flatMap(({ groups }) => groups)) {
    power.peak += speed.eut * built
    power.average += speed.eut * machines
    power.peakSteam += speed.steam * built
    power.averageSteam += speed.steam * machines
  }
  // One machine only does one thing at a time.
  for (const { steps: members, built, isUsed } of pools) {
    if (!isUsed) continue
    for (const key of ['eut', 'steam'] as const) {
      const of = key === 'eut' ? 'peak' : 'peakSteam'
      power[of] +=
        built * Math.max(...members.map(({ group }) => group.speed[key])) -
        members.reduce((sum, { group }) => sum + group.speed[key] * group.built, 0)
    }
  }

  // One step that's short holds up what it feeds, and so does a machine with more to do than it has time for.
  const slow = new Map<string, number>()
  for (const { steps: members, busy, isUsed } of pools)
    if (isUsed && busy > 1 + 1e-9)
      for (const { rate } of members) slow.set(rate.id, Math.min(slow.get(rate.id) ?? 1, 1 / busy))
  const part = (rate: Rate, { wanted, perHour }: { wanted: number; perHour: number }) =>
    rate.recycles ? 1 : (wanted ? perHour / wanted : 1) * (slow.get(rate.id) ?? 1)
  const reached = new Map<string, number>()
  const makers = rates.filter(({ recycles }) => !recycles)
  for (const rate of makers.toReversed()) {
    // What it gets from leftovers doesn't wait for the step that's short.
    const fed = Math.min(
      1,
      ...rate.uses.map(({ item, perHour }) => {
        const over = ways
          .filter(
            (way) =>
              way.item === item &&
              way.to === rate.id &&
              way.from !== undefined &&
              !makers.some(
                (maker) =>
                  maker.id === way.from &&
                  [maker, ...maker.also].some((made) => made.item === item),
              ),
          )
          .reduce((sum, way) => sum + way.perHour, 0)
        return 1 - (1 - Math.min(1, over / perHour)) * (1 - (reached.get(item) ?? 1))
      }),
    )
    for (const made of [rate, ...rate.also]) reached.set(made.item, part(rate, made) * fed)
  }
  const share = reached.get(request.item)!
  const [short] = makers
    .flatMap((rate) =>
      [rate, ...rate.also].map((made) => ({ item: made.item, part: part(rate, made) })),
    )
    .toSorted((a, b) => a.part - b.part)
  return {
    rates,
    ways,
    pools,
    power,
    ...(share < 1 - 1e-6 && { limit: { item: short!.item, perHour: rates[0]!.wanted * share } }),
  }
}

const bump = (map: Map<string, number>, key: string, count: number) =>
  map.set(key, (map.get(key) ?? 0) + count)
const summed = (flows: Flow[]) => {
  const out = new Map<string, number>()
  for (const { item, perHour } of flows) bump(out, item, perHour)
  return out
}
/** What has to come from somewhere else. */
export const broughtIn = ({ ways }: Pick<Line, 'ways'>) =>
  summed(ways.filter(({ from }) => from === undefined))
export const leftOver = ({ rates }: Pick<Line, 'rates'>) =>
  summed(rates.flatMap(({ byproducts }) => byproducts))

/** Whether some other recipe of the same kind runs on what these ones take, once that's all in one place. */
async function mixes(recipes: Recipe[], book: Book): Promise<boolean> {
  const taken = (recipe: Recipe) => new Set(recipe.inputs.flatMap(({ options }) => options))
  const [all, each] = [new Set(recipes.flatMap((recipe) => [...taken(recipe)])), recipes.map(taken)]
  const runsOn = (recipe: Recipe, items: Set<string>) =>
    recipe.inputs.every(({ options }) => options.some((option) => items.has(option)))
  const used = new Set(
    recipes.flatMap(({ inputs }) =>
      inputs.filter(({ kept }) => !kept).flatMap(({ options }) => options.slice(0, 8)),
    ),
  )
  const others = await Promise.all([...used].map(async (item) => (await book.use?.(item)) ?? []))
  return others
    .flat()
    .some(
      (other) =>
        other.map === recipes[0]!.map &&
        usable(other) &&
        runsOn(other, all) &&
        !each.some((items) => runsOn(other, items)),
    )
}

export type Loop = {
  item: string
  perHour: number
  recipe: Recipe
  gives: { item: string; perHour: number; share: number }[]
  also: string[]
}
/** Leftovers that one more step turns into something the line has to bring in. */
export async function loops(line: Line, book: Book): Promise<Loop[]> {
  const [needs, spare] = [broughtIn(line), leftOver(line)]
  const found = await Promise.all(
    [...spare]
      .filter(([item]) => item !== POWER)
      .slice(0, 20)
      .map(async ([item, perHour]): Promise<Loop | undefined> => {
        const options = ((await book.use?.(item)) ?? []).flatMap((recipe): Loop[] => {
          if (!usable(recipe) || !recipe.ticks || ODD_MAPS.test(recipe.map)) return []
          const inputs = recipe.inputs.filter((input) => !input.kept && input.options.length)
          const mine = inputs.find((input) => input.options.includes(item))
          if (!mine) return []
          const others = inputs
            .filter((input) => input !== mine)
            .map((input) => input.options.find((option) => needs.has(option) || spare.has(option)))
          if (others.some((other) => !other)) return []
          const runs = perHour / expected(mine)
          const gives = recipe.outputs
            .filter((output) => needs.has(output.item))
            .map((output) => ({
              item: output.item,
              perHour: expected(output) * runs,
              share: Math.min(1, (expected(output) * runs) / needs.get(output.item)!),
            }))
          return gives.some(({ share }) => share >= 0.05)
            ? [{ item, perHour, recipe, gives, also: others as string[] }]
            : []
        })
        const best = (loop: Loop) => Math.max(...loop.gives.map(({ share }) => share))
        return options.toSorted(
          (a, b) =>
            best(b) - best(a) ||
            a.also.length - b.also.length ||
            (a.recipe.eut ?? 0) - (b.recipe.eut ?? 0),
        )[0]
      }),
  )
  return found
    .filter((loop) => loop !== undefined)
    .toSorted(
      (a, b) =>
        Math.max(...b.gives.map(({ share }) => share)) -
        Math.max(...a.gives.map(({ share }) => share)),
    )
    .slice(0, 4)
}
