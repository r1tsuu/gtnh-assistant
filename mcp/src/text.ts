// How answers read. Plain lines take fewer tokens than JSON, and every item comes with its key.
import type { Recipe } from './api.js'
import type { Dungeons } from './dungeons.js'
import type { Pool } from './sharing.js'
import { HOUR, POWER, type Speed, tight, type Tried } from './machines.js'
import {
  broughtIn,
  type Group,
  leftOver,
  type Line,
  type Loop,
  type Need,
  type Plan,
  type Raw,
  shortMap,
  tierOf,
} from './planner.js'

type Name = (item: string) => string

export const TIERS = [
  'ULV',
  'LV',
  'MV',
  'HV',
  'EV',
  'IV',
  'LuV',
  'ZPM',
  'UV',
  'UHV',
  'UEV',
  'UIV',
  'UMV',
  'UXV',
  'MAX',
]

export const amount = (count: number, item: string) =>
  item.startsWith('fluid:') ? `${count} L` : `${count}`
export const rounded = (value: number) => String(Math.round(value * 100) / 100)

export function duration(seconds: number): string {
  if (seconds < 60) return `${rounded(seconds)} s`
  if (seconds < 3600) return `${rounded(seconds / 60)} min`
  return `${rounded(seconds / 3600)} h`
}

const speed = (recipe: Recipe, name: Name) => {
  if (recipe.map === 'smelting') return ''
  const { ticks, eut, special, start, fuel } = recipe
  const parts = [
    ...(fuel
      ? [
          `burns for ${fuel.eu} EU ${fuel.fluid ? `per L of ${name(fuel.fluid)} (${fuel.fluid})` : 'each'}`,
        ]
      : []),
    ...(ticks ? [duration(ticks / 20)] : []),
    ...(ticks && eut ? [`${eut} EU/t ${TIERS[tierOf(eut)] ?? ''}`] : []),
    ...(start ? [`needs ${start} EU stored to start`] : []),
    ...(special ? [`special ${special}`] : []),
  ]
  return parts.length ? ` (${parts.join(', ')})` : ''
}

const part = (name: Name, item: string, count: number, chance?: number) =>
  `${amount(count, item)} ${name(item)}${chance === undefined ? '' : ` (${chance / 100}%)`}`

/** One recipe in a line. */
export function recipeLine(recipe: Recipe, name: Name): string {
  const input = (each: Recipe['inputs'][number]) => {
    const [first] = each.options
    if (!first) return `${each.count} ${each.ore ?? '?'} (nothing provides it)`
    const more = each.ore
      ? ` (any ${each.ore})`
      : each.options.length > 1
        ? ` (or ${each.options.length - 1} others)`
        : ''
    return part(name, first, each.count, each.chance) + more
  }
  const used = recipe.inputs.filter((each) => !each.kept).map(input)
  const kept = recipe.inputs.filter((each) => each.kept).map(input)
  const made = recipe.outputs.map((output) => part(name, output.item, output.count, output.chance))
  const flags = recipe.flags?.length ? ` [${recipe.flags.join(', ')}]` : ''
  return `[${recipe.id}] ${shortMap(recipe.map)}: ${used.join(' + ') || 'nothing'} -> ${made.join(' + ')}${kept.length ? `; needs but keeps ${kept.join(', ')}` : ''}${speed(recipe, name)}${flags}`
}

const needLine = (name: Name, { item, need, have }: Need) => {
  const missing = Math.max(0, need - have)
  return `${name(item)} | ${amount(need, item)} | ${amount(have, item)} | ${missing ? amount(missing, item) : '0'} | ${item}`
}
/** `have` counts anything that fits, such as any log for a recipe that takes any log. */
const table = (rows: string[]) => [
  'item | need | have (anything that fits) | missing | key',
  ...rows,
]

