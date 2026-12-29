// JourneyMap's waypoints. It keeps each in a file of its own and writes every change right away, so reading them works
// with the game closed too. Changing them goes through the client, which has them in memory.
import { readdir } from 'node:fs/promises'
import { join } from 'node:path'

export type Waypoint = {
  id: string
  name: string
  /** As JourneyMap keeps it: for the Nether, eight times the real place. */
  kept: [number, number, number]
  color: string
  shown: boolean
  death: boolean
  dimensions: number[]
  /** When it was made, in milliseconds. JourneyMap didn't always write that down. */
  made?: number
}
type Spot = [number, number]
export type Names = (dimension: number) => string

type File = {
  id: string
  name: string
  x: number
  y: number
  z: number
  r: number
  g: number
  b: number
  enable: boolean
  type: string
  dimensions: number[]
  creationTime?: number
}

const NETHER = -1
export const hex = (r: number, g: number, b: number) =>
  `#${[r, g, b].map((each) => each.toString(16).padStart(2, '0')).join('')}`

/** @param folder JourneyMap's folder for the world */
export async function readWaypoints(folder: string): Promise<Waypoint[]> {
  const dir = join(folder, 'waypoints')
  const files = (await readdir(dir).catch(() => [] as string[])).filter((name) =>
    name.endsWith('.json'),
  )
  const read = await Promise.all(
    files.map(
      (name) =>
        Bun.file(join(dir, name))
          .json()
          .catch(() => undefined) as Promise<File | undefined>,
    ),
  )
  return read
    .flatMap((file) =>
      file?.id && Array.isArray(file.dimensions)
        ? [
            {
              id: file.id,
              name: file.name,
              kept: [file.x, file.y, file.z] as [number, number, number],
              color: hex(file.r, file.g, file.b),
              shown: file.enable,
              death: file.type === 'Death',
              dimensions: file.dimensions.toSorted((a, b) => a - b),
              ...(file.creationTime && file.creationTime > 0 && { made: file.creationTime }),
            },
          ]
        : [],
    )
    .sort((a, b) => a.name.localeCompare(b.name) || a.id.localeCompare(b.id))
}

/** Where it is for somebody in that dimension. */
export const placeIn = (
  { kept: [x, y, z] }: Waypoint,
  dimension: number,
): [number, number, number] =>
  dimension === NETHER ? [Math.trunc(x / 8), y, Math.trunc(z / 8)] : [x, y, z]

/** The dimension its place is given for. */
export const mainDimension = ({ dimensions }: Waypoint) =>
  dimensions.includes(0) ? 0 : (dimensions[0] ?? 0)

const inDimensions = ({ dimensions }: Waypoint, names: Names) =>
  dimensions.map((each) => names(each)).join(' and ')

function placeText(point: Waypoint, names: Names): string {
  const main = mainDimension(point)
  const other =
    main !== NETHER && point.dimensions.includes(NETHER)
      ? `, which is ${placeIn(point, NETHER).join(', ')} in ${names(NETHER)}`
      : ''
  return `${placeIn(point, main).join(', ')} in ${names(main)}${other}${point.dimensions.length > 1 ? `. Shows in ${inDimensions(point, names)}` : ''}`
}

export function ago(milliseconds: number): string {
  const minutes = Math.max(0, Math.round(milliseconds / 60_000))
  if (minutes < 60) return `${minutes} min ago`
  if (minutes < 48 * 60) return `${Math.round(minutes / 60)} h ago`
  return `${Math.round(minutes / 1440)} days ago`
}

const line = (point: Waypoint, names: Names) => `${point.name} | ${placeText(point, names)}`

/** The closest first, and then the ones in other dimensions. */
export function waypointsText(
  points: Waypoint[],
  names: Names,
  from: undefined | { dimension: number; at: Spot },
  limit: number,
  now = Date.now(),
): string {
  const away = (point: Waypoint) => {
    if (!from || !point.dimensions.includes(from.dimension)) return undefined
    const [x, , z] = placeIn(point, from.dimension)
    return Math.round(Math.hypot(x - from.at[0], z - from.at[1]))
  }
  const sorted = points
    .map((point) => ({ point, blocks: away(point) }))
    .sort(
      (a, b) =>
        (a.blocks ?? Infinity) - (b.blocks ?? Infinity) ||
        (b.point.made ?? 0) - (a.point.made ?? 0),
    )
  const deaths = points.filter((point) => point.death).length
  return [
    `${points.length} waypoints${deaths ? `, ${deaths} of them death points` : ''}${from ? `. Distances are from ${from.at.join(', ')} in ${names(from.dimension)}` : ''}`,
    ...sorted
      .slice(0, limit)
      .map(({ point, blocks }) =>
        [
          line(point, names),
          ...(blocks === undefined ? [] : [`${blocks} blocks away`]),
          ...(point.death
            ? [`death point${point.made ? `, ${ago(now - point.made)}` : ''}`]
            : [`color ${point.color}`]),
          ...(point.shown ? [] : ['turned off']),
        ].join(' | '),
      ),
    ...(sorted.length > limit ? [`and ${sorted.length - limit} more`] : []),
  ].join('\n')
}

/** The ones that are named. When several share a name, it has to say which, as name@x,y,z. */
export function pick(points: Waypoint[], wanted: string[]): Waypoint[] {
  const out = new Set<Waypoint>()
  for (const text of wanted) {
    const same = (point: Waypoint, name: string) =>
      point.name.toLowerCase() === name.trim().toLowerCase()
    let found = points.filter((point) => same(point, text))
    const [, name, at] = /^(.*)@\s*(-?\d+,\s*-?\d+,\s*-?\d+)$/s.exec(text) ?? []
    if (!found.length && name && at) {
      const place = at.replace(/\s/g, '')
      found = points.filter(
        (point) =>
          same(point, name) &&
          point.dimensions.some((each) => placeIn(point, each).join() === place),
      )
    }
    if (!found.length) {
      const word = (name ?? text).trim().toLowerCase()
      const close = points.filter((point) => point.name.toLowerCase().includes(word)).slice(0, 8)
      throw new Error(
        `There's no waypoint called "${text}".${close.length ? ` Close: ${close.map((point) => point.name).join('; ')}.` : ''} Nothing was changed`,
      )
    }
    if (found.length > 1)
      throw new Error(
        `${found.length} waypoints are called "${text}". Say which: ${found
          .slice(0, 12)
          .map((point) => `${point.name}@${placeIn(point, mainDimension(point)).join(',')}`)
          .join('; ')}. Nothing was changed`,
      )
    out.add(found[0]!)
  }
  return [...out]
}

/** All death points but the newest ones. */
export const oldDeaths = (points: Waypoint[], keep: number): Waypoint[] =>
  points
    .filter((point) => point.death)
    .sort((a, b) => (b.made ?? 0) - (a.made ?? 0))
    .slice(keep)

const MOST = 40

/** For the instructions of the chat. It stays the same until one of these changes, so death points are left out. */
export function placesText(points: Waypoint[]): string {
  const own = points.filter((point) => !point.death)
  if (!own.length)
    return "They have no waypoints of their own. Death points aren't counted: the waypoints tool has those."
  const list = own.slice(0, MOST).map((point) => {
    const main = mainDimension(point)
    return `${point.name} ${placeIn(point, main).join(',')}${main ? `/${main}` : ''}`
  })
  return `${own.length} on JourneyMap, as name x,y,z and /dimension outside the overworld: ${list.join('; ')}${own.length > MOST ? `; and ${own.length - MOST} more` : ''}. Death points and distances are in the waypoints tool.`
}
