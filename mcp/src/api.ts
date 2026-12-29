// The mod's HTTP API: the server half has recipes, quests and loaded blocks, the client half has NEI.
import { join } from 'node:path'

export type Input = {
  options: string[]
  ore?: string
  count: number
  chance?: number
  kept?: boolean
  leaves?: string
}
export type Output = { item: string; count: number; chance?: number }
export type Recipe = {
  id: string
  map: string
  inputs: Input[]
  outputs: Output[]
  ticks?: number
  eut?: number
  special?: number
  /** What a fusion reactor needs stored before it starts, in EU. */
  start?: number
  /** What burning it gives, for each item or for each liter of `fluid`. That one may come in a cell. */
  fuel?: { eu: number; fluid?: string }
  flags?: string[]
}
export type Found = {
  found: Record<string, { total: number; recipes: Recipe[] }>
  names: Record<string, string>
}
export type Held = { slot: number; item: string; name: string; count: number }
export type Container = {
  position: [number, number, number]
  block?: string
  name?: string
  items?: Held[]
  fluids?: { item: string; count: number }[]
  running?: { ticks: number; of: number }
  shared?: string
}
/** Items of one key and name. The name can come from NBT, so it says more than the key. */
export type Counted = { item: string; name: string; count: number }
/**
 * A block that only holds items. A double chest has two positions, and `linked` barrels have one each for the same
 * items. `bulk` ones, barrels and drawers, hold one item a slot, and `room` more of it. For the empty slots, `room` is
 * in stacks. An `endless` one has a creative upgrade.
 */
export type Store = {
  positions: [number, number, number][]
  name: string
  label?: string
  slots: number
  free: number
  items: (Counted & { slots?: number; room?: number })[]
  bulk?: boolean
  room?: number
  linked?: boolean
  endless?: boolean
}
export type Player = {
  name: string
  uuid: string
  dimension: number
  position: [number, number, number]
  inventory: Held[]
}
export type ServerHealth = {
  half: 'server'
  pack: string
  world: string
  players: string[]
  recipes?: { count: number; items: number }
  /** A singleplayer world stands still while the menu is open, and then it's all in the save. */
  paused?: boolean
}
export type ClientHealth = { half: 'client'; player: string; inWorld: boolean; nei: boolean }

/** The game answered, and said no. */
export class Refused extends Error {
  constructor(
    readonly status: number,
    message: string,
  ) {
    super(message)
  }
}

/** Nothing is listening. */
export class Offline extends Error {}

export class Half {
  constructor(
    readonly name: 'client' | 'server',
    private readonly dir: string,
    private readonly port: number,
  ) {}

  async call<T>(route: string, body: unknown = {}, seconds = 60): Promise<T> {
    const file = join(this.dir, 'config', 'gtnh-assistant.token')
    // Read every time: the game makes a new one when it's deleted.
    const token = (
      await Bun.file(file)
        .text()
        .catch(() => '')
    ).trim()
    if (!token)
      throw new Offline(
        `The ${this.name} at ${this.dir} has never started with the GTNH Assistant mod`,
      )
    let response: Response
    try {
      response = await fetch(`http://127.0.0.1:${this.port}/v1/${route}`, {
        method: 'POST',
        headers: { Authorization: `Bearer ${token}` },
        body: JSON.stringify(body),
        signal: AbortSignal.timeout(seconds * 1000),
      })
    } catch (error) {
      if (error instanceof DOMException)
        throw new Refused(504, `The ${this.name} took over ${seconds} seconds to answer ${route}`)
      throw new Offline(
        `The ${this.name} isn't running, or runs without the GTNH Assistant mod (nothing on 127.0.0.1:${this.port})`,
      )
    }
    if (response.ok) return (await response.json()) as T
    const { error } = (await response.json().catch(() => ({}))) as { error?: string }
    if (response.status === 404 && !error)
      throw new Refused(
        404,
        `The ${this.name} has an older GTNH Assistant mod, without ${route}. Put the new jar in its mods folder and restart it`,
      )
    throw new Refused(response.status, error ?? `The ${this.name} answered ${response.status}`)
  }
}