export function planText(plan: Plan, name: Name): string {
  const out: string[] = []
  const missing = (need: Need) => need.need > need.have
  const raw = plan.raw.toSorted((a, b) => Number(missing(b)) - Number(missing(a)))
  out.push(
    '## Materials to gather',
    ...(raw.length ? table(raw.map((each) => needLine(name, each))) : ['Nothing.']),
  )
  const made = plan.all.filter((need) => !plan.raw.some((each) => each.item === need.item))
  if (made.length)
    out.push(
      '',
      '## Parts to make (missing ones are in the steps)',
      ...table(made.map((each) => needLine(name, each))),
    )
  if (plan.tools.length)
    out.push(
      '',
      '## Tools, molds and circuits (not used up)',
      ...table(plan.tools.map((each) => needLine(name, each))),
    )
  out.push('', '## Steps, in order')
  plan.steps.forEach((step, i) => {
    const time =
      step.recipe.ticks && step.recipe.map !== 'crafting'
        ? `, ${duration((step.recipe.ticks * step.times) / 20)} in one machine`
        : ''
    const uses = step.uses
      .map((use) => `${amount(use.count, use.item)} ${name(use.item)}`)
      .join(' + ')
    const others = step.others ? `, ${step.others} other recipes` : ''
    out.push(
      `${i + 1}. ${amount(step.makes, step.item)} ${name(step.item)} from ${uses} (${step.times}x ${shortMap(step.recipe.map)}${time}; item ${step.item}, recipe ${step.recipe.id}${others})`,
    )
  })
  if (plan.back.length)
    out.push(
      '',
      `Comes back while crafting: ${plan.back.map((each) => `${each.count} ${name(each.item)}`).join(', ')}.`,
    )
  for (const { item, uses, need } of plan.reused)
    out.push(
      `${name(item)} is used ${uses} times but comes back, so the list has ${need} to work in batches.`,
    )
  if (plan.extra.length)
    out.push(
      '',
      `Left over: ${plan.extra.map((each) => `${amount(each.count, each.item)} ${name(each.item)}`).join(', ')}`,
    )
  const stopped = raw.filter((each) => missing(each))
  if (stopped.length)
    out.push(
      '',
      '## Why it stops there (use expand or choose to go on)',
      ...stopped.map((each) => stop(each, name)),
    )
  return out.join('\n')
}

const stop = (raw: Raw, name: Name) =>
  `- ${name(raw.item)}: ${raw.why}${raw.suggestion ? `. Could be ${recipeLine(raw.suggestion, name)}` : ''}`

const big = (value: number) => Number(rounded(value)).toLocaleString('en-US')
const listed = (counts: Record<string, number>, name: Name) =>
  Object.entries(counts)
    .map(([key, count]) => `${count} ${name(key)}`)
    .join(', ')
/** Such as 1,824 EU/t (3.56 A HV). */
export const euText = (eut: number, tier: number) =>
  `${big(eut)} EU/t${eut > 0 ? ` (${rounded(eut / (8 * 4 ** Math.min(tier, 14)))} A ${TIERS[Math.min(tier, 14)]})` : ''}`
/** The voltage a machine runs on, or the recipe's when it's unknown. */
export const tierFor = ({ volts, eut }: { volts?: number; eut: number }) =>
  tierOf(volts || eut || 1)

/** Such as 40 L/s, or per hour for what's too little to read that way. */
const flowText = (perSecond: number, item: string) =>
  perSecond >= 0.1
    ? `${amount(Number(rounded(perSecond)), item)}/s`
    : `${amount(Number((perSecond * 3600).toPrecision(3)), item)}/h`
export const perSecondText = (flows: Record<string, number>, name: Name) =>
  Object.entries(flows)
    .filter(([item]) => item !== POWER)
    .map(([item, count]) => `${flowText(count, item)} ${name(item)} (${item})`)
    .join(', ') || 'nothing'
/** What's made in an hour. For power that's EU, which is no way to say it. */
export const hourlyText = (perHour: number, item: string) =>
  item === POWER ? `${big(perHour / HOUR)} EU/t` : `${amount(Number(rounded(perHour)), item)}/h`
/** The highest tier with less than this much in one amp. */
const ampsTier = (eut: number) => Math.max(1, Math.floor(Math.log(eut / 8) / Math.log(4) + 1e-9))

/** How one machine runs: a run's time, how many at once, and its power. */
export function speedText(speed: Speed): string {
  if (speed.generates) return `makes ${euText(speed.generates, ampsTier(speed.generates))}`
  if (speed.generates === 0) return 'makes no power itself'
  const { ticks, parallel } = speed.once ?? speed
  return [
    `${duration(ticks / 20)} a run`,
    ...(parallel > 1 ? [`${rounded(parallel)} at once`] : []),
    speed.steam ? `${big(speed.steam)} L/t of steam` : euText(speed.eut, tierFor(speed)),
  ].join(', ')
}

