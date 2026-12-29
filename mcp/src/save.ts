// The world's save files: what's in unloaded chunks, and everything a world-wide search needs. Only ever read.
import { readdir, stat } from 'node:fs/promises'
import { join } from 'node:path'
import { type Compound, isCompound, readNbt, readRegion, type Tag } from './nbt.js'

export type Stack = { item: string; count: number }
export type Tile = {
  dimension: number
  position: [number, number, number]
  /** The tile entity's own ID, such as `Chest`. */
  id: string
  /** A GregTech machine's item key. */
  machine?: string
  /** How far the running recipe was when this was saved, in ticks. */
  running?: { ticks: number; of: number }
  nbt: Compound
}
export type Chunk = { x: number; z: number; populated: boolean; tiles: Tile[] }
export type Scan = { chunks: Chunk[]; unread: number }

/** A block as one number: its ID in this world, and its meta in the lower 16 bits. */
export const blockId = (block: number) => Math.floor(block / 65536)
export const blockMeta = (block: number) => block % 65536

type Section = (index: number) => number
/** The blocks of some chunks. Chunks that aren't generated, or that the world generator isn't done with, aren't there. */
export class Land {
  private readonly chunks = new Map<
    string,
    { sections: (Section | undefined)[]; heights: number[] }
  >()

  add(x: number, z: number, level: Compound) {
    const sections: (Section | undefined)[] = []
    for (const each of Array.isArray(level.Sections) ? level.Sections : [])
      if (isCompound(each)) sections[number(each.Y) ?? 0] = section(each)
    this.chunks.set(`${x},${z}`, {
      sections,
      heights: Array.isArray(level.HeightMap) ? (level.HeightMap as number[]) : [],
    })
  }

  has = (chunkX: number, chunkZ: number) => this.chunks.has(`${chunkX},${chunkZ}`)

  /** The blocks of one column, from the bottom up. Undefined when the chunk isn't there. */
  column(x: number, z: number): ((y: number) => number) | undefined {
    const chunk = this.chunks.get(`${x >> 4},${z >> 4}`)
    const at = ((z & 15) << 4) | (x & 15)
    return chunk && ((y) => chunk.sections[y >> 4]?.(((y & 15) << 8) | at) ?? 0)
  }

  /** The lowest block that sees the sky. */
  height = (x: number, z: number): number | undefined =>
    this.chunks.get(`${x >> 4},${z >> 4}`)?.heights[((z & 15) << 4) | (x & 15)]
}

/** EndlessIDs has room for more IDs and metas than the game. It keeps the rest in tags of its own, and NotEnoughIDs in two others. */
function section(nbt: Compound): Section {
  const bytes = (key: string) => (Buffer.isBuffer(nbt[key]) ? (nbt[key] as Buffer) : undefined)
  const [wide, wideMeta] = [bytes('Blocks16'), bytes('Data16')]
  if (wide) return (i) => wide.readUInt16BE(i * 2) * 65536 + (wideMeta?.readUInt16BE(i * 2) ?? 0)
  const [low, b1, b2, b3, d0, d1, d2] = [
    'Blocks',
    'Add',
    'BlocksB2Hi',
    'BlocksB3',
    'Data',
    'Data1High',
    'Data2',
  ].map(bytes)
  const half = (from: Buffer | undefined, i: number) =>
    from ? (from[i >> 1]! >> ((i & 1) * 4)) & 15 : 0
  return (i) =>
    ((low?.[i] ?? 0) | (half(b1, i) << 8) | (half(b2, i) << 12) | ((b3?.[i] ?? 0) << 16)) * 65536 +
    (half(d0, i) | (half(d1, i) << 4) | ((d2?.[i] ?? 0) << 8))
}

const KEEP = new Set(['xPos', 'zPos', 'TerrainPopulated', 'TileEntities'])
const BLOCKS = new Set(['TerrainPopulated', 'Sections', 'HeightMap'])
const number = (tag: Tag | undefined): number | undefined =>
  typeof tag === 'number' ? tag : typeof tag === 'bigint' ? Number(tag) : undefined

