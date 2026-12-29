// What's in the world: the running server for loaded chunks, and the save files for the rest.
import { realpath } from 'node:fs/promises'
import type { Base, Config } from './config.js'
import type { Flows } from './flows.js'
import type { Save, Stack, Tile } from './save.js'
import {
  type Container,
  type Half,
  type Held,
  Offline,
  type Player,
  Refused,
  type ServerHealth,
  type Store,
} from './api.js'

export type Place = {
  dimension: number
  position: [number, number, number]
  /** What the block is called, as well as we know. */
  block: string
  machine?: string
  items: Stack[]
  running?: { ticks: number; of: number }
  /** The same for every ender chest or linked barrel that keeps the same items. */
  shared?: string
  live: boolean
}

export type Belongings = {
  /** Everything owned, added up. */
  stock: Map<string, number>
  places: Place[]
  player?: {
    name: string
    dimension: number
    position: [number, number, number]
    items: Stack[]
    live: boolean
  }
  /** Where this came from, and what it leaves out. */
  notes: string[]
}

const sum = (held: { item: string; count: number }[]): Stack[] => {
  const counts = new Map<string, number>()
  for (const { item, count } of held) counts.set(item, (counts.get(item) ?? 0) + count)
  return [...counts].map(([item, count]) => ({ item, count }))
}

/** The places without those that show another one's items. The save can be behind, so a live one stays. */
export function once(places: Place[]): Place[] {
  const kept = new Map<string, Place>()
  for (const place of places)
    if (place.shared && (!kept.has(place.shared) || (place.live && !kept.get(place.shared)!.live)))
      kept.set(place.shared, place)
  return places.filter((place) => !place.shared || kept.get(place.shared) === place)
}

export const age = (at: Date | undefined): string => {
  if (!at) return 'of unknown age'
  const minutes = Math.round((Date.now() - at.getTime()) / 60_000)
  if (minutes < 1) return 'under a minute old'
  if (minutes < 120) return `${minutes} min old`
  return minutes < 2880
    ? `${Math.round(minutes / 60)} h old`
    : `${Math.round(minutes / 1440)} days old`
}

export class World {
  constructor(
    private readonly config: Config,
    private readonly server: Half,
    readonly save: Save,
  ) {}

  /** Why the running server can't speak for this world, or nothing when it can. */
  async notLive(): Promise<string | undefined> {
    try {
      const health = await this.server.call<ServerHealth>('health')
      const [running, ours] = await Promise.all(
        [health.world, this.config.world].map((dir) => realpath(dir).catch(() => dir)),
      )
      if (running !== ours) return 'The running server has another world open'
      return health.paused
        ? "The game is paused, so nothing in it can be read or changed until they're back in it"
        : undefined
    } catch (error) {
      if (error instanceof Offline || error instanceof Refused) return error.message
      throw error
    }
  }

  /** The configured player, or the only one online. */
  async player(name = this.config.player?.name): Promise<Belongings['player'] & object> {
    const offline = await this.notLive()
    if (!offline) {
      try {
        const live = await this.server.call<Player>('player', name ? { name } : {})
        return {
          name: live.name,
          dimension: live.dimension,
          position: live.position,
          items: sum(live.inventory as Held[]),
          live: true,
        }
      } catch (error) {
        if (!(error instanceof Refused) || !name) throw error
      }
    }
    const uuid = name === this.config.player?.name ? this.config.player?.uuid : undefined
    const saved = uuid && (await this.save.player(uuid))
    if (!saved)
      throw new Error(
        `${name ?? 'The player'} isn't online${uuid ? ', and the save has nothing about them' : '. To read them from the save, put their uuid in config.json'}`,
      )
    return {
      name: name!,
      dimension: saved.dimension,
      position: saved.position,
      items: saved.inventory,
      live: false,
    }
  }

  private async saved(tile: Tile): Promise<Place> {
    const { dimension, position, machine, running } = tile
    const shared = this.save.shared(tile)
    return {
      dimension,
      position,
      block: machine ?? tile.id,
      items: sum(await this.save.contents(tile)),
      live: false,
      ...(shared && { shared: await this.save.together(shared) }),
      ...(machine && { machine }),
      ...(running && { running }),
    }
  }

