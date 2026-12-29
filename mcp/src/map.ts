// Maps, from the tiles JourneyMap has already drawn. Only ground the player has seen is on them.
import {
  type Canvas,
  createCanvas,
  type Image,
  loadImage,
  type SKRSContext2D,
} from '@napi-rs/canvas'
import { readdir, stat } from 'node:fs/promises'
import { basename, join } from 'node:path'
import type { Where } from './mobs.js'
import { ownWorld } from './config.js'
import { COLOR, fit, font, sheet } from './pictures.js'

/** A tile is this many blocks and pixels wide. */
const TILE = 512
const EDGE = 1400
/** The folders JourneyMap has for a dimension. The numbers are slices of 16 blocks. */
const LAYER = /^(day|night|topo|\d+)$/
/** The width of the list beside a map. */
const LIST = 270

export type Mark = {
  x: number
  z: number
  label?: string
  color: string
  icon?: Image
  /** Puts the icon on a plate, so it stands out. For places, where a machine's icon stands for its block. */ plate?: boolean
  faded?: boolean
  radius?: number
  /** Only the label, right on the spot. Without a size, it's left out when another is there. */ plain?: boolean
  /** Drawn larger, with an edge in its color. */ size?: Size
  number?: number
  /** The icon is a fluid's, which fills its whole square. */ fluid?: boolean
  shape?: 'diamond' | 'skull'
  /** The icon is a mob's face. */ mob?: boolean
  /** For mobs that are placed by themselves. One underground is darker, and they move apart when they'd cover each other. */ where?:
    | 'anywhere'
    | Where
  /** How many it stands for. */ count?: number
  /** The label's color, when it isn't the mark's. */ ink?: string
}
/** From one block to another, both included. */
export type Zone = { from: Spot; to: Spot; color: string; label?: string }
/** Goes from place to place, with an arrow to each. */
export type Route = { through: Spot[]; color: string; arrows: boolean; label?: string }
type Spot = [x: number, z: number]
/** In pixels. `name` is for a label that stands alone. */
const SIZES = {
  small: { plate: 34, dot: 6, text: 14, name: 18 },
  normal: { plate: 50, dot: 9, text: 17, name: 26 },
  big: { plate: 72, dot: 14, text: 22, name: 42 },
}
export type Size = keyof typeof SIZES
const PALETTE = {
  red: '#ff6b5e',
  orange: '#ffa24a',
  yellow: '#ffcf5c',
  green: '#6fcf7c',
  blue: '#7cc4ff',
  purple: '#c79bff',
  pink: '#ff9bd2',
  white: '#eceef2',
  gray: '#a3a9b6',
}
export const COLORS = Object.keys(PALETTE)
/** A color by its name, or as #rrggbb. */
export const colorOf = (text: string): string =>
  PALETTE[text.toLowerCase() as keyof typeof PALETTE] ?? text.toLowerCase()
const DARK = '#101216'

export type Area = { x: number; z: number; width: number; height: number }

const entries = (dir: string) => readdir(dir).catch(() => [] as string[])

/**
 * JourneyMap's folder for the world. A server's is named after the ID that JourneyMapServer gives the world, and a
 * singleplayer one after the world's own folder.
 */
export async function mapFolder(
  clientDir: string,
  serverDir: string,
  world: string,
): Promise<string> {
  const own = ownWorld(world)
  if (own) {
    const folder = join(clientDir, 'journeymap', 'data', 'sp', own.trim())
    if (!(await entries(folder)).length)
      throw new Error(`JourneyMap has no map of this world yet in ${folder}`)
    return folder
  }
  const all = join(clientDir, 'journeymap', 'data', 'mp')
  const folders = await entries(all)
  if (!folders.length) throw new Error(`JourneyMap has no maps in ${all}`)
  const id = (
    (await Bun.file(join(serverDir, 'config/JourneyMapServer', `${basename(world)}.cfg`))
      .json()
      .catch(() => ({}))) as { WorldID?: string }
  ).WorldID
  const ours = id && folders.find((name) => name.endsWith(`_${id.replaceAll('-', '~')}`))
  if (ours) return join(all, ours)
  if (id) throw new Error(`JourneyMap has no map of this world yet (ID ${id}) in ${all}`)
  // Without an ID, the map drawn to last is the best guess.
  const dated = await Promise.all(
    folders.map(async (name) => ({ name, at: (await stat(join(all, name))).mtimeMs })),
  )
  return join(all, dated.sort((a, b) => b.at - a.at)[0]!.name)
}