export class Save {
  private ids?: Promise<Map<number, string>>
  private blocks?: Promise<Map<number, string>>
  private level?: Promise<Compound>
  private ender?: Promise<Compound>
  private barrels?: Promise<Compound>

  constructor(readonly dir: string) {}

  private readLevel(): Promise<Compound> {
    return (this.level ??= Bun.file(join(this.dir, 'level.dat'))
      .bytes()
      .then((data) => readNbt(Buffer.from(data))))
  }

  async seed(): Promise<bigint> {
    const data = (await this.readLevel()).Data
    const seed = isCompound(data) ? data.RandomSeed : undefined
    if (typeof seed !== 'bigint') throw new Error('level.dat has no seed')
    return seed
  }

  /** Registry names by the numbers this world gave them. */
  itemIds(): Promise<Map<number, string>> {
    // Items start with \x02 and blocks with \x01. A block's item has the block's number.
    return (this.ids ??= this.registry('\x02'))
  }

  blockIds(): Promise<Map<number, string>> {
    return (this.blocks ??= this.registry('\x01'))
  }

  private async registry(kind: string): Promise<Map<number, string>> {
    const { FML: fml } = await this.readLevel()
    const data = isCompound(fml) ? fml.ItemData : undefined
    const ids = new Map<number, string>()
    for (const entry of Array.isArray(data) ? data : []) {
      if (isCompound(entry) && typeof entry.K === 'string' && entry.K[0] === kind)
        ids.set(number(entry.V)!, entry.K.slice(1))
    }
    return ids
  }

  /** Every dimension with saved chunks. */
  async dimensions(): Promise<number[]> {
    const found: number[] = []
    for (const name of await readdir(this.dir)) {
      const dimension =
        name === 'region' ? 0 : Number(name.match(/^DIM(-?\d+)$/)?.[1] ?? Number.NaN)
      if (!Number.isNaN(dimension) && (await this.regions(dimension)).length) found.push(dimension)
    }
    return found.sort((a, b) => a - b)
  }

  private folder = (dimension: number) =>
    dimension === 0 ? join(this.dir, 'region') : join(this.dir, `DIM${dimension}`, 'region')

  private async regions(dimension: number): Promise<string[]> {
    const names = await readdir(this.folder(dimension)).catch(() => [])
    return names.filter((name) => /^r\.-?\d+\.-?\d+\.mca$/.test(name))
  }

  /** When the newest region file was written. */
  async savedAt(): Promise<Date | undefined> {
    let latest = 0
    for (const name of await this.regions(0))
      latest = Math.max(latest, (await stat(join(this.folder(0), name))).mtimeMs)
    return latest ? new Date(latest) : undefined
  }

  /** The dimension's chunks, or those within `radius` blocks of a point. */
  async scan(dimension: number, area?: { x: number; z: number; radius: number }): Promise<Scan> {
    const near = (low: number, size: number, center: number) =>
      !area || (low <= center + area.radius && low + size > center - area.radius)
    const chunks: Chunk[] = []
    let unread = 0
    for (const name of await this.regions(dimension)) {
      const [, rx, rz] = name.split('.').map(Number) as [number, number, number]
      if (area && !(near(rx * 512, 512, area.x) && near(rz * 512, 512, area.z))) continue
      const file = join(this.folder(dimension), name)
      let found = [...readRegion(Buffer.from(await Bun.file(file).bytes()), (key) => KEEP.has(key))]
      if (found.some((chunk) => !chunk.level)) {
        // The server may have been writing it.
        await Bun.sleep(250)
        found = [...readRegion(Buffer.from(await Bun.file(file).bytes()), (key) => KEEP.has(key))]
      }
      for (const { level } of found) {
        if (!level) {
          unread++
          continue
        }
        const [x, z] = [number(level.xPos), number(level.zPos)]
        if (x === undefined || z === undefined) {
          unread++
          continue
        }
        if (area && !(near(x * 16, 16, area.x) && near(z * 16, 16, area.z))) continue
        const tiles = (Array.isArray(level.TileEntities) ? level.TileEntities : [])
          .filter(isCompound)
          .map((nbt) => tile(dimension, nbt))
        chunks.push({ x, z, populated: level.TerrainPopulated === 1, tiles })
      }
    }
    return { chunks, unread }
  }

