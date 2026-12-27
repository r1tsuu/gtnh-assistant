// The world's save files: what's in unloaded chunks, and everything a world-wide search needs. Only ever read.
import { readdir, stat } from "node:fs/promises";
import { join } from "node:path";
import { type Compound, isCompound, readNbt, readRegion, type Tag } from "./nbt.ts";

export type Stack = { item: string; count: number };
export type Tile = {
  dimension: number;
  position: [number, number, number];
  /** The tile entity's own ID, such as `Chest`. */
  id: string;
  /** A GregTech machine's item key. */
  machine?: string;
  /** How far the running recipe was when this was saved, in ticks. */
  running?: { ticks: number; of: number };
  nbt: Compound;
};
export type Chunk = { x: number; z: number; populated: boolean; tiles: Tile[] };
export type Scan = { chunks: Chunk[]; unread: number };

const KEEP = new Set(["xPos", "zPos", "TerrainPopulated", "TileEntities"]);
const number = (tag: Tag | undefined): number | undefined => (typeof tag === "number" ? tag : typeof tag === "bigint" ? Number(tag) : undefined);

export class Save {
  private ids?: Promise<Map<number, string>>;
  private level?: Promise<Compound>;
  private ender?: Promise<Compound>;
  private barrels?: Promise<Compound>;

  constructor(readonly dir: string) {}

  private readLevel(): Promise<Compound> {
    return (this.level ??= Bun.file(join(this.dir, "level.dat")).bytes().then((data) => readNbt(Buffer.from(data))));
  }

  async seed(): Promise<bigint> {
    const data = (await this.readLevel()).Data;
    const seed = isCompound(data) ? data.RandomSeed : undefined;
    if (typeof seed !== "bigint") throw new Error("level.dat has no seed");
    return seed;
  }

  /** Registry names by the numbers this world gave them. */
  itemIds(): Promise<Map<number, string>> {
    return (this.ids ??= this.readLevel().then((level) => {
      const fml = level.FML;
      const data = isCompound(fml) ? fml.ItemData : undefined;
      const ids = new Map<number, string>();
      // Items start with \x02 and blocks with \x01. A block's item has the block's number.
      for (const entry of Array.isArray(data) ? data : []) {
        if (isCompound(entry) && typeof entry.K === "string" && entry.K[0] === "\x02") ids.set(number(entry.V)!, entry.K.slice(1));
      }
      return ids;
    }));
  }

  /** Every dimension with saved chunks. */
  async dimensions(): Promise<number[]> {
    const found: number[] = [];
    for (const name of await readdir(this.dir)) {
      const dimension = name === "region" ? 0 : Number(name.match(/^DIM(-?\d+)$/)?.[1] ?? Number.NaN);
      if (!Number.isNaN(dimension) && (await this.regions(dimension)).length) found.push(dimension);
    }
    return found.sort((a, b) => a - b);
  }

  private folder = (dimension: number) => (dimension === 0 ? join(this.dir, "region") : join(this.dir, `DIM${dimension}`, "region"));

  private async regions(dimension: number): Promise<string[]> {
    const names = await readdir(this.folder(dimension)).catch(() => []);
    return names.filter((name) => /^r\.-?\d+\.-?\d+\.mca$/.test(name));
  }

  /** When the newest region file was written. */
  async savedAt(): Promise<Date | undefined> {
    let latest = 0;
    for (const name of await this.regions(0)) latest = Math.max(latest, (await stat(join(this.folder(0), name))).mtimeMs);
    return latest ? new Date(latest) : undefined;
  }