/** What was tried, and what to know about it. `busy` is how much of the time it has to run. */
export function triedText(tried: Tried, name: Name, busy = 1): string[] {
  const { cold } = tried
  const names = (items: string[]) => items.map((item) => `${name(item)} (${item})`).join(', ')
  return [
    ...(tried.hatches ? [`hatches: ${listed(tried.hatches, name)}`] : []),
    ...(tried.blocks?.length ? [`tiered blocks: ${tried.blocks.map(name).join(', ')}`] : []),
    ...(tried.noRoomFor
      ? [
          `NOT in it, since no place takes them: ${Object.entries(tried.noRoomFor)
            .map(([hatch, count]) => `${count} ${hatch}`)
            .join(', ')}`,
        ]
      : []),
    ...tight(tried, busy).map(({ item, takes, liters, holds, hatch, stops }) => {
      const [side, needs] = [
        takes ? 'input' : 'output',
        hatch ? `at least ${name(hatch)} (${hatch})` : 'a bigger one',
      ]
      return stops
        ? `WON'T START like this: it ${takes ? 'takes' : 'makes'} ${amount(Math.round(liters), item)} of ${name(item)} at a time, and its biggest ${side} hatch holds ${amount(holds, item)}. It needs ${needs}`
        : `slower than this with its ${side} hatches: they hold ${amount(holds, item)}, and keeping up takes room for ${amount(Math.round(liters), item)} of ${name(item)}. That's ${needs}`
    }),
    ...(cold
      ? [
          `that's once it's up to speed, about ${duration(cold.seconds)} after it starts. Until then it's slower, from ${Math.round((((cold.parallel || 1) / cold.ticks) * 100) / ((tried.parallel || 1) / tried.ticks!))}% of that`,
        ]
      : []),
    ...(tried.warmUp && tried.warmUp > 10
      ? [`takes about ${duration(tried.warmUp)} from a cold start to get to that`]
      : []),
    ...(tried.rated ? ['gets the flow its rotor is best at. More than that is wasted'] : []),
    ...(tried.needs ? [`doesn't run without ${names(tried.needs)}, so that's counted too`] : []),
    ...(tried.couldUse
      ? [`also takes ${names(tried.couldUse)}, and ran without. Put it in with to see what it adds`]
      : []),
    ...(tried.pickedDynamo
      ? [`the smallest dynamo hatch that carries it was picked: ${name(tried.pickedDynamo)}`]
      : []),
    ...(!tried.pickedDynamo && tried.dynamos && tried.generates! >= tried.dynamos * 0.999
      ? ["that's all its dynamo hatches take. It may make more with bigger ones"]
      : []),
    ...(tried.lastsOver
      ? [`its fuel wasn't used up in ${duration(tried.lastsOver)}, so there's no rate for it here`]
      : []),
    ...(tried.changes && tried.generates !== undefined
      ? ["it doesn't keep to a steady rate, so that's an average"]
      : tried.changes
        ? [
            "that's its first run. The game's copy didn't keep going, so if this machine gets faster as it runs, that isn't in here",
          ]
        : []),
    ...(tried.maintenance
      ? [`has ${tried.maintenance} maintenance problems, which cost power`]
      : []),
    ...(tried.cleanroom ? ['needs a cleanroom, and this counts on a clean one'] : []),
    ...(tried.loses?.length
      ? [`LOSES ${tried.loses.map(name).join(', ')}: the tower is too short for it`]
      : []),
  ]
}

const groupText = (
  { recipe, tried, setup, speed, each, machines, built }: Group,
  item: string,
  name: Name,
  takes = false,
): string[] => {
  const what = tried
    ? `${tried.name}${setup?.position ? ` at ${setup.position.join(', ')}` : ''}`
    : shortMap(recipe.map)
  if (!built) return [`${what}: not needed`]
  const { generates } = speed
  if (generates !== undefined) {
    return [
      `${built} x ${what}${machines < built * (1 - 1e-9) ? `, ${Math.round((machines / built) * 100)}% of what they can do (${rounded(machines)} exactly)` : ''}`,
      `  each ${takes ? `takes ${hourlyText(each, item)} and makes ${big(generates)} EU/t` : 'makes'} ${takes ? '' : item === POWER ? euText(generates, ampsTier(generates)) : hourlyText(each, item)} on ${perSecondText(speed.uses, name)}`,
      ...triedText(tried!, name).map((line) => `  ${line}`),
      ...(tried!.dynamos && machines < built * (1 - 1e-9)
        ? [
            '  a multiblock generator burns its fuel whether or not the power goes anywhere, so it takes switching off to save that',
          ]
        : []),
    ]
  }
  return [
    `${built} x ${what}, busy ${Math.round((machines / built) * 100)}% of the time (${rounded(machines)} exactly)`,
    `  each ${takes ? 'takes' : 'makes'} ${amount(Number(rounded(each)), item)}/h: ${speedText(speed)}`,
    ...(tried ? triedText(tried, name, machines / built).map((line) => `  ${line}`) : []),
    `  recipe ${recipeLine(recipe, name)}`,
  ]
}

