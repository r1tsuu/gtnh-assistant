// The veins as the assistant tells about them: how much is left, what's in the way, and how nice they are to mine.
import type { Half } from './api.js'
import { blockId, blockMeta, type Save } from './save.js'
import {
  type Block,
  chunksAround,
  type FoundVein,
  kindsOf,
  type Material,
  study,
  type Vein,
  type VeinData,
} from './veins.js'

export const COMFORT = ['Easy', 'Okay', 'Rough', 'Slog'] as const
export type Comfort = { label: (typeof COMFORT)[number]; reasons: string[] }
/** A part of what a vein is made of, from 0 to 1. */
export type Part = { name: string; item?: string; share: number }
export type Prospect = Vein & { name: string; icon?: string; comfort?: Comfort; parts: Part[] }

/** From this much on, a vein may as well be marked as depleted. */
export const NEARLY_GONE = 0.9

export class Prospector {
  private readonly blocks = new Map<string, Block | undefined>()
  constructor(
    private readonly client: Half,
    private readonly save: Save,
  ) {}

  /** The veins on the player's map. */
  async data(): Promise<VeinData> {
    const [data, ours] = await Promise.all([
      this.client.call<VeinData>('veins'),
      this.save.prospectingId(),
    ])
    if (ours && data.world && data.world !== ours)
      throw new Error(
        `The player is in another world (${data.world}) than the one in config.json (${ours})`,
      )
    return data
  }

  mark = (veins: FoundVein[], depleted: boolean) =>
    this.client.call<{ changed: number }>('veins/mark', {
      veins: veins.map(({ dimension, chunk }) => [dimension, ...chunk]),
      depleted,
    })

  /** What's left in each of these, from the blocks in the save. One after the other, so that the land of only one is in memory. */
  async study(veins: FoundVein[], { types, materials }: VeinData): Promise<Prospect[]> {
    const [ids, seed] = await Promise.all([this.save.blockIds(), this.save.seed()])
    const key = (block: number) =>
      `${ids.get(blockId(block)) ?? blockId(block)}@${blockMeta(block)}`
    const block = (each: number) => this.blocks.get(key(each))
    const out: Prospect[] = []
    for (const vein of veins) {
      const type = types[vein.type]
      if (!type) continue
      const land = await this.save.land(vein.dimension, ...chunksAround(vein, type))
      const unknown = [...kindsOf(land, vein, type)]
        .map(key)
        .filter((each) => !this.blocks.has(each))
      if (unknown.length) {
        const { blocks } = await this.client.call<{ blocks: Record<string, Block> }>('blocks', {
          blocks: unknown,
        })
        for (const each of unknown) this.blocks.set(each, blocks[each])
      }
      const found = study(vein, type, materials, { land, seed, block, key })
      const icon = materials[type.main]?.item
      const what = (each: number): Block => block(each) ?? { name: key(each), hardness: 1.5 }
      const own = new Set(type.ores.flatMap((ore) => materials[ore]!.blocks))
      const isOre = (each: number) => own.has(key(each))
      const comfort = comfortOf(found, what, isOre)
      out.push({
        ...found,
        name: type.name,
        parts: partsOf(found, what, isOre),
        ...(icon && { icon }),
        ...(comfort && { comfort }),
      })
    }
    return out
  }
}

/** What's in it, the most common first. All of its ore counts as one, and so does everything open. */
export function partsOf(
  { blocks }: Vein,
  what: (block: number) => Block,
  isOre: (block: number) => boolean,
): Part[] {
  const all = [...blocks.values()].reduce((sum, count) => sum + count, 0)
  const parts = new Map<string, Part>()
  for (const [each, count] of blocks) {
    const { name, item, kind } = what(each)
    const part: Part = isOre(each)
      ? { name: "the vein's ore", share: 0 }
      : kind === 'air'
        ? { name: 'air', share: 0 }
        : { name, share: 0, ...(item && { item }) }
    const sum = parts.get(part.name) ?? part
    sum.share += count / all
    parts.set(part.name, sum)
  }
  return [...parts.values()].sort((a, b) => b.share - a.share)
}