  /** When the save last changed in the chunks from one corner to the other, in milliseconds. */
  async landSavedAt(
    dimension: number,
    [x0, z0]: [number, number],
    [x1, z1]: [number, number],
  ): Promise<number> {
    let latest = 0
    for (let rx = x0 >> 5; rx <= x1 >> 5; rx++)
      for (let rz = z0 >> 5; rz <= z1 >> 5; rz++)
        latest = Math.max(
          latest,
          await stat(join(this.folder(dimension), `r.${rx}.${rz}.mca`)).then(
            ({ mtimeMs }) => mtimeMs,
            () => 0,
          ),
        )
    return latest
  }

  /** The blocks in the chunks from one corner to the other, both included. */
  async land(
    dimension: number,
    [x0, z0]: [number, number],
    [x1, z1]: [number, number],
  ): Promise<Land> {
    const land = new Land()
    for (let rx = x0 >> 5; rx <= x1 >> 5; rx++) {
      for (let rz = z0 >> 5; rz <= z1 >> 5; rz++) {
        const file = Bun.file(join(this.folder(dimension), `r.${rx}.${rz}.mca`))
        if (!(await file.exists())) continue
        const place = (index: number): [number, number] => [
          rx * 32 + (index & 31),
          rz * 32 + (index >> 5),
        ]
        const wanted = (index: number) => {
          const [x, z] = place(index)
          return x >= x0 && x <= x1 && z >= z0 && z <= z1
        }
        const read = async () => [
          ...readRegion(Buffer.from(await file.bytes()), (key) => BLOCKS.has(key), wanted),
        ]
        let found = await read()
        if (found.some((chunk) => !chunk.level)) {
          await Bun.sleep(250)
          found = await read()
        }
        for (const { index, level } of found)
          if (level?.TerrainPopulated === 1) land.add(...place(index), level)
      }
    }
    return land
  }

  /**
   * The biome of each block in some chunks, by region. `wanted` has a 1 for each chunk to read, in rows from the north.
   * A block has its biome's ID and one, and zero is a chunk that isn't in the save.
   */
  async biomes(
    dimension: number,
    wanted: Map<string, Uint8Array>,
  ): Promise<Map<string, Uint16Array>> {
    const out = new Map<string, Uint16Array>()
    for (const [region, chunks] of wanted) {
      const file = Bun.file(join(this.folder(dimension), `r.${region.replace(',', '.')}.mca`))
      if (!chunks.includes(1) || !(await file.exists())) continue
      const read = async () => [
        ...readRegion(
          Buffer.from(await file.bytes()),
          (key) => key.startsWith('Biomes'),
          (index) => chunks[index] === 1,
        ),
      ]
      let found = await read()
      if (found.some((chunk) => !chunk.level)) {
        await Bun.sleep(250)
        found = await read()
      }
      const blocks = new Uint16Array(512 * 512)
      for (const { index, level } of found) {
        const biomeOf = level && chunkBiomes(level)
        if (!biomeOf) continue
        const corner = (index >> 5) * 16 * 512 + (index & 31) * 16
        for (let i = 0; i < 256; i++) blocks[corner + (i >> 4) * 512 + (i & 15)] = biomeOf(i) + 1
      }
      out.set(region, blocks)
    }
    return out
  }