  /** The containers and machines in a square. Loaded chunks come from the server, the others from the save. */
  async area(
    dimension: number,
    x: number,
    z: number,
    radius: number,
  ): Promise<{ places: Place[]; unread: number; live: boolean }> {
    const places: Place[] = []
    const loaded = new Set<string>()
    const live = !(await this.notLive())
    if (live) {
      const { chunks, containers } = await this.server.call<{
        chunks: [number, number][]
        containers: Container[]
      }>('containers', { dimension, x, z, radius })
      for (const [cx, cz] of chunks) loaded.add(`${cx},${cz}`)
      for (const {
        position,
        block = 'unknown',
        items = [],
        fluids = [],
        running,
        shared,
      } of containers) {
        const machine = block.startsWith('gregtech:gt.blockmachines@') ? block : undefined
        places.push({
          dimension,
          position,
          block,
          items: sum([...items, ...fluids]),
          live: true,
          ...(shared && { shared: await this.save.together(shared) }),
          ...(machine && { machine }),
          ...(running && { running }),
        })
      }
    }
    const { chunks, unread } = await this.save.scan(dimension, { x, z, radius })
    for (const chunk of chunks) {
      if (loaded.has(`${chunk.x},${chunk.z}`)) continue
      for (const tile of chunk.tiles) {
        if (Math.abs(tile.position[0] - x) <= radius && Math.abs(tile.position[2] - z) <= radius)
          places.push(await this.saved(tile))
      }
    }
    return { places, unread, live }
  }

  /** Chests, barrels, drawers and shulker boxes in the bases, as they are now. The save can't be changed, so it's no help here. */
  async storage(): Promise<{ stores: (Store & { base: Base })[]; notes: string[] }> {
    const offline = await this.notLive()
    if (offline) throw new Error(offline)
    if (!this.config.bases.length)
      throw new Error(
        "No base is set in config.json, and only containers in a base count as the player's. suggest_base finds where their machines are. Ask the user which one it is, and then set_base.",
      )
    const stores: (Store & { base: Base })[] = []
    const notes: string[] = []
    for (const base of this.config.bases) {
      const [x, z] = base.center
      try {
        const found = await this.server.call<{ stores: Store[]; unloaded: number }>('storage', {
          dimension: base.dimension,
          x,
          z,
          radius: base.radius,
        })
        // Bases can overlap.
        stores.push(
          ...found.stores
            .filter(
              (store) =>
                !stores.some(
                  (other) =>
                    other.base.dimension === base.dimension &&
                    String(other.positions[0]) === String(store.positions[0]),
                ),
            )
            .map((store) => ({ ...store, base })),
        )
        if (found.unloaded)
          notes.push(
            `${found.unloaded} chunks of ${base.name} aren't loaded, so their containers are missing here. They load when the player is near.`,
          )
      } catch (error) {
        if (!(error instanceof Refused) || error.status !== 409) throw error
        notes.push(`${base.name}: ${error.message}`)
      }
    }
    return { stores, notes }
  }

  /** The machines in the bases and what feeds what, as they are now. */
  async flows(): Promise<{ all: (Flows & { dimension: number })[]; notes: string[] }> {
    const offline = await this.notLive()
    if (offline) throw new Error(offline)
    if (!this.config.bases.length)
      throw new Error(
        'No base is set in config.json, and this looks at the machines in a base. suggest_base finds where they are. Ask the user which one it is, and then set_base.',
      )
    const all: (Flows & { dimension: number })[] = []
    const notes: string[] = []
    for (const {
      name,
      dimension,
      center: [x, z],
      radius,
    } of this.config.bases) {
      try {
        const flows = await this.server.call<Flows>('flows', { dimension, x, z, radius })
        all.push({ ...flows, dimension })
        if (flows.unloaded)
          notes.push(
            `${flows.unloaded} chunks of ${name} aren't loaded, so the machines there are missing here, and don't run either. They load when the player is near.`,
          )
      } catch (error) {
        if (!(error instanceof Refused) || error.status !== 409) throw error
        notes.push(`${name}: ${error.message}`)
      }
    }
    return { all, notes }
  }