/** How a vein is to mine by hand, and why. Undefined when it isn't clear where it is, or there's no ore left. */
export function comfortOf(
  vein: Vein,
  what: (block: number) => Block,
  isOre: (block: number) => boolean,
): Comfort | undefined {
  if (!vein.y || !vein.left) return undefined
  let [all, solid, hardness, spawners] = [0, 0, 0, 0]
  const kinds: Partial<Record<NonNullable<Block['kind']>, number>> = {}
  const fluids = new Set<string>()
  for (const [each, count] of vein.blocks) {
    const block = what(each)
    all += count
    if (block.kind) kinds[block.kind] = (kinds[block.kind] ?? 0) + count
    if (block.kind === 'fluid') fluids.add(block.name)
    if (/spawner/i.test(block.name)) spawners += count
    if (block.kind && ['air', 'lava', 'water', 'fluid'].includes(block.kind)) continue
    solid += count
    // Bedrock and the like can't be dug at all, and ores are about the same everywhere.
    if (!isOre(each)) hardness += count * Math.min(10, Math.max(0, block.hardness))
  }
  const share = (kind: NonNullable<Block['kind']>) => (kinds[kind] ?? 0) / all
  const [rich, hard] = [vein.left / solid, hardness / Math.max(1, solid - vein.left)]
  const reasons: string[] = []
  let points = 0
  const say = (more: number, reason: string) => {
    points += more
    reasons.push(reason)
  }
  const percent = (part: number) => (part < 0.01 ? 'under 1%' : `${Math.round(part * 100)}%`)
  if (rich >= 0.2) say(0, `rich, 1 block in ${Math.round(1 / rich)} is ore`)
  else if (rich < 0.03) say(2, `hardly any ore, 1 block in ${Math.round(1 / rich)}`)
  else if (rich < 0.07) say(1, `thin, 1 block in ${Math.round(1 / rich)} is ore`)
  if (hard >= 2.4) say(2, 'mostly hard rock')
  else if (hard >= 1.9) say(1, 'a good part is hard rock')
  if (share('lava') >= 0.01) say(3, `lava, ${percent(share('lava'))} of it`)
  else if (share('lava') > 0) say(1, 'a little lava')
  if (share('water') >= 0.1) say(2, `under water, ${percent(share('water'))} of it`)
  else if (share('water') >= 0.02) say(1, `water, ${percent(share('water'))} of it`)
  if (share('fluid') > 0.001) say(1, `${[...fluids].join(' and ')} in it`)
  if (share('falling') >= 0.08)
    say(1, `gravel or sand that falls, ${percent(share('falling'))} of it`)
  const { inside } = vein.open
  if (inside >= 0.35) say(1, "mostly open, so there's a lot to climb and mobs can spawn")
  else if (inside >= 0.12) say(1, 'a cave runs through it, so expect mobs')
  else if (inside < 0.02) say(0, 'no caves')
  if (spawners) say(2, `${spawners} mob ${spawners === 1 ? 'spawner' : 'spawners'} in it`)
  if (vein.below >= 60) say(1, `${vein.below} blocks below the surface`)
  else if (vein.below <= 8) say(-1, 'right at the surface')
  return { label: COMFORT[points <= 0 ? 0 : points <= 2 ? 1 : points <= 4 ? 2 : 3], reasons }
}

const round = (part: number) => Math.round(part * 100)

/** In words, since a cave and a quarry can look alike. */
export function minedText([least, most]: [number, number]): string {
  if (most - least >= 0.1) return `${round(least)} to ${round(most)}% mined`
  const middle = (least + most) / 2
  return middle < 0.02
    ? 'hardly touched'
    : middle >= 0.995
      ? 'mined out'
      : `about ${Math.max(1, round(middle))}% mined`
}

/** How much is certainly gone. */
export const isNearlyGone = ({ y, mined }: Vein) => !!y && mined[0] >= NEARLY_GONE

/** What a link in the chat goes to: the middle of the vein. */
export const linkOf = ({ x, z, y, dimension, icon }: Vein & { icon?: string }) =>
  `at:${x},${y ? y[0] + 4 : 64},${z}${dimension ? `/${dimension}` : ''}${icon ? `?icon=${icon}` : ''}`

const oreName = (materials: Record<string, Material>, ore: string) => materials[ore]?.name ?? ore

type Shown = {
  materials: Record<string, Material>
  /** From the player, in blocks. */ far?: number | undefined
  only?: ((ore: string) => boolean) | undefined
}