  /** VisualProspecting's own ID for this world. */
  async prospectingId(): Promise<string | undefined> {
    const file = Bun.file(join(this.dir, 'data', 'visualprospecting.dat'))
    const data = (await file.exists()) ? readNbt(Buffer.from(await file.bytes())).data : undefined
    return isCompound(data) && typeof data.wId === 'string' ? data.wId : undefined
  }

  /** What EnderStorage and JABBA keep for linked chests and barrels. They write two files in turn, and note which was last. */
  private async twin(folder: string): Promise<Compound> {
    const last = (
      await Bun.file(join(this.dir, folder, 'lock.dat'))
        .bytes()
        .catch(() => undefined)
    )?.[0]
    const file = Bun.file(join(this.dir, folder, `data${(last ?? 0) + 1}.dat`))
    return (await file.exists()) ? readNbt(Buffer.from(await file.bytes())) : {}
  }

  /** What a tile entity holds. */
  async contents(tile: Tile): Promise<Stack[]> {
    const ids = await this.itemIds()
    if (tile.id !== 'Ender Chest') return stacks(tile.nbt, ids)
    const kept = (await (this.ender ??= this.twin('EnderStorage')))[enderChest(tile.nbt)]
    return isCompound(kept) ? stacks(kept, ids) : []
  }

  /** What a tile entity shares its items with, as the running server names it. Undefined when they're its own. */
  shared(tile: Tile): string | undefined {
    if (tile.id === 'Ender Chest') return `ender:${enderChest(tile.nbt)}`
    return tile.nbt.linked === 1 && isBarrel(tile.nbt)
      ? `jabba:${number(tile.nbt.bspaceid)}`
      : undefined
  }

  /** One name for all the barrels that are linked. Each only knows its own number. */
  async together(shared: string): Promise<string> {
    const id = shared.match(/^jabba:(\d+)$/)?.[1]
    if (!id) return shared
    const { links } = await (this.barrels ??= this.twin('JABBA'))
    const others = isCompound(links) && Array.isArray(links[id]) ? links[id].map(Number) : []
    return `jabba:${Math.min(Number(id), ...others)}`
  }

  /** A player as of the last save. */
  async player(
    uuid: string,
  ): Promise<
    | undefined
    | { dimension: number; position: [number, number, number]; inventory: Stack[]; savedAt: Date }
  > {
    const file = Bun.file(join(this.dir, 'playerdata', `${uuid}.dat`))
    if (!(await file.exists())) return undefined
    const data = readNbt(Buffer.from(await file.bytes()))
    const [x, y, z] = (Array.isArray(data.Pos) ? data.Pos : []).map((each) =>
      Math.floor(Number(each)),
    )
    return {
      dimension: number(data.Dimension) ?? 0,
      position: [x ?? 0, y ?? 0, z ?? 0],
      inventory: stacks({ Inventory: data.Inventory ?? [] }, await this.itemIds()),
      savedAt: new Date(file.lastModified),
    }
  }
}

/**
 * Each block's biome in a chunk, row by row. EndlessIDs has 16 bits for each, and the chunks that nobody has been to
 * since it came to the pack still have the older kinds. It reads those the same way, in this order.
 */
export function chunkBiomes(level: Compound): ((block: number) => number) | undefined {
  const { Biomes16v2: wide, Biomes16: halves, Biomes: bytes } = level
  if (Buffer.isBuffer(wide) && wide.length >= 512) return (block) => wide.readUInt16LE(block * 2)
  const old = Buffer.isBuffer(halves) ? halves : bytes
  return Buffer.isBuffer(old) && old.length >= 256 ? (block) => old[block]! : undefined
}

