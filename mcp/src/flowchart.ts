// A production line as a flowchart: what goes in at the top, the machines, and what comes out at the bottom.
import type { Canvas, SKRSContext2D } from '@napi-rs/canvas'
import { Graph, layout } from '@dagrejs/dagre'
import type { Group, Line, Rate } from './planner.js'
import type { Member, Pool } from './sharing.js'
import { CELL, CELL_HEIGHT, count, drawCell, type Look, PAD, SLOT, wrapped } from './diagrams.js'
import { HOUR, POWER } from './machines.js'
import { bolt, COLOR, fit, font, sheet, slot } from './pictures.js'
import { euText, hourlyText, tierFor } from './text.js'

const percent = (share: number) =>
  share > 0 && share < 0.01 ? 'under 1%' : `${Math.round(share * 100)}%`

type Item = { item: string; perHour: number }
export type Node = { id: string; cell: Item } | { id: string; step: Rate }
/** `carries` is only there when the node it comes from doesn't already say the amount. */
export type Edge = {
  from: string
  to: string
  carries?: Item
  /** Goes back to an earlier step. */ back?: true
}

/** Short enough to fit under an icon. */
const hourly = ({ item, perHour }: Item) =>
  item === POWER
    ? hourlyText(perHour, item)
    : perHour >= 1e7
      ? `${count(perHour / 1e6, '')}M${item.startsWith('fluid:') ? ' L' : ''}/h`
      : `${count(perHour >= 1000 ? Math.round(perHour) : perHour, item)}/h`

const works = (rate: Rate) => rate.groups.filter(({ built }) => built)

/** Each step once, with what it gets from the others. An ingredient that several steps use is in there once too. */
export function chart({ rates, ways, limit }: Line): { nodes: Node[]; edges: Edge[] } {
  const steps = rates.filter((rate) => works(rate).length).toReversed()
  const known = new Map(steps.map((step) => [step.id, step]))
  const nodes: Node[] = steps.map((step) => ({ id: `step ${step.id}`, step }))
  const edges: Edge[] = []
  // First what the line is about, then what's left over. Of those, the ones that close a circle go back up.
  const order = ({ item, from, to }: Line['ways'][number]) =>
    known.get(to!)!.recycles
      ? 1
      : !known.get(from!)!.recycles &&
          [known.get(from!)!, ...known.get(from!)!.also].some((made) => made.item === item)
        ? 0
        : 2
  const between = ways
    .filter(({ from, to }) => from !== to && known.has(from!) && known.has(to!))
    .toSorted((a, b) => order(a) - order(b))
  const reaches = (from: string, to: string, seen = new Set<string>()): boolean =>
    from === to ||
    edges.some(
      (edge) =>
        !edge.back &&
        edge.from === from &&
        !seen.has(edge.to) &&
        reaches(edge.to, to, seen.add(edge.to)),
    )
  for (const { item, perHour, from, to } of between) {
    const ends = { from: `step ${from}`, to: `step ${to}` }
    edges.push({
      ...ends,
      carries: { item, perHour },
      ...(reaches(ends.to, ends.from) && { back: true }),
    })
  }
  for (const { id, byproducts } of steps)
    for (const each of byproducts) {
      nodes.push({ id: `left ${id} ${each.item}`, cell: each })
      edges.push({ from: `step ${id}`, to: `left ${id} ${each.item}` })
    }
  for (const [item, to] of Map.groupBy(
    ways.filter(({ from, to }) => from === undefined && known.has(to!)),
    (way) => way.item,
  )) {
    nodes.push({
      id: `raw ${item}`,
      cell: { item, perHour: to.reduce((sum, { perHour }) => sum + perHour, 0) },
    })
    for (const each of to.toReversed())
      edges.push({
        from: `raw ${item}`,
        to: `step ${each.to}`,
        ...(to.length > 1 && { carries: { item, perHour: each.perHour } }),
      })
  }
  const end = known.get(rates[0]!.id)
  if (end) {
    nodes.push({ id: 'end', cell: { item: end.item, perHour: limit?.perHour ?? end.perHour } })
    edges.push({ from: `step ${end.id}`, to: 'end' })
  }
  return { nodes, edges }
}