/** Machines that take turns between steps, and what that asks of whoever builds it. */
export function poolText(
  { id, isUsed, steps, built, busy, hatches, quads, isMixed, problem }: Pool,
  name: Name,
): string[] {
  const [first] = steps
  const { tried, setup } = first!.group
  const what = `${built} x ${tried!.name}${setup!.position ? ` at ${setup!.position.join(', ')}` : ''}`
  const percent = Math.round(busy * 100)
  const list = steps
    .map(
      ({ rate, group, color, keeps }) =>
        `${rate.recycles ? 'recycling ' : ''}${name(rate.item)} ${rounded((group.machines / built) * 100)}%${color || keeps.length ? ` (${[...(color ? [color] : []), ...keeps.map(name)].join(', ')})` : ''}`,
    )
    .join('; ')
  if (!isUsed)
    return [
      `Could share: ${what} would do ${steps.length} of these steps, busy ${percent}% in all: ${steps.map(({ rate }) => `${name(rate.item)} (${rate.item})`).join(', ')}.${problem ? ` But ${problem} in one, so it takes crafting input buses or fewer steps.` : ' Plan it that way with share.'}`,
    ]
  return [
    `Machine ${id}: ${what} does ${steps.length} steps in turns, busy ${percent}% in all${busy > 1 + 1e-9 ? ', which is MORE THAN IT HAS TIME FOR' : busy > 0.9 ? ', which leaves little room' : ''}: ${list}`,
    ...(steps.some(({ color }) => color)
      ? [
          "  paint each step's input buses and hatches in its color, with its circuit in its own bus, and it won't mix up the recipes. An unpainted one counts for every color. It starts the first color in that order that has its inputs, so the quick steps go first",
          ...(isMixed
            ? [
                "  steps with the same color share a bus and tanks, since no other recipe runs on what's in there",
              ]
            : []),
        ]
      : isMixed
        ? [
            "  no paint needed: no other recipe runs on what's in there, so all of it can go in the same input buses and hatches, with all the circuits in one bus",
          ]
        : []),
    "  lock each output hatch and bus to what it's for, so one product can't fill up the others' place. The recipe lock in the controller is another thing: it holds the machine to one recipe, so leave that off",
    ...(problem
      ? [
          `  PROBLEM: ${problem}. Use crafting input buses from AE2, which keep recipes apart by themselves, or share fewer steps`,
        ]
      : hatches
        ? [
            `  tried with hatches for all of them: ${listed(hatches, name)}${quads ? ". Single input hatches for each fluid don't fit, so these are quadruple ones, for up to four fluids" : ''}`,
          ]
        : []),
  ]
}

export const loopText = ({ item, perHour, recipe, gives, also }: Loop, name: Name) =>
  `Could be recycled: ${name(item)} (${item}), ${hourlyText(perHour, item)}, gives ${gives.map((each) => `${hourlyText(each.perHour, each.item)} of ${name(each.item)}, ${Math.round(each.share * 100)}% of what's brought in`).join(' and ')}${also.length ? `. It also takes ${also.map(name).join(', ')}` : ''}. Recipe ${recipeLine(recipe, name)}`