/** The tiles there are for a dimension, as `x,z`. */
export async function tiles(
  folder: string,
  dimension: number,
  layer: string,
): Promise<Set<string>> {
  const files = await entries(join(folder, `DIM${dimension}`, layer))
  return new Set(files.flatMap((name) => name.match(/^(-?\d+,-?\d+)\.png$/)?.[1] ?? []))
}

/** The chunks the player's map has something of, on any layer. By tile, with a 1 for each chunk in rows from the north. */
export async function mappedChunks(
  folder: string,
  dimension: number,
): Promise<Map<string, Uint8Array>> {
  const out = new Map<string, Uint8Array>()
  const layers = (await entries(join(folder, `DIM${dimension}`))).filter((name) => LAYER.test(name))
  // What's mapped from above is nearly all of it, so the caves often have nothing to add.
  for (const layer of layers.sort((a, b) => Number(/^\d/.test(a)) - Number(/^\d/.test(b)))) {
    for (const tile of await tiles(folder, dimension, layer)) {
      const chunks = out.get(tile) ?? new Uint8Array(32 * 32)
      out.set(tile, chunks)
      if (!chunks.includes(0)) continue
      const draw = createCanvas(TILE, TILE).getContext('2d')
      draw.drawImage(await loadImage(join(folder, `DIM${dimension}`, layer, `${tile}.png`)), 0, 0)
      const { data } = draw.getImageData(0, 0, TILE, TILE)
      for (let z = 1; z < TILE; z += 3)
        for (let x = 1; x < TILE; x += 3)
          if (data[(z * TILE + x) * 4 + 3]) chunks[(z >> 4) * 32 + (x >> 4)] = 1
    }
  }
  return out
}

/** The area around some points, with room for labels. */
export function around(
  points: { x: number; z: number; radius?: number }[],
  margin = 96,
  least = 256,
): Area {
  const span = (axis: 'x' | 'z'): [number, number] => {
    const low = Math.min(...points.map((point) => point[axis] - (point.radius ?? 0))) - margin
    const high = Math.max(...points.map((point) => point[axis] + (point.radius ?? 0))) + margin
    const short = Math.max(0, least - (high - low)) / 2
    return [Math.floor(low - short), Math.ceil(high + short)]
  }
  const [[x, right], [z, bottom]] = [span('x'), span('z')]
  return { x, z, width: right - x, height: bottom - z }
}

/** A round distance between grid lines that leaves 4 to 10 of them. */
export function gridStep(blocks: number): number {
  for (const step of [8, 16, 32, 64, 128, 256, 512, 1024, 2048])
    if (blocks / step <= 10) return step
  return 4096
}

/** Colors over the map, by tile, and what each of them is. */
export type Cover = { tiles: Map<string, Canvas>; list: { color: string; label: string }[] }

type Box = { x: number; y: number; width: number; height: number }
const overlap = (a: Box, b: Box) =>
  a.x < b.x + b.width && b.x < a.x + a.width && a.y < b.y + b.height && b.y < a.y + a.height

/** How much of a box is over others. */
const covered = (box: Box, others: Box[]) =>
  others.reduce(
    (sum, other) =>
      sum +
      Math.max(0, Math.min(box.x + box.width, other.x + other.width) - Math.max(box.x, other.x)) *
        Math.max(
          0,
          Math.min(box.y + box.height, other.y + other.height) - Math.max(box.y, other.y),
        ),
    0,
  )

/** The same spot when it's free, or else the closest free one around it. Without any, it stays. */
function apart(spot: Spot, half: number, taken: Box[]): Spot {
  const isFree = ([x, y]: Spot) => {
    const box = { x: x - half, y: y - half, width: half * 2, height: half * 2 }
    return !taken.some((other) => overlap(box, other))
  }
  if (isFree(spot)) return spot
  for (let away = half; away <= half * 6; away += half / 2)
    for (let turn = 0; turn < 16; turn++) {
      const to: Spot = [
        spot[0] + Math.cos((turn * Math.PI) / 8) * away,
        spot[1] + Math.sin((turn * Math.PI) / 8) * away,
      ]
      if (isFree(to)) return to
    }
  return spot
}