/** What goes under it: the power, and how sure the speeds are, in a line each. */
export function rateNote(
  { rates, pools, power, limit }: Line,
  { name, mapName }: Pick<Chart, 'mapName' | 'name'>,
): string[] {
  const groups = rates.flatMap(works)
  const tier = Math.max(0, ...groups.map(({ speed }) => tierFor(speed)))
  const makes = rates[0]!.item === POWER ? (limit ?? rates[0]!).perHour / HOUR : 0
  const bare = groups.filter(({ tried, recipe }) => !tried && recipe.eut)
  const kinds = [...new Set(bare.map(({ recipe }) => mapName(recipe.map)))]
  return [
    ...(power.peak
      ? [
          `${makes ? 'The line itself uses' : 'Power:'} ${euText(power.peak, tier)} at most, ${euText(power.average, tier)} on average${makes ? `, which leaves ${count(makes - power.average, '')} EU/t` : ''}.`,
        ]
      : []),
    ...(power.peakSteam
      ? [
          `Steam: ${count(power.peakSteam, '')} L/t at most, ${count(power.averageSteam, '')} on average.`,
        ]
      : []),
    ...pools
      .filter(({ isUsed }) => isUsed)
      .map(
        ({ id, steps, built, busy, problem }) =>
          `${id}: ${built} ${steps[0]!.group.tried!.name} ${built > 1 ? 'do' : 'does'} ${steps.length} steps in turns, busy ${percent(busy)} in all${busy > 1 + 1e-9 ? ", more than there's time for" : ''}.${steps.some(({ color }) => color) ? " Paint each step's buses and hatches in its color." : ''}${problem ? ` But ${problem}.` : ''}`,
      ),
    ...(limit
      ? [
          `${name(limit.item)} is short, so the line gets to ${hourlyText(limit.perHour, rates[0]!.item)}.`,
        ]
      : []),
    ...(bare.length
      ? [
          `${bare.length === groups.length ? "Speeds are the recipes' own" : `${kinds.join(' and ')} at the recipe's own speed`}, without overclocks or parallels.`,
        ]
      : []),
  ]
}

/** The machines in a line, by what they run, with a picture of each as it was tested. */
export type Shots = ReadonlyMap<Group, Canvas>
type Chart = Look & { mapName: (map: string) => string; shots: Shots }
/** `turn` counts from 1, in the order of the chart. */
type Turn = { pool: Pool; member: Member; turn: number }
type Shared = Chart & { shared: ReadonlyMap<Group, Turn> }

/** The steps that share a machine. The first of each stands for the machine, and the others only point to it. */
export function turns({ rates, pools }: Line): Map<Group, Turn> {
  const order = rates.toReversed().flatMap(works)
  return new Map(
    pools
      .filter(({ isUsed }) => isUsed)
      .flatMap((pool) =>
        pool.steps
          .toSorted((a, b) => order.indexOf(a.group) - order.indexOf(b.group))
          .map((member, i) => [member.group, { pool, member, turn: i + 1 }] as const),
      ),
  )
}

const CARD = 340
/** A card that only points to a machine that's on another one. */
const AGAIN = 280
const SHOT = 130
const INSIDE = 12
const TEXT = 17

/** What a card says about one kind of machine. */
function lines(group: Group, { name, mapName, shared }: Shared): string[] {
  const { built, machines, speed, tried, setup, recipe } = group
  const parts = [
    ...(setup?.hatches ?? []).map((hatch) => `${hatch.count}x ${name(hatch.item)}`),
    ...(setup?.blocks ?? []).map(name),
    ...(setup?.parallel ? [`at most ${setup.parallel} at once`] : []),
  ]
  const share = shared.get(group)
  const needs = share
    ? [
        ...(share.member.color ? [share.member.color] : []),
        ...share.member.keeps.map((item) => name(item).replace('Programmed ', '')),
      ]
    : []
  if (share && share.turn > 1)
    return [
      `Same ${share.pool.built > 1 ? `${share.pool.built}x ` : ''}${tried!.name}`,
      [
        `Step ${share.turn} of ${share.pool.steps.length}`,
        ...needs,
        `busy ${percent(machines / share.pool.built)}`,
      ].join(', '),
    ]
  return [
    `${share?.pool.built ?? built}x ${tried?.name ?? mapName(recipe.map)}`,
    ...(share ? [`does ${share.pool.steps.length} steps in turns`] : []),
    ...(setup?.position ? [`at ${setup.position.join(', ')}`] : parts),
    ...(setup?.rotor ? [`${setup.rotor.size} ${setup.rotor.material} rotor`] : []),
    ...(tried?.pickedDynamo ? [name(tried.pickedDynamo)] : []),
    ...(share
      ? [`busy ${percent(share.pool.busy)} in all`]
      : speed.generates === undefined || machines < built * (1 - 1e-9)
        ? [`busy ${percent(machines / built)}`]
        : []),
    ...(speed.generates ? [`makes ${count(speed.generates * built, '')} EU/t`] : []),
    ...(speed.steam
      ? [`${count(speed.steam * (share?.pool.built ?? built), '')} L/t of steam`]
      : speed.eut
        ? [`${count(speed.eut * (share?.pool.built ?? built), '')} EU/t`]
        : []),
    ...(needs.length ? [`Step 1: ${needs.join(', ')}`] : []),
  ]
}

