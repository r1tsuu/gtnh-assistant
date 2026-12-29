// The mobs around, as the server half tells them apart, and in groups for a map.
import { compass } from './biomes.js'

/** `roof` is for something built or an overhang, at the height of the land around it. */
export type Where = 'roof' | 'surface' | 'underground'
export type Mob = {
  id: number
  /** What the game calls its kind, such as `SpecialMobs.JumpingCreeper`. */
  type: string
  name: string
  /** From a name tag. */
  called?: string
  kind: 'animal' | 'monster' | 'other' | 'villager'
  position: [number, number, number]
  /** Not in a dimension without a sky. */
  where?: Where
  health: number
  maxHealth: number
  baby?: boolean
  tame?: boolean
  owner?: string
  /** The player it's after. */
  hunts?: string
}
export type Mobs = {
  dimension: number
  center: [number, number]
  radius: number
  hasSky: boolean
  /** How many more there are than it lists. */
  left: number
  mobs: Mob[]
}

const ORDER = ['surface', 'roof', 'underground', undefined] as const
const rank = (each: { where?: Where }) => ORDER.indexOf(each.where)
const MOST_KINDS = 50
const MOST_OF_A_KIND = 5

/** Such as `1 surface, 6 underground`, or nothing when there's no telling. */
export const whereCounts = (all: { where?: Where }[]): string =>
  ORDER.flatMap((where) => {
    const count = where ? all.filter((each) => each.where === where).length : 0
    return count ? `${count} ${where === 'roof' ? 'under a roof' : where}` : []
  }).join(', ')

/** Those on the surface first, and otherwise as they were. */
export const surfaceFirst = <T extends { where?: Where }>(all: T[]): T[] =>
  all.toSorted((a, b) => rank(a) - rank(b))

/** Such as `3 Sheep, 1 Creeper`. */
export const mobCounts = (all: Mob[]): string =>
  [...Map.groupBy(all, (mob) => mob.name)]
    .sort(([, a], [, b]) => b.length - a.length)
    .map(([name, list]) => `${list.length} ${name}`)
    .join(', ')

/** The nearest of each kind with their places, but for the ones underground only how many, unless `deep`. */
export function mobsText(
  { center, dimension, hasSky, left, mobs, radius }: Mobs,
  deep: boolean,
): string {
  const lines = [
    `${mobs.length} loaded mobs within ${radius} blocks of ${center.join(', ')} in dimension ${dimension}${mobs.length && hasSky ? `: ${whereCounts(mobs)}` : ''}. Mobs further from every player aren't loaded, and these keep moving.`,
  ]
  if (!hasSky) lines.push("This dimension has no sky, so there's no surface to tell apart.")
  if (left) lines.push(`${left} more are further away and left out. Use a smaller radius.`)
  const kinds = [...Map.groupBy(surfaceFirst(mobs), (mob) => mob.type).values()]
  const shown = kinds.filter((all) => deep || all[0]!.where !== 'underground')
  for (const all of shown.slice(0, MOST_KINDS)) {
    const { kind, name, type } = all[0]!
    const counts = hasSky ? ` (${whereCounts(all)})` : ''
    const some = all.filter((mob) => deep || mob.where !== 'underground')
    const places = some.slice(0, MOST_OF_A_KIND).map((mob) => {
      const [x, , z] = mob.position
      const away = Math.round(Math.hypot(x - center[0], z - center[1]))
      const facts = [
        `id ${mob.id}`,
        ...(deep && mob.where
          ? [whereCounts([mob]).slice(2)]
          : mob.where === 'roof'
            ? ['under a roof']
            : []),
        ...(mob.health < mob.maxHealth
          ? [`health ${Math.round(mob.health * 10) / 10} of ${mob.maxHealth}`]
          : []),
        ...(mob.baby ? ['baby'] : []),
        ...(mob.owner ? [`${mob.owner}'s`] : mob.tame ? ['tame'] : []),
        ...(mob.hunts ? [`is after ${mob.hunts}`] : []),
      ]
      return `${mob.called ? `"${mob.called}" ` : ''}${away} blocks ${compass(center, [x, z])} at ${mob.position.join(', ')} (${facts.join(', ')})`
    })
    lines.push(
      `${all.length} ${name}${counts}, ${kind}${type === name ? '' : `, type ${type}`}: ${places.join('; ')}${some.length > places.length ? `; and ${some.length - places.length} more` : ''}`,
    )
  }
  if (shown.length > MOST_KINDS) lines.push(`and ${shown.length - MOST_KINDS} more kinds`)
  const hidden = kinds.filter((all) => !shown.includes(all)).flat()
  if (hidden.length)
    lines.push(
      `Only underground, which doesn't matter to somebody on the surface: ${mobCounts(hidden)}. Ask with where "underground" for their places.`,
    )
  return lines.join('\n')
}

export type Herd = { x: number; z: number; mobs: Mob[] }

/** The same kind of mob, on the surface or not, within a few blocks of each other. */
export function herds(mobs: Mob[], within: number): Herd[] {
  const out: Herd[] = []
  for (const mob of surfaceFirst(mobs)) {
    const [x, , z] = mob.position
    const near = out.find(
      ({ mobs: [first] }) =>
        first!.type === mob.type &&
        first!.where === mob.where &&
        Math.hypot(first!.position[0] - x, first!.position[2] - z) <= within,
    )
    if (near) near.mobs.push(mob)
    else out.push({ x, z, mobs: [mob] })
  }
  for (const herd of out) {
    const middle = (axis: 0 | 2) =>
      herd.mobs.reduce((sum, { position }) => sum + position[axis], 0) / herd.mobs.length
    ;[herd.x, herd.z] = [middle(0), middle(2)]
  }
  return out
}