export function rateText({ rates, ways, pools, power, limit }: Line, name: Name): string {
  const out: string[] = []
  const per = (each: { item: string; perHour: number }) =>
    each.item === POWER
      ? hourlyText(each.perHour, POWER)
      : `${amount(Number(rounded(each.perHour)), each.item)} ${name(each.item)}${rates[0]!.item === POWER && each.item.startsWith('fluid:') ? ` (${flowText(each.perHour / 3600, each.item)})` : ''}`
  const reaches = ({
    item,
    wanted,
    perHour,
  }: {
    item: string
    wanted: number
    perHour: number
  }) => {
    const missing = wanted - perHour
    return `${item === POWER ? 'Power' : `${name(item)} (${item})`}: ${hourlyText(perHour, item)}${missing > wanted * 1e-6 ? `, ${hourlyText(missing, item)} SHORT of the ${item === POWER ? big(wanted / HOUR) : rounded(wanted)} asked for` : ''}`
  }
  const step = (id: string) => rates.find((rate) => rate.id === id)!
  const called = (id: string) => `${step(id).recycles ? 'recycling ' : ''}${name(step(id).item)}`
  /** From a step that isn't there for it. */
  const isReused = ({ item, from, to }: { item: string; from?: string; to?: string }) =>
    from !== undefined &&
    to !== undefined &&
    !step(to).recycles &&
    (step(from).recycles || ![step(from), ...step(from).also].some((made) => made.item === item))
  for (const { id, recycles, groups, uses, byproducts, also, ...main } of rates) {
    const { item } = main
    out.push(
      `${recycles ? 'Recycling ' : ''}${recycles && !main.wanted ? `${name(item)} (${item}): nothing left to recycle, the other steps use it all` : reaches(main)}`,
      ...also.map((each) => `and from the same machines, ${reaches(each)}`),
      ...groups
        .flatMap((group) => groupText(group, item, name, recycles))
        .map((line) => `  ${line}`),
      `  uses per hour: ${uses.map(per).join(', ') || 'nothing'}`,
      ...ways
        .filter((way) => way.to === id && isReused(way))
        .map(
          (way) =>
            `  of that, ${per(way)} is ${way.from === id ? 'its own, back again' : `left over from ${called(way.from!)}`}`,
        ),
      ...(byproducts.length ? [`  leaves over per hour: ${byproducts.map(per).join(', ')}`] : []),
    )
  }
  const list = (flows: Map<string, number>) =>
    [...flows].map(([item, perHour]) => per({ item, perHour })).join(', ') || 'nothing'
  if (rates.length > 1)
    out.push(
      `Brought in per hour, for all of it: ${list(broughtIn({ ways }))}`,
      `Left over per hour, from all of it: ${list(leftOver({ rates }))}`,
    )
  out.push(...pools.flatMap((pool) => poolText(pool, name)))
  if (limit)
    out.push(
      `The whole line gets to ${hourlyText(limit.perHour, rates[0]!.item)} of ${name(rates[0]!.item)}, since ${name(limit.item)} is what's short. The steps before that are for what it can make.`,
    )
  const all = rates.flatMap(({ groups }) => groups).filter(({ built }) => built)
  const tier = Math.max(0, ...all.map(({ speed }) => tierFor(speed)))
  const makes = rates[0]!.item === POWER ? (limit ?? rates[0]!).perHour / HOUR : 0
  if (power.peak)
    out.push(
      `${makes ? 'What the line itself uses' : 'Power'}: ${euText(power.peak, tier)} with everything running at once, ${euText(power.average, tier)} on average.${makes ? ` On average that leaves ${big(makes - power.average)} EU/t of the ${big(makes)}.` : ''}`,
    )
  if (power.peakSteam)
    out.push(
      `Steam: ${big(power.peakSteam)} L/t with everything running at once, ${big(power.averageSteam)} L/t on average.`,
    )
  // To hold one way of making something next to another.
  const shared = pools.filter(({ isUsed }) => isUsed)
  const alone = all.filter(
    (group) => !shared.some(({ steps }) => steps.some((each) => each.group === group)),
  )
  const machines = [...alone, ...shared].reduce((sum, { built }) => sum + built, 0)
  if (rates.length > 1)
    out.push(
      `To build: ${machines} machine${machines === 1 ? '' : 's'} for ${rates.length} steps, with ${broughtIn({ ways }).size} things brought in and ${leftOver({ rates }).size} left over`,
    )
  const bare = all.filter(({ tried, recipe }) => !tried && recipe.eut)
  if (bare.length < all.length)
    out.push(
      "Machines given as setups are measured: GregTech's own code ran a copy of each in the game.",
    )
  if (bare.length)
    out.push(
      `${bare.length === all.length ? 'Speeds and power are' : `For ${[...new Set(bare.map(({ recipe }) => shortMap(recipe.map)))].join(' and ')}, they're`} the recipes' own, without overclocks, parallels or bonuses. Give setups to count those.`,
    )
  return out.join('\n')
}

export function dungeonText({ found, empty }: Dungeons, dimension: number): string {
  const lines = found.map(
    (each) =>
      `${each.x}, ${each.z}: ${each.spawners} spawners, y ${each.y[0]} to ${each.y[1]}${each.whole ? '' : ", partly in chunks that aren't generated yet"}`,
  )
  return [
    `${found.length} roguelike dungeons in dimension ${dimension}, by center (x, z):`,
    ...lines,
    ...(empty.length
      ? [
          `${empty.length} more places where the seed puts one, but without the spawners: ${empty.map((at) => `${at.x}, ${at.z}`).join('; ')}. The dungeon may not have fit there, or its chunks aren't all generated.`,
        ]
      : []),
  ].join('\n')
}