type Block = {
  group: Group
  title: string[]
  facts: string[]
  /** Whether there's a picture or an icon next to it. */ seen: boolean
  height: number
}
type Card = { blocks: Block[]; short?: string; width: number; height: number }

function card(draw: SKRSContext2D, rate: Rate, with_: Shared): Card {
  const isAgain = (group: Group) => (with_.shared.get(group)?.turn ?? 1) > 1
  const width = works(rate).every(isAgain) ? AGAIN : CARD
  const blocks = works(rate).map((group): Block => {
    const seen = !isAgain(group) && !!(with_.shots.has(group) || group.tried)
    const [name, ...facts] = lines(group, with_)
    draw.font = font(15, 600)
    const title = wrapped(draw, name!, textWidth(width, seen) - (with_.shared.has(group) ? 26 : 0))
    return {
      group,
      title,
      facts,
      seen,
      height: Math.max(
        seen ? (with_.shots.has(group) ? SHOT : SLOT) : 0,
        (title.length + facts.length) * TEXT + 4,
      ),
    }
  })
  const least =
    [rate, ...rate.also]
      .toSorted((a, b) => a.perHour / (a.wanted || 1) - b.perHour / (b.wanted || 1))
      .find(({ wanted }) => wanted) ?? rate
  const short =
    least.wanted - least.perHour > least.wanted * 1e-6
      ? `${hourly({ item: least.item, perHour: least.wanted - least.perHour })}${rate.also.length ? ` of ${with_.name(least.item)}` : ''} short`
      : undefined
  return {
    blocks,
    ...(short && { short }),
    width,
    height:
      INSIDE * (blocks.length + 1) +
      blocks.reduce((sum, { height }) => sum + height, 0) +
      (short ? TEXT : 0),
  }
}

const BADGES = ['#7fb8ff', '#c79bff', '#6fcf7c', '#ff9ecb', '#ffb36b', '#5fd4d0']
const badgeOf = ({ id }: Pool) => BADGES[(id.charCodeAt(0) - 65) % BADGES.length]!
const textWidth = (width: number, seen: boolean) => width - INSIDE * 2 - (seen ? SHOT + INSIDE : 0)

function drawCard(
  draw: SKRSContext2D,
  x: number,
  y: number,
  { blocks, short, width, height }: Card,
  with_: Shared,
) {
  draw.fillStyle = COLOR.card
  draw.beginPath()
  draw.roundRect(x, y, width, height, 8)
  draw.fill()
  draw.lineWidth = 1.5
  const badges = [...new Set(blocks.flatMap(({ group }) => with_.shared.get(group)?.pool ?? []))]
  draw.strokeStyle = short ? COLOR.bad : badges[0] ? badgeOf(badges[0]) : COLOR.line
  if (width === AGAIN) draw.setLineDash([6, 5])
  draw.stroke()
  draw.setLineDash([])
  badges.forEach((pool, i) => {
    const [middle, up] = [x + width - 18 - i * 28, y + 18]
    draw.fillStyle = badgeOf(pool)
    draw.beginPath()
    draw.arc(middle, up, 11, 0, Math.PI * 2)
    draw.fill()
    draw.fillStyle = COLOR.back
    draw.font = font(13, 600)
    draw.textAlign = 'center'
    draw.fillText(pool.id, middle, up + 1)
    draw.textAlign = 'left'
  })
  let top = y + INSIDE
  for (const { group, title, facts, seen, height: high } of blocks) {
    const shot = seen ? with_.shots.get(group) : undefined
    if (shot) {
      const scale = Math.min(SHOT / shot.width, SHOT / shot.height, 2)
      draw.imageSmoothingEnabled = true
      draw.imageSmoothingQuality = 'high'
      draw.drawImage(
        shot,
        x + INSIDE + (SHOT - shot.width * scale) / 2,
        top + (high - shot.height * scale) / 2,
        shot.width * scale,
        shot.height * scale,
      )
    } else if (seen && group.tried)
      slot(
        draw,
        x + INSIDE + (SHOT - SLOT) / 2,
        top + (high - SLOT) / 2,
        SLOT,
        group.tried.name,
        with_.icons.get(group.tried.machine),
      )
    const left = x + INSIDE + (seen ? SHOT + INSIDE : 0)
    const start = top + (high - (title.length + facts.length) * TEXT) / 2 + TEXT / 2
    ;[...title, ...facts].forEach((line, i) => {
      draw.fillStyle = i < title.length ? COLOR.text : COLOR.dim
      draw.font = i < title.length ? font(15, 600) : font(13)
      draw.fillText(fit(draw, line, textWidth(width, seen)), left, start + i * TEXT)
    })
    top += high + INSIDE
  }
  if (!short) return
  draw.fillStyle = COLOR.bad
  draw.font = font(13, 600)
  draw.fillText(short, x + INSIDE, top + TEXT / 2 - 4)
}