/** From where something is to where it's drawn. */
function leader(draw: SKRSContext2D, from: Spot, to: Spot, color: string) {
  for (const [shade, thick, dot] of [
    [DARK, 5, 5],
    [color, 2, 3.5],
  ] as const) {
    draw.strokeStyle = draw.fillStyle = shade
    draw.lineWidth = thick
    draw.beginPath()
    draw.moveTo(...from)
    draw.lineTo(...to)
    draw.stroke()
    draw.beginPath()
    draw.arc(...from, dot, 0, Math.PI * 2)
    draw.fill()
  }
}

/** The color an ore's icon has most of besides stone, or undefined when that's gray too. Several look alike at this size. */
export function tint(icon: Image): string | undefined {
  const draw = createCanvas(16, 16).getContext('2d')
  draw.drawImage(icon, 0, 0, 16, 16)
  const { data } = draw.getImageData(0, 0, 16, 16)
  // By hue, since copper's orange and green would make brown together.
  const hues = Array.from({ length: 6 }, () => ({ weight: 0, sum: [0, 0, 0] }))
  let seen = 0
  for (let i = 0; i < data.length; i += 4) {
    if (data[i + 3]! < 128) continue
    seen++
    const pixel = [data[i]!, data[i + 1]!, data[i + 2]!]
    const [r, g, b] = pixel as [number, number, number]
    const most = Math.max(...pixel)
    const range = most - Math.min(...pixel)
    if (!range) continue
    const hue =
      most === r ? (g - b) / range : most === g ? 2 + (b - r) / range : 4 + (r - g) / range
    const group = hues[Math.floor(hue + 6) % 6]!
    group.weight += range ** 2
    pixel.forEach((value, at) => (group.sum[at]! += value * range ** 2))
  }
  const { weight, sum } = hues.reduce((a, b) => (b.weight > a.weight ? b : a))
  return weight / Math.max(1, seen) < 200
    ? undefined
    : `rgb(${sum.map((value) => Math.round(value / weight)).join(',')})`
}

/** How many pixels a block gets, before the zoom. */
export const scaleOf = ({ width, height }: Area, zoom = 1): number => {
  const exact = EDGE / Math.max(width, height)
  // Zoomed, the picture stays as large, and all that's written and marked on the map gets larger.
  return (exact >= 1 ? Math.floor(exact) : exact) / zoom
}

const sizeOf = (mark: Mark) => SIZES[mark.size ?? 'normal']
/** From the middle of a mark to where something else can start. */
const reach = (mark: Mark) =>
  mark.plain
    ? 0
    : mark.icon || mark.shape === 'skull'
      ? sizeOf(mark).plate / 2
      : sizeOf(mark).dot + 3

function drop(draw: SKRSContext2D, x: number, y: number, size: number) {
  draw.beginPath()
  draw.moveTo(x, y - size / 2)
  draw.bezierCurveTo(
    x + size * 0.12,
    y - size * 0.25,
    x + size * 0.38,
    y - size * 0.05,
    x + size * 0.38,
    y + size * 0.14,
  )
  draw.arc(x, y + size * 0.12, size * 0.38, 0, Math.PI)
  draw.bezierCurveTo(
    x - size * 0.38,
    y - size * 0.05,
    x - size * 0.12,
    y - size * 0.25,
    x,
    y - size / 2,
  )
  draw.closePath()
}

function skull(draw: SKRSContext2D, x: number, y: number, size: number, color: string) {
  draw.fillStyle = color
  draw.strokeStyle = DARK
  draw.lineWidth = 3
  draw.beginPath()
  draw.roundRect(x - size * 0.25, y + size * 0.1, size * 0.5, size * 0.35, size * 0.08)
  draw.stroke()
  draw.fill()
  draw.beginPath()
  draw.arc(x, y - size * 0.08, size * 0.4, 0, Math.PI * 2)
  draw.stroke()
  draw.fill()
  draw.fillRect(x - size * 0.22, y + size * 0.12, size * 0.44, size * 0.2)
  draw.fillStyle = DARK
  for (const side of [-1, 1]) {
    draw.beginPath()
    draw.arc(x + side * size * 0.16, y - size * 0.05, size * 0.11, 0, Math.PI * 2)
    draw.fill()
    draw.fillRect(x + side * size * 0.09 - 1, y + size * 0.3, 2, size * 0.14)
  }
}

