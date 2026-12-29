// Rooms that Claude lays out: blocks it places by itself, and where each machine of a room ended up.
import type { Items } from './items.js'

/** GregTech's numbers for the side a machine faces. */
const FACING = { north: 2, south: 3, west: 4, east: 5 }

type Marks = Record<
  string,
  { block: string; facing?: keyof typeof FACING; nbt?: string; source?: boolean }
>

/** Blocks given as text, as a structure GuideNH reads. */
export function placed(layers: string[][], palette: Marks, all: Items) {
  const states = new Map(
    Object.entries(palette).map(([mark, { block, facing, nbt, source }], state) => {
      if (Array.from(mark).length !== 1 || mark === ' ')
        throw new Error(`"${mark}" in palette has to be one character, and not a space`)
      // A block can have metadata that no item has, such as a chest's for the side it faces.
      const [base, meta] = block.split('@') as [string, string?]
      const placeable =
        /^(\d|1[0-5])$/.test(meta ?? '') && !all.variants(`${base}@*`).includes(`${base}@*`)
      const key = placeable ? block : all.resolve(block)
      const [name, damage] = key.split('@') as [string, string]
      const machine = name === 'gregtech:gt.blockmachines'
      const own = [
        'id:"BaseMetaTileEntity"',
        `mID:${damage}`,
        `mFacing:${FACING[facing ?? 'north']}s`,
        ...(source ? ['gtnhAssistantSource:1b'] : []),
        ...(nbt ? [nbt.trim().slice(1, -1)] : []),
      ]
      const tile = machine && !nbt?.includes('mID:') ? `{${own.join()}}` : nbt
      return [mark, { key, name, state, meta: machine ? 0 : Number(damage), tile }] as const
    }),
  )
  const blocks: string[] = []
  const size = [0, layers.length, 0]
  layers.forEach((rows, y) =>
    rows.forEach((row, z) =>
      Array.from(row).forEach((mark, x) => {
        size[0] = Math.max(size[0]!, x + 1)
        size[2] = Math.max(size[2]!, z + 1)
        if (mark === ' ') return
        const found = states.get(mark)
        if (!found) throw new Error(`"${mark}" is in layers but not in palette`)
        blocks.push(
          `{pos:[${x},${y},${z}],state:${found.state},meta:${found.meta}${found.tile ? `,nbt:${found.tile}` : ''}}`,
        )
      }),
    ),
  )
  if (!blocks.length) throw new Error('There are no blocks in layers')
  if (blocks.length > 20_000) throw new Error(`That's ${blocks.length} blocks. 20,000 is the most`)
  const names = [...states.values()].map(({ name }) => `{Name:"${name}"}`)
  return `{size:[${size.join(',')}],palette:[${names.join(',')}],blocks:[${blocks.join(',')}]}`
}

export type Spot = [number, number, number]
export type Stand = {
  item: string
  from: Spot
  to: Spot
  /** By the machine's own check. Left out when its example doesn't form alone either, such as without hatches. */ forms?: boolean
  /** The controller, hatches and buses, and the block in front of each. */
  parts: {
    item: string
    at: Spot
    facing?: string
    front?: string
    /** When a pipe or cable is in front: whether it connects. */ joined?: boolean
  }[]
}
const MOST_PARTS = 12

/** Where each machine of a room is, to put pipes to its hatches and to move it when it's in the way. */
export const roomText = (places: Stand[], all: Items) =>
  places.map(({ item: machine, from, to, parts, forms }) => {
    const said = parts
      .toSorted((a, b) => Number(b.item === machine) - Number(a.item === machine))
      .slice(0, MOST_PARTS)
      .map(
        ({ item: part, at, facing, front, joined }) =>
          `${part === machine ? 'controller' : all.name(part)} at ${at.join(',')}${facing ? ` faces ${facing}${front ? `, onto ${all.name(front)}${joined === undefined ? '' : joined ? ', connected' : ', which does NOT connect to it'}` : ''}` : ''}`,
      )
    const more = parts.length - said.length
    return `${all.name(machine)}: ${from.join(',')} to ${to.join(',')}${forms === undefined ? '' : forms ? ', forms' : ', does NOT form here, though it does on its own'}. ${said.join('; ')}${more > 0 ? `; and ${more} more` : ''}`
  })

/** Two kinds of machine, as they're turned, and the best places for the second one against the first. */
export type Sharing = {
  one: string
  oneFacing: string
  two: string
  twoFacing: string
  ways: { shared: number; at: Spot }[]
}

/** Which machines can share a wall, to put them there. */
export const sharingText = (sharing: Sharing[], all: Items) =>
  sharing.map(({ one, oneFacing, two, twoFacing, ways }) => {
    const same = one === two && oneFacing === twoFacing
    const pair = `${all.name(one)} facing ${oneFacing} and ${same ? 'another one' : `${all.name(two)} facing ${twoFacing}`}`
    if (!ways.length) return `${pair}: no wall in common`
    const signed = (at: Spot) => at.map((by) => (by < 0 ? by : `+${by}`)).join(',')
    return `${pair}: ${ways
      .toSorted((a, b) => b.shared - a.shared)
      .map(({ shared, at }) => `${signed(at)} shares ${shared}`)
      .join('; ')}`
  })