const LABEL = 32

function drawLabel(
  draw: SKRSContext2D,
  x: number,
  y: number,
  width: number,
  flow: Item,
  { name, icons }: Look,
) {
  const { item } = flow
  const [left, top] = [x - width / 2, y - LABEL / 2]
  draw.fillStyle = COLOR.back
  draw.fillRect(left - 4, top - 2, width + 8, LABEL + 4)
  slot(draw, left, top, LABEL, name(item), icons.get(item))
  draw.fillStyle = COLOR.text
  draw.font = font(13, 600)
  draw.fillText(hourly(flow), left + LABEL + 6, y - 8)
  draw.fillStyle = COLOR.dim
  draw.font = font(12)
  draw.fillText(fit(draw, name(item), width - LABEL - 6), left + LABEL + 6, y + 8)
}

type Point = { x: number; y: number }

/** Goes through each point, and into the last one from above. One that goes back enters it from below. */
function drawArrow(draw: SKRSContext2D, points: Point[], isBack: boolean) {
  draw.strokeStyle = draw.fillStyle = isBack ? COLOR.accent : COLOR.dim
  draw.lineWidth = 2
  draw.beginPath()
  draw.moveTo(points[0]!.x, points[0]!.y)
  const { x, y } = points.at(-1)!
  const head = isBack ? 9 : -9
  points.slice(1).forEach((to, i) => {
    const from = points[i]!
    const end = i === points.length - 2 ? to.y + (isBack ? 8 : -8) : to.y
    const middle = (from.y + end) / 2
    draw.bezierCurveTo(from.x, middle, to.x, middle, to.x, end)
  })
  draw.stroke()
  draw.beginPath()
  draw.moveTo(x - 6, y + head)
  draw.lineTo(x + 6, y + head)
  draw.lineTo(x, y)
  draw.fill()
}

/** Where each arrow leaves or enters, spread over a node's edge in the order of where they go. */
function spread(
  ends: { key: string; toward: number }[],
  x: number,
  width: number,
): Map<string, number> {
  return new Map(
    ends
      .toSorted((a, b) => a.toward - b.toward)
      .map(({ key }, i) => [key, x + (width * (i + 1)) / (ends.length + 1) - width / 2]),
  )
}

/** Two things can go from one step to the same other one. */
const keyOf = ({ from, to, carries }: Edge) => `${from} > ${to} > ${carries?.item ?? ''}`
/** The upper end and the lower one. */
const endsOf = ({ from, to, back }: Edge): [string, string] => (back ? [to, from] : [from, to])

