// What machines do and what feeds what, as short text. The mod follows the pipes. This puts like machines together,
// orders the links from source to end, and adds up what goes through them.
import { amount, duration } from './text.js'

type Amount = { item: string; count: number }
export type Machine = {
  id: number
  position: [number, number, number]
  block?: string
  name?: string
  /** EU, and EU/t over the last few ticks. */
  power?: { in: number; out: number; stored: number; capacity: number }
  running?: { ticks: number; of: number; eut: number; makes: Amount[] }
  waiting?: Amount[]
  made?: Amount[]
  holds?: Amount[]
  /** Litres a second. */
  boiler?: { temperature: number; steam?: number; steamWhenNew?: number }
  burns?: { item: string; now: number; most?: number }
  /** It could work, and nothing is wrong. */
  idle?: boolean
  problems?: string[]
  /** Other mods' networks that touch it. */
  unfollowed?: string[]
  unreadable?: string
}
export type Link = {
  kind: 'fluid' | 'item' | 'power'
  pipes?: Record<string, number>
  carries?: string[]
  from: number[]
  to: number[]
  rates?: string
}
export type Flows = { machines: Machine[]; links: Link[]; unloaded: number }

type Name = (item: string) => string

const MOST = 120
const sum = (all: number[]) => all.reduce((a, b) => a + b, 0)
/** Lowest and highest, when they differ. */
const range = (all: number[]) => {
  const [low, high] = [Math.min(...all), Math.max(...all)]
  return low === high ? `${low}` : `${low} to ${high}`
}

/** One area after another. A block in two of them is one block. */
export function together(
  all: (Flows & { dimension: number })[],
): Flows & { dimensions: Map<number, number> } {
  const machines = new Map<string, Machine>()
  const links = new Map<string, Link>()
  const dimensions = new Map<number, number>()
  for (const { dimension, ...flows } of all) {
    const ids = new Map<number, number>()
    for (const machine of flows.machines) {
      const place = `${dimension}:${machine.position}`
      if (!machines.has(place)) machines.set(place, { ...machine, id: machines.size + 1 })
      ids.set(machine.id, machines.get(place)!.id)
      dimensions.set(machines.get(place)!.id, dimension)
    }
    for (const link of flows.links) {
      const moved = {
        ...link,
        from: link.from.map((id) => ids.get(id)!).sort((a, b) => a - b),
        to: link.to.map((id) => ids.get(id)!).sort((a, b) => a - b),
      }
      links.set(`${moved.kind} ${moved.from} ${moved.to}`, moved)
    }
  }
  const byId = new Map([...machines.values()].map((machine) => [machine.id, machine]))
  for (const link of links.values()) link.rates = rates(link, byId)
  return {
    machines: [...machines.values()],
    links: [...links.values()],
    unloaded: sum(all.map((each) => each.unloaded)),
    dimensions,
  }
}

/** What goes through a link, from what its ends say about themselves. */
function rates(link: Link, byId: Map<number, Machine>): string | undefined {
  const [from, to] = [link.from, link.to].map((ids) => ids.map((id) => byId.get(id)!)) as [
    Machine[],
    Machine[],
  ]
  if (link.kind === 'power')
    return `${sum(from.map((machine) => machine.power?.out ?? 0))} EU/t in, ${sum(to.map((machine) => machine.power?.in ?? 0))} EU/t out`
  const burnt = to.filter((machine) => machine.burns && link.carries?.includes(machine.burns.item))
  const made =
    from.length && from.every((machine) => machine.boiler?.steam !== undefined)
      ? `${sum(from.map((machine) => machine.boiler!.steam!))} L/s made, `
      : ''
  return link.kind === 'fluid' && (made || burnt.length)
    ? `${made}${sum(burnt.map((machine) => machine.burns!.now))} L/s used`
    : undefined
}