/** Over a mob that has one. */
function roof(draw: SKRSContext2D, x: number, y: number, size: number, color: string) {
  for (const [shade, thick] of [
    [DARK, 8],
    [color, 4],
  ] as const) {
    draw.strokeStyle = shade
    draw.lineWidth = thick
    draw.lineJoin = 'round'
    draw.beginPath()
    draw.moveTo(x - size * 0.6, y + 1)
    draw.lineTo(x, y - size * 0.32)
    draw.lineTo(x + size * 0.6, y + 1)
    draw.stroke()
    draw.lineJoin = 'miter'
  }
}

/** How many there are, on the bottom right corner. */
function tally(draw: SKRSContext2D, x: number, y: number, { count, where }: Mark) {
  draw.font = font(13, 600)
  const text = String(count)
  const wide = Math.max(17, draw.measureText(text).width + 8)
  draw.fillStyle = where === 'underground' ? COLOR.dim : COLOR.text
  draw.strokeStyle = DARK
  draw.lineWidth = 3
  draw.beginPath()
  draw.roundRect(x - wide + 5, y - 11, wide, 17, 6)
  draw.stroke()
  draw.fill()
  draw.fillStyle = DARK
  draw.textAlign = 'center'
  draw.fillText(text, x + 5 - wide / 2, y - 2)
  draw.textAlign = 'left'
}

/** One of the marks with a size, all but its label. */
function stamp(draw: SKRSContext2D, x: number, y: number, mark: Mark) {
  const { plate, dot } = sizeOf(mark)
  if (mark.shape === 'skull') skull(draw, x, y, plate * 0.7, mark.color)
  else if (mark.icon) {
    const deep = mark.where === 'underground'
    const color = !mark.fluid && !mark.mob && tint(mark.icon)
    draw.fillStyle = deep ? '#14161b' : mark.where ? '#dfe3ea' : '#4a5160'
    draw.strokeStyle = DARK
    draw.lineWidth = 8
    draw.beginPath()
    draw.roundRect(x - plate / 2, y - plate / 2, plate, plate, plate / 6)
    draw.stroke()
    draw.fill()
    if (color) {
      draw.globalAlpha = 0.6
      draw.fillStyle = color
      draw.fill()
      draw.globalAlpha = 1
    }
    draw.strokeStyle = mark.color
    draw.lineWidth = deep ? 2 : 4
    if (deep) draw.setLineDash([4, 3])
    draw.stroke()
    draw.setLineDash([])
    const side = plate * (mark.mob ? 0.76 : 0.84)
    // Faces are 16 pixels wide, and not all of them are square.
    draw.imageSmoothingEnabled = !mark.mob
    const most = Math.max(mark.icon.width, mark.icon.height)
    const [wide, tall] = mark.mob
      ? [(side * mark.icon.width) / most, (side * mark.icon.height) / most]
      : [side, side]
    draw.save()
    if (deep) draw.globalAlpha = 0.55
    if (mark.fluid) {
      drop(draw, x, y, side)
      draw.strokeStyle = 'rgba(255,255,255,0.75)'
      draw.lineWidth = 3
      draw.stroke()
      draw.clip()
    }
    draw.drawImage(mark.icon, x - wide / 2, y - tall / 2, wide, tall)
    draw.restore()
  } else {
    const deep = mark.where === 'underground'
    draw.fillStyle = deep ? '#14161b' : mark.color
    draw.strokeStyle = deep ? mark.color : DARK
    draw.lineWidth = 4
    draw.beginPath()
    if (mark.shape === 'diamond')
      for (const [dx, dy] of [
        [0, -1.3],
        [1.3, 0],
        [0, 1.3],
        [-1.3, 0],
      ] as const)
        draw.lineTo(x + dx * dot, y + dy * dot)
    else draw.arc(x, y, mark.number === undefined ? dot : Math.max(dot, 13), 0, Math.PI * 2)
    draw.closePath()
    draw.stroke()
    draw.fill()
  }
  if (mark.where === 'roof') {
    const half = reach(mark)
    roof(draw, x, y - half, half * 2, mark.color)
  }
  if ((mark.count ?? 1) > 1) tally(draw, x + reach(mark), y + reach(mark), mark)
  if (mark.number === undefined) return
  const [cx, cy] = mark.icon ? [x - plate / 2, y - plate / 2] : [x, y]
  if (mark.icon) {
    draw.fillStyle = mark.color
    draw.strokeStyle = DARK
    draw.lineWidth = 3
    draw.beginPath()
    draw.arc(cx, cy, 14, 0, Math.PI * 2)
    draw.stroke()
    draw.fill()
  }
  draw.fillStyle = DARK
  draw.font = font(17, 600)
  draw.textAlign = 'center'
  draw.fillText(String(mark.number), cx, cy + 1)
  draw.textAlign = 'left'
}