export function drawLine(title: string, line: Line, given: Chart): Canvas {
  const look: Shared = {
    ...given,
    shared: turns(line),
    icons: new Map([...given.icons, [POWER, bolt()]]),
  }
  const { nodes, edges } = chart(line)
  const pen = sheet(1, 1).draw
  const cards = new Map(
    nodes.flatMap((node) =>
      'step' in node ? [[node.id, card(pen, node.step, look)] as const] : [],
    ),
  )
  const graph = new Graph({ multigraph: true })
    .setGraph({ rankdir: 'TB', nodesep: 24, ranksep: 52, edgesep: 24 })
    .setDefaultEdgeLabel(() => ({}))
  for (const { id } of nodes)
    graph.setNode(
      id,
      cards.has(id)
        ? { width: cards.get(id)!.width, height: cards.get(id)!.height }
        : { width: CELL, height: CELL_HEIGHT },
    )
  for (const edge of edges) {
    const { carries } = edge
    const [from, to] = endsOf(edge)
    if (!carries) {
      graph.setEdge(from, to, {}, keyOf(edge))
      continue
    }
    pen.font = font(13, 600)
    const amount = pen.measureText(hourly(carries)).width
    pen.font = font(12)
    graph.setEdge(
      from,
      to,
      {
        width:
          LABEL +
          6 +
          Math.min(150, Math.max(amount, pen.measureText(look.name(carries.item)).width) + 1),
        height: LABEL + 8,
        labelpos: 'c',
      },
      keyOf(edge),
    )
  }
  layout(graph)

  const notes = rateNote(line, look)
  const size = graph.graph() as { width: number; height: number }
  const width = Math.max(size.width + PAD * 2, 640)
  const { canvas, draw } = sheet(width, 70 + size.height + 28 + notes.length * 17 + 14)
  draw.fillStyle = COLOR.text
  draw.font = font(24, 600)
  draw.fillText(fit(draw, title, width - PAD * 2), PAD, 38)
  const [left, top] = [(width - size.width) / 2, 70]
  type Place = Point & { width: number; height: number }
  const place = (id: string) => graph.node(id) as Place
  const between = new Map(
    edges.map((edge) => [
      keyOf(edge),
      (graph.edge(...endsOf(edge), keyOf(edge)).points as Point[]).slice(1, -1),
    ]),
  )
  const leaves = new Map<string, number>(),
    enters = new Map<string, number>()
  for (const { id } of nodes) {
    const { x, width } = place(id)
    const ends = (mine: Edge[], at: -1 | 0) =>
      mine.map((edge) => ({ key: keyOf(edge), toward: between.get(keyOf(edge))!.at(at)?.x ?? x }))
    // An item's arrows all come out of its middle.
    const wide = cards.has(id) ? width : 0
    for (const [key, at] of spread(
      ends(
        edges.filter((edge) => endsOf(edge)[0] === id),
        0,
      ),
      x,
      wide,
    ))
      leaves.set(key, at)
    for (const [key, at] of spread(
      ends(
        edges.filter((edge) => endsOf(edge)[1] === id),
        -1,
      ),
      x,
      wide,
    ))
      enters.set(key, at)
  }
  for (const edge of edges) {
    const key = keyOf(edge)
    const [upper, lower] = endsOf(edge)
    const [from, to, points] = [place(upper), place(lower), between.get(key)!]
    const all = [
      { x: leaves.get(key)!, y: from.y + from.height / 2 },
      ...points,
      { x: enters.get(key)!, y: to.y - to.height / 2 },
    ]
    const moved = all.map(({ x, y }) => ({ x: x + left, y: y + top }))
    drawArrow(draw, edge.back ? moved.toReversed() : moved, !!edge.back)
  }
  for (const edge of edges) {
    const { carries } = edge
    const {
      x,
      y,
      width: wide,
    } = graph.edge(...endsOf(edge), keyOf(edge)) as { x: number; y: number; width: number }
    if (carries) drawLabel(draw, x + left, y + top, wide, carries, look)
  }
  for (const node of nodes) {
    const { x, y } = place(node.id)
    if ('step' in node)
      drawCard(
        draw,
        x + left - cards.get(node.id)!.width / 2,
        y + top - cards.get(node.id)!.height / 2,
        cards.get(node.id)!,
        look,
      )
    else {
      drawCell(
        draw,
        x + left - CELL / 2,
        y + top - CELL_HEIGHT / 2,
        { item: node.cell.item, amount: hourly(node.cell) },
        look,
      )
      if (node.id !== 'end') continue
      draw.strokeStyle = COLOR.accent
      draw.lineWidth = 2
      draw.beginPath()
      draw.roundRect(x + left - SLOT / 2, y + top - CELL_HEIGHT / 2, SLOT, SLOT, 5)
      draw.stroke()
    }
  }
  draw.fillStyle = COLOR.dim
  draw.font = font(13)
  notes.forEach((note, i) =>
    draw.fillText(
      fit(draw, note, width - PAD * 2),
      PAD,
      canvas.height - 14 - (notes.length - i) * 17 + 8,
    ),
  )
  return canvas
}