  /** What the player carries and what's in containers in the bases. */
  async belongings(): Promise<Belongings> {
    const notes: string[] = []
    const places: Place[] = []
    const offline = await this.notLive()
    let unread = 0
    for (const base of this.config.bases) {
      const found = await this.area(base.dimension, base.center[0], base.center[1], base.radius)
      places.push(...found.places)
      unread += found.unread
    }
    if (!this.config.bases.length)
      notes.push(
        "No base is set in config.json, so containers aren't counted. suggest_base finds where the player's machines are, and set_base sets it once they say which.",
      )
    const saved = places.filter((place) => !place.live).length
    if (offline)
      notes.push(`Containers are from the save, ${age(await this.save.savedAt())}. ${offline}.`)
    else if (saved)
      notes.push(
        `${saved} of ${places.length} blocks are in unloaded chunks, so they're from the save, ${age(await this.save.savedAt())}.`,
      )
    if (unread) notes.push(`${unread} chunks couldn't be read.`)
    let player: Belongings['player']
    try {
      player = await this.player()
      if (!player.live) notes.push(`${player.name}'s inventory is from the save.`)
    } catch (error) {
      notes.push(`No inventory: ${(error as Error).message}.`)
    }
    const stock = new Map(
      sum([...once(places).flatMap((place) => place.items), ...(player?.items ?? [])]).map(
        ({ item, count }) => [item, count],
      ),
    )
    return { stock, places, notes, ...(player && { player }) }
  }

  inBase({
    dimension,
    position: [x, , z],
  }: Pick<Place, 'dimension' | 'position'>): Base | undefined {
    return this.config.bases.find(
      (base) =>
        base.dimension === dimension &&
        Math.abs(x - base.center[0]) <= base.radius &&
        Math.abs(z - base.center[1]) <= base.radius,
    )
  }

  /** Every container and machine in the save, by dimension. */
  async everywhere(
    dimensions: number[],
  ): Promise<{ places: Place[]; unread: number; chunks: number }> {
    const places: Place[] = []
    let unread = 0
    let chunks = 0
    for (const dimension of dimensions) {
      const scan = await this.save.scan(dimension)
      unread += scan.unread
      chunks += scan.chunks.length
      for (const chunk of scan.chunks)
        for (const tile of chunk.tiles) places.push(await this.saved(tile))
    }
    return { places, unread, chunks }
  }
}

/** Blocks nobody finds in the wild. */
const PLAYERS_OWN =
  /^(BaseMetaTileEntity|CraftingStation|ToolStation|PartCrafter|PatternShaper|CastingTable|CastingBasin|PatternChest|TinkerTable|EnchantTable)/

/** Where a player's own blocks are thickest, each with how many there are. */
export function suggestBases(
  places: Place[],
): { dimension: number; center: [number, number]; radius: number; blocks: number }[] {
  const left = places.filter((place) => place.machine || PLAYERS_OWN.test(place.block))
  const out: ReturnType<typeof suggestBases> = []
  while (left.length && out.length < 5) {
    const first = left.pop()!
    const group = [first]
    for (let i = 0; i < group.length; i++) {
      for (let j = left.length - 1; j >= 0; j--) {
        const [a, b] = [group[i]!, left[j]!]
        if (
          a.dimension !== b.dimension ||
          Math.abs(a.position[0] - b.position[0]) > 32 ||
          Math.abs(a.position[2] - b.position[2]) > 32
        )
          continue
        group.push(b)
        left.splice(j, 1)
      }
    }
    const mean = (axis: 0 | 2) =>
      Math.round(group.reduce((total, place) => total + place.position[axis], 0) / group.length)
    const center: [number, number] = [mean(0), mean(2)]
    // All of it, with some room for what's built next.
    const reach = Math.max(
      ...group.map(({ position: [x, , z] }) =>
        Math.max(Math.abs(x - center[0]), Math.abs(z - center[1])),
      ),
    )
    const radius = Math.min(256, Math.max(40, reach + 8))
    out.push({ dimension: first.dimension, center, radius, blocks: group.length })
  }
  return out.sort((a, b) => b.blocks - a.blocks)
}