  /** The dimension's chunks, or those within `radius` blocks of a point. */
  async scan(dimension: number, area?: { x: number; z: number; radius: number }): Promise<Scan> {
    const near = (low: number, size: number, center: number) => !area || (low <= center + area.radius && low + size > center - area.radius);
    const chunks: Chunk[] = [];
    let unread = 0;
    for (const name of await this.regions(dimension)) {
      const [, rx, rz] = name.split(".").map(Number) as [number, number, number];
      if (area && !(near(rx * 512, 512, area.x) && near(rz * 512, 512, area.z))) continue;
      const file = join(this.folder(dimension), name);
      let found = [...readRegion(Buffer.from(await Bun.file(file).bytes()), (key) => KEEP.has(key))];
      if (found.some((chunk) => !chunk.level)) {
        // The server may have been writing it.
        await Bun.sleep(250);
        found = [...readRegion(Buffer.from(await Bun.file(file).bytes()), (key) => KEEP.has(key))];
      }
      for (const { level } of found) {
        if (!level) {
          unread++;
          continue;
        }
        const [x, z] = [number(level.xPos), number(level.zPos)];
        if (x === undefined || z === undefined) {
          unread++;
          continue;
        }
        if (area && !(near(x * 16, 16, area.x) && near(z * 16, 16, area.z))) continue;
        const tiles = (Array.isArray(level.TileEntities) ? level.TileEntities : []).filter(isCompound).map((nbt) => tile(dimension, nbt));
        chunks.push({ x, z, populated: level.TerrainPopulated === 1, tiles });
      }
    }
    return { chunks, unread };
  }

  /** What EnderStorage and JABBA keep for linked chests and barrels. They write two files in turn, and note which was last. */
  private async twin(folder: string): Promise<Compound> {
    const last = (await Bun.file(join(this.dir, folder, "lock.dat")).bytes().catch(() => undefined))?.[0];
    const file = Bun.file(join(this.dir, folder, `data${(last ?? 0) + 1}.dat`));
    return (await file.exists()) ? readNbt(Buffer.from(await file.bytes())) : {};
  }

  /** What a tile entity holds. */
  async contents(tile: Tile): Promise<Stack[]> {
    const ids = await this.itemIds();
    if (tile.id !== "Ender Chest") return stacks(tile.nbt, ids);
    const kept = (await (this.ender ??= this.twin("EnderStorage")))[enderChest(tile.nbt)];
    return isCompound(kept) ? stacks(kept, ids) : [];
  }

  /** What a tile entity shares its items with, as the running server names it. Undefined when they're its own. */
  shared(tile: Tile): string | undefined {
    if (tile.id === "Ender Chest") return `ender:${enderChest(tile.nbt)}`;
    return tile.nbt.linked === 1 && isBarrel(tile.nbt) ? `jabba:${number(tile.nbt.bspaceid)}` : undefined;
  }

  /** One name for all the barrels that are linked. Each only knows its own number. */
  async together(shared: string): Promise<string> {
    const id = shared.match(/^jabba:(\d+)$/)?.[1];
    if (!id) return shared;
    const { links } = await (this.barrels ??= this.twin("JABBA"));
    const others = isCompound(links) && Array.isArray(links[id]) ? links[id].map(Number) : [];
    return `jabba:${Math.min(Number(id), ...others)}`;
  }

  /** A player as of the last save. */
  async player(uuid: string): Promise<{ dimension: number; position: [number, number, number]; inventory: Stack[]; savedAt: Date } | undefined> {
    const file = Bun.file(join(this.dir, "playerdata", `${uuid}.dat`));
    if (!(await file.exists())) return undefined;
    const data = readNbt(Buffer.from(await file.bytes()));
    const [x, y, z] = (Array.isArray(data.Pos) ? data.Pos : []).map((each) => Math.floor(Number(each)));
    return {
      dimension: number(data.Dimension) ?? 0,
      position: [x ?? 0, y ?? 0, z ?? 0],
      inventory: stacks({ Inventory: data.Inventory ?? [] }, await this.itemIds()),
      savedAt: new Date(file.lastModified),
    };
  }
}