/** One line about a vein, for a list. */
export function veinLine(vein: Prospect, { materials, far, only }: Shown): string {
  const ores = vein.ores.filter((ore) => ore.left || only?.(ore.material))
  if (vein.seen < 0.05)
    return [
      `[${vein.name}](${linkOf(vein)})`,
      ...(far === undefined ? [] : [`${far} blocks away`]),
      "its land isn't generated yet, so there's nothing to tell",
      `icon ${vein.icon ?? 'none'}`,
    ].join(' | ')
  const mined = vein.y
    ? minedText(vein.mined)
    : vein.left
      ? "can't tell how much is mined"
      : "no ore there now, and can't tell if there was"
  return [
    `[${vein.name}](${linkOf(vein)})`,
    ...(far === undefined ? [] : [`${far} blocks away`]),
    `${vein.left} ore left: ${ores.map((ore) => `${ore.left} ${oreName(materials, ore.material)}`).join(', ') || 'none'}`,
    `${mined}${vein.seen < 0.95 ? `, going by the ${round(vein.seen)}% of it that's generated` : ''}`,
    ...(vein.comfort
      ? [`${vein.comfort.label}: ${vein.comfort.reasons.join('; ') || 'nothing special'}`]
      : []),
    ...(vein.depleted
      ? ['marked as depleted']
      : isNearlyGone(vein)
        ? ['not marked as depleted yet']
        : []),
    `icon ${vein.icon ?? 'none'}`,
  ].join(' | ')
}

/** Everything about one vein. */
export function veinText(vein: Prospect, { materials, far }: Shown, dimension: string): string {
  const { y, sides, open } = vein
  const out = [
    `[${vein.name}](${linkOf(vein)}) in ${dimension}, middle at ${vein.x}, ${vein.z}${far === undefined ? '' : `, ${far} blocks away`}. ${vein.depleted ? 'Marked' : 'Not marked'} as depleted. Icon ${vein.icon ?? 'none'}`,
  ]
  if (vein.seen < 0.05)
    return [...out, "Its land isn't generated yet, so there's nothing to tell"].join('\n')
  if (!y || !sides) {
    out.push(
      vein.left
        ? "What's there doesn't match how the world's seed makes this vein, so there's no telling how much is mined or where exactly it is. Ore of its kinds around there, which may be another vein's:"
        : "There's no ore of its kinds around there. Either it's all mined, or it never had any, such as in the air.",
      ...vein.ores
        .filter((ore) => ore.left)
        .map(
          (ore) =>
            `${oreName(materials, ore.material)} | ${ore.left} | ${materials[ore.material]?.item ?? ''}`,
        ),
    )
    return out.join('\n')
  }
  out.push(
    `x ${sides.x.join(' to ')}, y ${y.join(' to ')}, z ${sides.z.join(' to ')}. ${vein.below < 0 ? 'Its top sticks out of the ground' : `Its top is ${vein.below} blocks below the surface`}`,
    `${vein.left} ore left, ${minedText(vein.mined)}`,
    ...(vein.mined[1] - vein.mined[0] >= 0.1
      ? [
          "That's a range since the ore and the stone around it are both gone in places. It's the low end if that's a cave, and the high end if somebody dug it all out",
        ]
      : []),
    ...(vein.seen < 0.95
      ? [`Only ${round(vein.seen)}% of it is in chunks that are generated. The rest isn't counted`]
      : []),
    '',
    "ore | left | share of what's left | mined | key",
    ...vein.ores.map(
      (ore) =>
        `${oreName(materials, ore.material)} | ${ore.left} | ${vein.left ? round(ore.left / vein.left) : 0}% | ${minedText(ore.mined)} | ${materials[ore.material]?.item ?? ''}`,
    ),
    '',
    "What it's made of now:",
  )
  const shown = vein.parts.filter((part, i) => part.share >= 0.005 && i < 10)
  out.push(
    ...shown.map(
      (part) =>
        `${(part.share * 100).toFixed(1)}% ${part.name}${part.item ? ` (${part.item})` : ''}`,
    ),
  )
  const rest = 1 - shown.reduce((sum, part) => sum + part.share, 0)
  if (rest >= 0.0005)
    out.push(
      `${(rest * 100).toFixed(1)}% other blocks: ${vein.parts
        .filter((part) => !shown.includes(part))
        .slice(0, 8)
        .map((part) => part.name)
        .join(', ')}`,
    )
  const cave =
    open.inside < 0.02
      ? 'No caves in it'
      : open.inside < 0.12
        ? 'It touches a cave or tunnel'
        : open.inside < 0.35
          ? 'A cave or tunnel runs through it'
          : "It's mostly in the open: a big cave, a quarry, or above the ground"
  out.push(
    `${cave}. Without the ore, ${round(open.inside)}% of it is open, and ${round(open.around)}% of the land right around it`,
  )
  if (vein.comfort)
    out.push(
      `Comfort: ${vein.comfort.label}. ${vein.comfort.reasons.join('; ') || 'Nothing special'}`,
    )
  if (!vein.depleted && isNearlyGone(vein))
    out.push("It's nearly gone. Offer to mark it as depleted")
  return out.join('\n')
}
