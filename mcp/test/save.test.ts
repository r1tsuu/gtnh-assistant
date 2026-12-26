import { expect, test } from "bun:test";
import { deflateSync } from "node:zlib";
import { readRegion } from "../src/nbt.ts";
import { findDungeons, site } from "../src/dungeons.ts";
import type { Chunk } from "../src/save.ts";

const area = (x0: number, x1: number, z0: number, z1: number): Chunk[] => {
  const out: Chunk[] = [];
  for (let x = x0; x <= x1; x++) for (let z = z0; z <= z1; z++) out.push({ x, z, populated: true, tiles: [] });
  return out;
};
const spawner = (chunks: Chunk[], x: number, y: number, z: number) =>
  chunks.find((chunk) => chunk.x === x >> 4 && chunk.z === z >> 4)!.tiles.push({ dimension: 0, position: [x, y, z], id: "MobSpawner", nbt: {} });

test("every chunk of a region has the same site, inside it", () => {
  for (const seed of [0n, 42n, -7234982374982374n]) {
    const at = site(seed, 16, -51, 0);
    expect(site(seed, 16, -1, 50)).toEqual(at);
    expect(at.x >> 4).toBeGreaterThanOrEqual(-51);
    expect(at.x >> 4).toBeLessThan(-51 + 39);
    expect(at.z >> 4).toBeGreaterThanOrEqual(0);
    expect(at.z >> 4).toBeLessThan(39);
  }
});

test("a dungeon needs both the site and the spawners", () => {
  const seed = 12345n;
  const at = site(seed, 16, 0, 0);
  const chunks = area(0, 50, 0, 50);
  expect(findDungeons(chunks, seed, 16)).toMatchObject({ found: [], empty: [at] });
  for (let i = 0; i < 25; i++) spawner(chunks, at.x + 50 + (i % 5) * 10, 20 + Math.floor(i / 5) * 9, at.z - 40);
  const { found, empty } = findDungeons(chunks, seed, 16);
  expect(empty).toEqual([]);
  expect(found).toMatchObject([{ x: at.x + 70, z: at.z - 40, spawners: 25, y: [20, 56] }]);
});

/** Writes NBT, for tests: numbers are ints, `Uint8Array` a byte array, and `Int32Array` an int array. */
type Value = number | string | Uint8Array | Int32Array | Value[] | { [key: string]: Value };
const typeOf = (value: Value) =>
  typeof value === "number" ? 3 : typeof value === "string" ? 8 : value instanceof Uint8Array ? 7 : value instanceof Int32Array ? 11 : Array.isArray(value) ? 9 : 10;
const int = (value: number) => {
  const out = Buffer.alloc(4);
  out.writeInt32BE(value);
  return out;
};
const string = (text: string) => Buffer.concat([Buffer.from([0, text.length]), Buffer.from(text)]);
const write = (value: Value): Buffer => {
  if (typeof value === "number") return int(value);
  if (typeof value === "string") return string(value);
  if (value instanceof Uint8Array) return Buffer.concat([int(value.length), value]);
  if (value instanceof Int32Array) return Buffer.concat([int(value.length), ...[...value].map(int)]);
  if (Array.isArray(value)) return Buffer.concat([Buffer.from([value.length ? typeOf(value[0]!) : 0]), int(value.length), ...value.map(write)]);
  return Buffer.concat([...Object.entries(value).flatMap(([key, each]) => [Buffer.from([typeOf(each)]), string(key), write(each)]), Buffer.from([0])]);
};
const root = (value: Value) => Buffer.concat([Buffer.from([10, 0, 0]), write(value)]);

test("skipping what isn't wanted lands on what is", () => {
  const level = { Blocks: new Uint8Array(300), Heights: new Int32Array([1, 2, 3]), Sections: [{ Data: new Uint8Array([1, 2]) }], Name: "x", xPos: -3, Deep: { a: { b: 1 } }, zPos: 7 };
  const body = deflateSync(root({ Extra: new Uint8Array(9), Level: level }));
  const region = Buffer.alloc(8192 + 4096);
  region.writeUInt32BE((2 << 8) | 1, 5 * 4);
  region.writeUInt32BE(body.length + 1, 8192);
  region[8196] = 2;
  body.copy(region, 8197);
  expect([...readRegion(region, (key) => key.endsWith("Pos"))]).toEqual([{ index: 5, level: { xPos: -3, zPos: 7 } }]);
  region.fill(0xff, 8197, 8210);
  expect([...readRegion(region, () => true)]).toEqual([{ index: 5, level: undefined }]);
});