/** What a chest or other block has to do with the machines, by `dimension:x,y,z`: the names of what it feeds and what fills it. */
export function roles(
  flows: ReturnType<typeof together>,
): Map<string, { feeds: string[]; from: string[] }> {
  const byId = new Map(flows.machines.map((machine) => [machine.id, machine]))
  const names = (ids: number[]) => ids.map((id) => byId.get(id)!.name ?? 'something')
  const out = new Map<string, { feeds: string[]; from: string[] }>()
  for (const link of flows.links.filter((each) => each.kind === 'item')) {
    for (const id of [...link.from, ...link.to]) {
      const place = `${flows.dimensions.get(id)}:${byId.get(id)!.position}`
      const role = out.get(place) ?? { feeds: [], from: [] }
      if (link.from.includes(id)) role.feeds.push(...names(link.to))
      if (link.to.includes(id)) role.from.push(...names(link.from))
      out.set(place, role)
    }
  }
  return out
}

/** Some machines with everything that ends up in them, and everything that they end up in. */
export function linesThrough(flows: Flows, wanted: Set<number>): Flows {
  const reach = (one: 'from' | 'to', other: 'from' | 'to') => {
    const seen = new Set(wanted)
    // Set iteration goes on with what's added on the way.
    for (const id of seen)
      for (const link of flows.links)
        if (link[one].includes(id)) for (const next of link[other]) seen.add(next)
    return seen
  }
  const [before, after] = [reach('to', 'from'), reach('from', 'to')]
  const kept = new Set([...before, ...after])
  const links = flows.links
    .map((link) => ({
      ...link,
      from: link.from.filter((id) => kept.has(id)),
      to: link.to.filter((id) => kept.has(id)),
    }))
    .filter(
      (link) =>
        (link.from.some((id) => before.has(id)) && link.to.some((id) => before.has(id))) ||
        (link.from.some((id) => after.has(id)) && link.to.some((id) => after.has(id))),
    )
  return { ...flows, machines: flows.machines.filter((machine) => kept.has(machine.id)), links }
}

/** How many links of a kind things have been through before they get to a block. */
function depths(links: Link[]): Map<number, number> {
  const depth = new Map<number, number>()
  // A loop would go on forever, so no more rounds than there are links.
  for (let round = 0, changed = true; changed && round <= links.length; round++) {
    changed = false
    for (const { from, to } of links) {
      const next = Math.max(0, ...from.map((id) => depth.get(id) ?? 0)) + 1
      for (const id of to)
        if (!from.includes(id) && (depth.get(id) ?? 0) < next) {
          depth.set(id, next)
          changed = true
        }
    }
  }
  return depth
}

function doing(group: Machine[], name: Name): string {
  const each = group.length > 1 ? ' each' : ''
  const list = (all: Amount[]) =>
    all.map(({ item, count }) => `${amount(count, item)} ${name(item)}`).join(', ')
  const only = group[0]!
  const out: string[] = []
  if (only.unreadable) return `can't be read: ${only.unreadable}`
  if (only.running) {
    const { ticks, of, eut, makes } = only.running
    out.push(
      `working: ${group.length === 1 ? `${duration(Math.round(ticks / 20))} of ` : ''}${duration(of / 20)}${makes.length ? ` for ${list(makes)}` : ''}${eut ? `, ${eut} EU/t` : ''}`,
    )
  }
  if (only.boiler) {
    out.push(`${range(group.map((machine) => machine.boiler!.temperature))} °C`)
    if (only.boiler.steam !== undefined)
      out.push(
        `makes ${range(group.map((machine) => machine.boiler!.steam!))} L/s of steam${each}${group.some((machine) => machine.boiler!.steam! < machine.boiler!.steamWhenNew!) ? `, and ${only.boiler.steamWhenNew} when new` : ''}`,
      )
  }
  if (only.burns)
    out.push(
      `uses ${range(group.map((machine) => machine.burns!.now))} L/s of ${name(only.burns.item)}${each}${only.burns.most ? `, ${only.burns.most} at full power` : ''}`,
    )
  if (only.power) {
    const powers = group.map((machine) => machine.power!)
    if (powers.some((power) => power.out))
      out.push(`gives ${range(powers.map((power) => power.out))} EU/t${each}`)
    else if (only.burns) out.push('gives no power right now')
    if (powers.some((power) => power.in))
      out.push(`gets ${range(powers.map((power) => power.in))} EU/t${each}`)
    out.push(
      `${range(powers.map((power) => power.stored))} of ${only.power.capacity} EU stored${each}`,
    )
  }
  if (only.waiting?.length) out.push(`${only.running ? 'next' : 'has'} ${list(only.waiting)}`)
  if (only.made?.length) out.push(`${list(only.made)} in its output`)
  if (only.holds?.length) {
    const holds = new Map<string, number>()
    for (const machine of group)
      for (const { item, count } of machine.holds ?? [])
        holds.set(item, (holds.get(item) ?? 0) + count)
    out.push(
      `${group.length > 1 ? 'together they hold' : 'holds'} ${list([...holds].map(([item, count]) => ({ item, count })))}`,
    )
  }
  if (only.problems) out.push(`PROBLEM: ${only.problems.join('; ')}`)
  else if (only.idle) out.push('idle')
  if (only.unfollowed) out.push(`touches ${only.unfollowed.join(' and ')}, which this can't follow`)
  return out.join('; ')
}