function tile(dimension: number, nbt: Compound): Tile {
  const id = typeof nbt.id === 'string' ? nbt.id : ''
  const position: Tile['position'] = [number(nbt.x) ?? 0, number(nbt.y) ?? 0, number(nbt.z) ?? 0]
  const out: Tile = { dimension, position, id, nbt }
  // A meta tile's number is its item's damage. Pipes and cables have one too.
  const machine = number(nbt.mID)
  if (id.startsWith('Base') && machine !== undefined)
    out.machine = `gregtech:gt.blockmachines@${machine}`
  const of = number(nbt.mMaxProgresstime) ?? 0
  if (of > 0) out.running = { ticks: number(nbt.mProgresstime) ?? 0, of }
  return out
}

const enderChest = (nbt: Compound) =>
  `${number(nbt.freq)}|${typeof nbt.owner === 'string' ? nbt.owner : undefined}|item`
const isBarrel = (nbt: Compound) => isCompound(nbt.storage) && nbt.storage.maxstacks !== undefined

/** A stack's item key, from the NBT the game writes for it. */
function stackKey(tag: Tag | undefined, ids: Map<number, string>): string | undefined {
  const name = isCompound(tag) ? ids.get(number(tag.id) ?? -1) : undefined
  return name && `${name}@${number((tag as Compound).Damage) ?? 0}`
}

function drawers(nbt: Compound, slots: Compound[], ids: Map<number, string>): Stack[] {
  // A creative upgrade gives items without end.
  const upgrades = Array.isArray(nbt.Upgrades) ? nbt.Upgrades : []
  if (
    upgrades.some((upgrade) => stackKey(upgrade as Tag, ids) === 'StorageDrawers:upgradeCreative@1')
  )
    return []
  return slots.flatMap((slot) => {
    // Older saves have the item's number and damage beside the count.
    const item = stackKey(
      slot.ItemStack ??
        (slot.Item === undefined ? undefined : { id: slot.Item, Damage: slot.Meta ?? 0 }),
      ids,
    )
    const count = number(slot.Count) ?? 0
    return item && count > 0 ? [{ item, count }] : []
  })
}

/**
 * The stacks in every inventory inside `nbt`. An inventory is a list whose entries have a slot, which leaves out the
 * ghost items that filters and covers keep. Fluids are any compound with a fluid's name and an amount.
 */
function stacks(nbt: Compound, ids: Map<number, string>): Stack[] {
  const counts = new Map<string, number>()
  const add = (item: string, count: number) =>
    count > 0 && counts.set(item, (counts.get(item) ?? 0) + count)
  if (nbt.Cap !== undefined && Array.isArray(nbt.Slots))
    return drawers(nbt, (nbt.Slots as Tag[]).filter(isCompound), ids)
  if (isBarrel(nbt)) {
    const { alwaysProvide, amount, current_item } = nbt.storage as Compound
    const item = stackKey(current_item, ids)
    return item && !alwaysProvide && number(amount)! > 0 ? [{ item, count: number(amount)! }] : []
  }
  // A GregTech super or quantum chest, on top of its slots for what goes in and out.
  const stored = stackKey(nbt.mItemStack, ids)
  if (stored) add(stored, number(nbt.mItemCount) ?? 0)
  const walk = (tag: Tag, inList: boolean): void => {
    if (Array.isArray(tag)) {
      for (const each of tag) if (typeof each === 'object') walk(each, true)
      return
    }
    if (!isCompound(tag)) return
    if (typeof tag.FluidName === 'string') add(`fluid:${tag.FluidName}`, number(tag.Amount) ?? 0)
    const id = number(tag.id)
    if (
      inList &&
      id !== undefined &&
      tag.Damage !== undefined &&
      Object.keys(tag).some((key) => /slot$/i.test(key))
    ) {
      const name = ids.get(id)
      // Avaritia's infinity chest has stacks too big for the usual count.
      if (name) add(`${name}@${number(tag.Damage)}`, number(tag.intCount) ?? number(tag.Count) ?? 0)
    }
    for (const [key, each] of Object.entries(tag))
      if (typeof each === 'object' && key !== 'id') walk(each, false)
  }
  walk(nbt, false)
  return [...counts].map(([item, count]) => ({ item, count }))
}