/** An arrow, or a plain line, with a dark edge so that it shows on snow too. */
function arrow(draw: SKRSContext2D, [x1, y1]: Spot, [x2, y2]: Spot, color: string, head: boolean) {
  const angle = Math.atan2(y2 - y1, x2 - x1)
  const along = (by: number, turn = 0): Spot => [
    x2 - Math.cos(angle + turn) * by,
    y2 - Math.sin(angle + turn) * by,
  ]
  draw.lineCap = 'round'
  draw.lineJoin = 'round'
  for (const [shade, more] of [
    [DARK, 5],
    [color, 0],
  ] as const) {
    draw.strokeStyle = draw.fillStyle = shade
    draw.lineWidth = 5 + more
    draw.beginPath()
    draw.moveTo(x1, y1)
    draw.lineTo(...(head ? along(14) : along(0)))
    draw.stroke()
    if (!head) continue
    draw.lineWidth = 1 + more
    draw.beginPath()
    draw.moveTo(x2, y2)
    draw.lineTo(...along(20, 0.5))
    draw.lineTo(...along(20, -0.5))
    draw.closePath()
    draw.stroke()
    draw.fill()
  }
  draw.lineCap = 'butt'
  draw.lineJoin = 'miter'
}

export async function drawMap(options: {
  folder: string
  dimension: number
  layer: string
  area: Area
  marks: Mark[]
  title: string
  cover?: Cover
  zones?: Zone[]
  lines?: Route[]
  zoom?: number
}): Promise<{ canvas: Canvas; mapped: number }> {
  const {
    folder,
    dimension,
    layer,
    area,
    marks,
    title,
    cover,
    zones = [],
    lines: routes = [],
    zoom = 1,
  } = options
  const longest = Math.max(area.width, area.height)
  if (longest > 16384) throw new Error(`That's ${longest} blocks across, and a map can show 16384`)
  const scale = scaleOf(area, zoom)
  const [left, top] = [64, 56]
  const [width, height] = [area.width * scale, area.height * scale]
  const legend = (
    [
      ['surface', 'on the surface'],
      ['roof', 'under a roof'],
      ['underground', 'underground'],
    ] as const
  ).filter(([where]) => marks.some((mark) => mark.where === where))
  const { canvas, draw } = sheet(
    (left + width + 16 + (cover ? LIST : 0)) * zoom,
    (top + height + 36 + (legend.length ? 30 : 0)) * zoom,
  )
  draw.scale(zoom, zoom)
  const at = (x: number, z: number): [number, number] => [
    left + (x - area.x) * scale,
    top + (z - area.z) * scale,
  ]

  draw.fillStyle = COLOR.text
  draw.font = font(20, 600)
  draw.fillText(title, left, 28)

  draw.save()
  draw.beginPath()
  draw.rect(left, top, width, height)
  draw.clip()
  // Hatching under the tiles shows through where nothing is mapped.
  draw.fillStyle = '#1d2027'
  draw.fillRect(left, top, width, height)
  draw.strokeStyle = '#343945'
  draw.lineWidth = 2
  draw.beginPath()
  for (let i = -height; i < width; i += 14) {
    draw.moveTo(left + i, top + height)
    draw.lineTo(left + i + height, top)
  }
  draw.stroke()

  const have = await tiles(folder, dimension, layer)
  draw.imageSmoothingEnabled = longest > EDGE
  draw.imageSmoothingQuality = 'high'
  let mapped = 0
  for (let tx = Math.floor(area.x / TILE); tx * TILE < area.x + area.width; tx++) {
    for (let tz = Math.floor(area.z / TILE); tz * TILE < area.z + area.height; tz++) {
      const name = `${tx},${tz}`
      const over = cover?.tiles.get(name)
      if (!have.has(name) && !over) continue
      const [x, y] = at(tx * TILE, tz * TILE)
      if (have.has(name))
        draw.drawImage(
          await loadImage(join(folder, `DIM${dimension}`, layer, `${name}.png`)),
          x,
          y,
          TILE * scale,
          TILE * scale,
        )
      if (over) {
        draw.globalAlpha = 0.68
        draw.drawImage(over, x, y, TILE * scale, TILE * scale)
        draw.globalAlpha = 1
      }
      mapped++
    }
  }

  const step = gridStep(longest)
  draw.font = font(13)
  draw.lineWidth = 1
  draw.strokeStyle = 'rgba(255,255,255,0.16)'
  const lines = (from: number, size: number) =>
    Array.from(
      { length: Math.ceil(size / step) + 1 },
      (_, i) => (Math.ceil(from / step) + i) * step,
    ).filter((line) => line <= from + size)
  draw.beginPath()
  for (const x of lines(area.x, area.width)) {
    draw.moveTo(Math.round(at(x, 0)[0]) + 0.5, top)
    draw.lineTo(Math.round(at(x, 0)[0]) + 0.5, top + height)
  }
  for (const z of lines(area.z, area.height)) {
    draw.moveTo(left, Math.round(at(0, z)[1]) + 0.5)
    draw.lineTo(left + width, Math.round(at(0, z)[1]) + 0.5)
  }
  draw.stroke()

  const taken: Box[] = []
  /** The arrows. A name can go over one when there's nowhere else. */
  const under: Box[] = []
  const labels: { text: string; color: string; size: number; spots: { x: number; y: number }[] }[] =
    []
  for (const { from, to, color, label } of zones) {
    const [x, y] = at(Math.min(from[0], to[0]), Math.min(from[1], to[1]))
    const [wide, tall] = [
      (Math.abs(from[0] - to[0]) + 1) * scale,
      (Math.abs(from[1] - to[1]) + 1) * scale,
    ]
    draw.globalAlpha = 0.25
    draw.fillStyle = color
    draw.fillRect(x, y, wide, tall)
    draw.globalAlpha = 1
    for (const [shade, thick] of [
      [DARK, 6],
      [color, 3],
    ] as const) {
      draw.strokeStyle = shade
      draw.lineWidth = thick
      draw.setLineDash([12, 8])
      draw.strokeRect(x, y, wide, tall)
    }
    draw.setLineDash([])
    if (label)
      labels.push({
        text: label,
        color,
        size: 17,
        spots: [
          { x, y: y - 34 },
          { x, y: y + tall + 6 },
          { x: x + wide + 6, y },
          { x: x + 6, y: y + 6 },
        ],
      })
  }
  for (const { through, color, arrows, label } of routes) {
    // It stops short of a mark that it goes to.
    const gap = ([x, z]: Spot) =>
      Math.max(
        0,
        ...marks
          .filter((mark) => mark.size && Math.abs(mark.x - x) <= 1 && Math.abs(mark.z - z) <= 1)
          .map((mark) => reach(mark) + 10),
      )
    through.slice(1).forEach((to, i) => {
      const from = through[i]!
      const [[x1, y1], [x2, y2]] = [at(from[0] + 0.5, from[1] + 0.5), at(to[0] + 0.5, to[1] + 0.5)]
      const [length, before, after] = [Math.hypot(x2 - x1, y2 - y1), gap(from), gap(to)]
      if (length < before + after + 24) return
      const on = (by: number): Spot => [
        x1 + ((x2 - x1) * by) / length,
        y1 + ((y2 - y1) * by) / length,
      ]
      arrow(draw, on(before), on(length - after), color, arrows)
      for (let by = before; by < length - after; by += 12)
        under.push({ x: on(by)[0] - 5, y: on(by)[1] - 5, width: 10, height: 10 })
      const [x, y] = on(length / 2)
      if (label && i === Math.floor((through.length - 2) / 2))
        labels.push({
          text: label,
          color,
          size: 15,
          spots: [
            { x: x + 12, y: y - 30 },
            { x: x + 12, y: y + 8 },
            { x: x - 60, y: y - 34 },
          ],
        })
    })
  }
  // Ore veins are 48 blocks apart, so these only touch on very wide maps.
  const plate = Math.min(36, Math.max(16, 36 * scale))
  const inside = marks.filter(
    (mark) =>
      mark.x >= area.x &&
      mark.x < area.x + area.width &&
      mark.z >= area.z &&
      mark.z < area.z + area.height,
  )
  const spotOf = new Map<Mark, Spot>()
  const middle = (mark: Mark): Spot => spotOf.get(mark) ?? at(mark.x + 0.5, mark.z + 0.5)
  const take = (mark: Mark) => {
    const [x, y] = middle(mark)
    const half = mark.size ? reach(mark) + 3 : 9
    // The number sticks out at the top left.
    const more = mark.number ? 12 : 0
    taken.push({
      x: x - half - more,
      y: y - half - more,
      width: half * 2 + more,
      height: half * 2 + more,
    })
  }
  const isDot = (mark: Mark) => !mark.radius && !mark.icon
  for (const mark of inside)
    if (!mark.plain && !mark.where && (mark.size || isDot(mark))) take(mark)
  // The mobs go around everything else, and their lines go under every icon.
  const mobs = inside.filter((mark) => mark.where)
  for (const mark of mobs) {
    const from = middle(mark)
    const to = apart(from, reach(mark) + 4, taken)
    spotOf.set(mark, to)
    take(mark)
    if (from !== to) leader(draw, from, to, mark.color)
  }
  for (const mark of [...inside.filter((mark) => !mark.where), ...mobs]) {
    const [x, y] = middle(mark)
    if (mark.plain) continue
    if (mark.size) {
      stamp(draw, x, y, mark)
      continue
    }
    if (mark.radius) {
      const side = (mark.radius * 2 + 1) * scale
      draw.strokeStyle = mark.color
      draw.lineWidth = 2
      draw.setLineDash([8, 6])
      draw.strokeRect(x - side / 2, y - side / 2, side, side)
      draw.setLineDash([])
      continue
    }
    if (mark.icon) {
      const side = mark.plate ? plate * 0.8 : Math.max(18, scale)
      draw.imageSmoothingEnabled = true
      draw.globalAlpha = mark.faded ? 0.4 : 1
      if (mark.plate) {
        draw.fillStyle = '#6b7386'
        draw.strokeStyle = '#101216'
        draw.lineWidth = 3
        draw.beginPath()
        draw.roundRect(x - plate / 2, y - plate / 2, plate, plate, plate / 6)
        draw.stroke()
        draw.fill()
      }
      draw.drawImage(mark.icon, x - side / 2, y - side / 2, side, side)
      draw.globalAlpha = 1
      continue
    }
    draw.fillStyle = mark.color
    draw.strokeStyle = '#101216'
    draw.lineWidth = 3
    draw.beginPath()
    draw.arc(x, y, mark.label ? 8 : 4, 0, Math.PI * 2)
    draw.stroke()
    draw.fill()
  }
  /** Where a label of this size goes, moved to stay on the map. */
  const place = (
    text: string,
    size: number,
    spots: { x: number; y: number }[],
    must = true,
  ): Box | undefined => {
    draw.font = font(size, 600)
    const box = { width: draw.measureText(text).width + 14, height: size + 9 }
    const all = spots.map(({ x, y }) => ({
      ...box,
      x: Math.min(Math.max(x, left + 4), left + width - box.width - 4),
      y: Math.min(Math.max(y, top + 4), top + height - box.height - 4),
    }))
    const free = all.filter((each) => !taken.some((other) => overlap(each, other)))
    const spot =
      free.find((each) => !under.some((other) => overlap(each, other))) ??
      free[0] ??
      // Partly over something, and still next to what it names.
      (must ? all.toSorted((a, b) => covered(a, taken) - covered(b, taken))[0] : undefined)
    if (spot) taken.push(spot)
    return spot
  }
  const write = (text: string, color: string, spot: Box) => {
    draw.fillStyle = 'rgba(16,18,22,0.86)'
    draw.beginPath()
    draw.roundRect(spot.x, spot.y, spot.width, spot.height, 5)
    draw.fill()
    draw.fillStyle = color
    draw.fillText(text, spot.x + 7, spot.y + spot.height / 2 + 0.5)
  }
  // The large names of areas are where they are, and the rest goes around them.
  for (const mark of inside) {
    if (!mark.plain || !mark.size || !mark.label) continue
    const size = sizeOf(mark).name
    draw.font = font(size, 600)
    const wide = draw.measureText(mark.label).width
    const [x, y] = at(mark.x + 0.5, mark.z + 0.5)
    const from = Math.min(Math.max(x - wide / 2, left + 8), left + width - wide - 8)
    draw.lineJoin = 'round'
    draw.lineWidth = size / 4
    draw.strokeStyle = 'rgba(16,18,22,0.9)'
    draw.strokeText(mark.label, from, y)
    draw.fillStyle = mark.color
    draw.fillText(mark.label, from, y)
    draw.lineJoin = 'miter'
    taken.push({ x: from, y: y - size / 2, width: wide, height: size })
  }
  for (const mark of inside) {
    if (!mark.label || (mark.plain && mark.size)) continue
    const [x, y] = middle(mark)
    const size = mark.size ? sizeOf(mark).text : 15
    const tall = size + 9
    draw.font = font(size, 600)
    const wide = draw.measureText(mark.label).width + 14
    const off = mark.radius
      ? mark.radius * scale + 16
      : (mark.size ? reach(mark) : mark.plate ? plate / 2 : 8) + 6
    const spot = place(
      mark.label,
      size,
      mark.plain
        ? [{ x: x - wide / 2, y: y - tall / 2 }]
        : [
            ...(mark.radius
              ? []
              : [
                  { x: x + off, y: y - tall / 2 },
                  { x: x - off - wide, y: y - tall / 2 },
                ]),
            { x: x - wide / 2, y: y - off - tall },
            { x: x - wide / 2, y: y + off },
            // Still at its side, only higher or lower.
            ...[0.5, -0.5, 1, -1].flatMap((down) => [
              { x: x + off, y: y - tall / 2 + down * (off + tall / 2) },
              { x: x - off - wide, y: y - tall / 2 + down * (off + tall / 2) },
            ]),
          ],
      !mark.plain,
    )
    if (spot) write(mark.label, mark.ink ?? mark.color, spot)
  }
  for (const { text, color, size, spots } of labels) write(text, color, place(text, size, spots)!)
  draw.restore()

  draw.fillStyle = COLOR.dim
  draw.font = font(13)
  draw.textAlign = 'center'
  let last = -Infinity
  for (const x of lines(area.x, area.width)) {
    const place = at(x, 0)[0]
    if (place - last < 56) continue
    last = place
    draw.fillText(String(x), Math.max(place, left + 10), top + height + 16)
  }
  draw.textAlign = 'right'
  for (const z of lines(area.z, area.height)) draw.fillText(String(z), left - 8, at(0, z)[1])
  draw.fillText('x across, z down, north is up', left + width, 28)
  draw.textAlign = 'left'
  legend.reduce((x, [where, text]) => {
    const y = top + height + 46
    stamp(draw, x + 9, y, { x: 0, z: 0, color: COLOR.dim, size: 'small', where })
    draw.fillStyle = COLOR.dim
    draw.font = font(13)
    draw.fillText(text, x + 24, y)
    return x + draw.measureText(text).width + 52
  }, left)
  const rows = Math.max(1, Math.floor(height / 24))
  const list = cover?.list ?? []
  // The last row says how many didn't fit.
  const fitting = list.length > rows ? list.slice(0, rows - 1) : list
  ;[
    ...fitting,
    ...(list.length > rows
      ? [{ color: '', label: `and ${list.length - fitting.length} more` }]
      : []),
  ].forEach(({ color, label }, i) => {
    const [x, y] = [left + width + 20, top + i * 24 + 12]
    if (color) {
      draw.fillStyle = color
      draw.beginPath()
      draw.roundRect(x, y - 8, 16, 16, 3)
      draw.fill()
    }
    draw.fillStyle = color ? COLOR.text : COLOR.dim
    draw.font = font(14)
    draw.fillText(fit(draw, label, LIST - 50), x + 26, y)
  })
  return { canvas, mapped }
}