export function flowsText(
  flows: Flows,
  name: Name,
  dimensions = new Map<number, number>(),
): string {
  const { machines, links } = flows
  const linked = (id: number) =>
    links
      .flatMap((link, i) => [
        ...(link.from.includes(id) ? [`<${i}`] : []),
        ...(link.to.includes(id) ? [`>${i}`] : []),
      ])
      .join()
  // Those that do the same, in the same place of the same lines.
  const alike = [
    ...Map.groupBy(machines, (machine) => {
      const { running, problems, boiler, burns, unfollowed, waiting, unreadable } = machine
      const work = running && { ...running, ticks: 0 }
      return JSON.stringify([
        machine.block,
        dimensions.get(machine.id),
        linked(machine.id),
        work,
        problems,
        !!boiler,
        burns?.item,
        unfollowed,
        waiting,
        unreadable,
      ])
    }).values(),
  ]
  const label = new Map<number, string>()
  alike.forEach((group, i) => group.forEach((machine) => label.set(machine.id, `#${i + 1}`)))
  const called = (machine: Machine) =>
    machine.name ?? (machine.block ? name(machine.block) : 'Something')
  const side = (ids: number[]) => {
    const groups = Map.groupBy(
      machines.filter((machine) => ids.includes(machine.id)),
      (machine) => label.get(machine.id)!,
    )
    return (
      [...groups]
        .map(
          ([id, group]) =>
            `${group.length > 1 ? `${group.length} ` : ''}${called(group[0]!)} ${id}`,
        )
        .join(', ') || 'nothing'
    )
  }

  const linkText = (link: Link) => {
    const pipes = Object.entries(link.pipes ?? {})
      .map(([pipe, count]) => `${count} ${name(pipe)}`)
      .join(', ')
    const what =
      link.kind === 'power'
        ? 'power'
        : (link.carries ?? []).map(name).join(', ') ||
          (link.kind === 'item' ? 'items, none right now' : 'a fluid, none right now')
    return `${side(link.from)} -> ${pipes ? `${pipes} -> ` : ''}${side(link.to)}: ${what}${link.rates ? ` (${link.rates})` : ''}`
  }
  const ordered = (['power', 'fluid', 'item'] as const).flatMap((kind) => {
    const some = links.filter((link) => link.kind === kind)
    const depth = depths(some)
    const start = (link: Link) =>
      Math.min(...link.from.map((id) => depth.get(id) ?? 0), some.length)
    return some.sort((a, b) => start(a) - start(b)).map(linkText)
  })
  const working = machines.filter((machine) => machine.running).length,
    wrong = machines.filter((machine) => machine.problems).length
  const place = (machine: Machine) =>
    machine.position.join(',') +
    (dimensions.get(machine.id) ? `/${dimensions.get(machine.id)}` : '')
  return [
    `${machines.length} machines and what's joined to them. ${working} working on a recipe, ${wrong} with a problem.`,
    ...alike
      .slice(0, MOST)
      .map(
        (group, i) =>
          `#${i + 1} ${group.length > 1 ? `${group.length} ` : ''}${called(group[0]!)} at ${group.map(place).join('; ')}: ${doing(group, name) || (group[0]!.holds ? 'empty' : 'nothing to say')}`,
      ),
    ...(alike.length > MOST
      ? [`(${alike.length - MOST} more kinds. Use text for one line of them)`]
      : []),
    '',
    links.length
      ? 'What feeds what, from the source on. Rates are for this moment:'
      : 'Nothing feeds anything else.',
    ...ordered,
  ].join('\n')
}