function tile(dimension: number, nbt: Compound): Tile {
  const id = String(nbt.id ?? "");
  const position: Tile["position"] = [number(nbt.x) ?? 0, number(nbt.y) ?? 0, number(nbt.z) ?? 0];
  const out: Tile = { dimension, position, id, nbt };
  // A meta tile's number is its item's damage. Pipes and cables have one too.
  const machine = number(nbt.mID);
  if (id.startsWith("Base") && machine !== undefined) out.machine = `gregtech:gt.blockmachines@${machine}`;
  const of = number(nbt.mMaxProgresstime) ?? 0;
  if (of > 0) out.running = { ticks: number(nbt.mProgresstime) ?? 0, of };
  return out;
}

const enderChest = (nbt: Compound) => `${number(nbt.freq)}|${nbt.owner}|item`;
const isBarrel = (nbt: Compound) => isCompound(nbt.storage) && nbt.storage.maxstacks !== undefined;

/** A stack's item key, from the NBT the game writes for it. */
function stackKey(tag: Tag | undefined, ids: Map<number, string>): string | undefined {
  const name = isCompound(tag) ? ids.get(number(tag.id) ?? -1) : undefined;
  return name && `${name}@${number((tag as Compound).Damage) ?? 0}`;
}

function drawers(nbt: Compound, slots: Compound[], ids: Map<number, string>): Stack[] {
  // A creative upgrade gives items without end.
  const upgrades = Array.isArray(nbt.Upgrades) ? nbt.Upgrades : [];
  if (upgrades.some((upgrade) => stackKey(upgrade as Tag, ids) === "StorageDrawers:upgradeCreative@1")) return [];
  return slots.flatMap((slot) => {
    // Older saves have the item's number and damage beside the count.
    const item = stackKey(slot.ItemStack ?? (slot.Item === undefined ? undefined : { id: slot.Item, Damage: slot.Meta ?? 0 }), ids);
    const count = number(slot.Count) ?? 0;
    return item && count > 0 ? [{ item, count }] : [];
  });
}

/**
 * The stacks in every inventory inside `nbt`. An inventory is a list whose entries have a slot, which leaves out the
 * ghost items that filters and covers keep. Fluids are any compound with a fluid's name and an amount.
 */
function stacks(nbt: Compound, ids: Map<number, string>): Stack[] {
  const counts = new Map<string, number>();
  const add = (item: string, count: number) => count > 0 && counts.set(item, (counts.get(item) ?? 0) + count);
  if (nbt.Cap !== undefined && Array.isArray(nbt.Slots)) return drawers(nbt, (nbt.Slots as Tag[]).filter(isCompound), ids);
  if (isBarrel(nbt)) {
    const { alwaysProvide, amount, current_item } = nbt.storage as Compound;
    const item = stackKey(current_item, ids);
    return item && !alwaysProvide && number(amount)! > 0 ? [{ item, count: number(amount)! }] : [];
  }
  // A GregTech super or quantum chest, on top of its slots for what goes in and out.
  const stored = stackKey(nbt.mItemStack, ids);
  if (stored) add(stored, number(nbt.mItemCount) ?? 0);
  const walk = (tag: Tag, inList: boolean): void => {
    if (Array.isArray(tag)) {
      for (const each of tag) if (typeof each === "object") walk(each, true);
      return;
    }
    if (!isCompound(tag)) return;
    if (typeof tag.FluidName === "string") add(`fluid:${tag.FluidName}`, number(tag.Amount) ?? 0);
    const id = number(tag.id);
    if (inList && id !== undefined && tag.Damage !== undefined && Object.keys(tag).some((key) => /slot$/i.test(key))) {
      const name = ids.get(id);
      // Avaritia's infinity chest has stacks too big for the usual count.
      if (name) add(`${name}@${number(tag.Damage)}`, number(tag.intCount) ?? number(tag.Count) ?? 0);
    }
    for (const [key, each] of Object.entries(tag)) if (typeof each === "object" && key !== "id") walk(each, false);
  };
  walk(nbt, false);
  return [...counts].map(([item, count]) => ({ item, count }));
}
