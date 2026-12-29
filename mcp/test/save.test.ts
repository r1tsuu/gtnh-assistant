import { expect, test } from 'bun:test'
import { mkdir, mkdtemp } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { deflateSync } from 'node:zlib'
import { findDungeons, site } from '../src/dungeons.js'
import { readRegion } from '../src/nbt.js'
import { type Chunk, Save } from '../src/save.js'

const area = (x0: number, x1: number, z0: number, z1: number): Chunk[] => {
  const out: Chunk[] = []
  for (let x = x0; x <= x1; x++)
    for (let z = z0; z <= z1; z++) out.push({ x, z, populated: true, tiles: [] })
  return out
}
const spawner = (chunks: Chunk[], x: number, y: number, z: number) =>
  chunks
    .find((chunk) => chunk.x === x >> 4 && chunk.z === z >> 4)!
    .tiles.push({ dimension: 0, position: [x, y, z], id: 'MobSpawner', nbt: {} })

test('every chunk of a region has the same site, inside it', () => {
  for (const seed of [0n, 42n, -7234982374982374n]) {
    const at = site(seed, 16, -51, 0)
    expect(site(seed, 16, -1, 50)).toEqual(at)
    expect(at.x >> 4).toBeGreaterThanOrEqual(-51)
    expect(at.x >> 4).toBeLessThan(-51 + 39)
    expect(at.z >> 4).toBeGreaterThanOrEqual(0)
    expect(at.z >> 4).toBeLessThan(39)
  }
})

test('a dungeon needs both the site and the spawners', () => {
  const seed = 12345n
  const at = site(seed, 16, 0, 0)
  const chunks = area(0, 50, 0, 50)
  expect(findDungeons(chunks, seed, 16)).toMatchObject({ found: [], empty: [at] })
  for (let i = 0; i < 25; i++)
    spawner(chunks, at.x + 50 + (i % 5) * 10, 20 + Math.floor(i / 5) * 9, at.z - 40)
  const { found, empty } = findDungeons(chunks, seed, 16)
  expect(empty).toEqual([])
  expect(found).toMatchObject([{ x: at.x + 70, z: at.z - 40, spawners: 25, y: [20, 56] }])
})

/** Writes NBT, for tests: numbers are ints, `Uint8Array` a byte array, and `Int32Array` an int array. */
type Value = Int32Array | number | string | Uint8Array | Value[] | { [key: string]: Value }
const typeOf = (value: Value) =>
  typeof value === 'number'
    ? 3
    : typeof value === 'string'
      ? 8
      : value instanceof Uint8Array
        ? 7
        : value instanceof Int32Array
          ? 11
          : Array.isArray(value)
            ? 9
            : 10
const int = (value: number) => {
  const out = Buffer.alloc(4)
  out.writeInt32BE(value)
  return out
}
const string = (text: string) => Buffer.concat([Buffer.from([0, text.length]), Buffer.from(text)])
const write = (value: Value): Buffer => {
  if (typeof value === 'number') return int(value)
  if (typeof value === 'string') return string(value)
  if (value instanceof Uint8Array) return Buffer.concat([int(value.length), value])
  if (value instanceof Int32Array) return Buffer.concat([int(value.length), ...[...value].map(int)])
  if (Array.isArray(value))
    return Buffer.concat([
      Buffer.from([value.length ? typeOf(value[0]!) : 0]),
      int(value.length),
      ...value.map(write),
    ])
  return Buffer.concat([
    ...Object.entries(value).flatMap(([key, each]) => [
      Buffer.from([typeOf(each)]),
      string(key),
      write(each),
    ]),
    Buffer.from([0]),
  ])
}
const root = (value: Value) => Buffer.concat([Buffer.from([10, 0, 0]), write(value)])

test("skipping what isn't wanted lands on what is", () => {
  const level = {
    Blocks: new Uint8Array(300),
    Heights: new Int32Array([1, 2, 3]),
    Sections: [{ Data: new Uint8Array([1, 2]) }],
    Name: 'x',
    xPos: -3,
    Deep: { a: { b: 1 } },
    zPos: 7,
  }
  const body = deflateSync(root({ Extra: new Uint8Array(9), Level: level }))
  const region = Buffer.alloc(8192 + 4096)
  region.writeUInt32BE((2 << 8) | 1, 5 * 4)
  region.writeUInt32BE(body.length + 1, 8192)
  region[8196] = 2
  body.copy(region, 8197)
  expect([...readRegion(region, (key) => key.endsWith('Pos'))]).toEqual([
    { index: 5, level: { xPos: -3, zPos: 7 } },
  ])
  region.fill(0xff, 8197, 8210)
  expect([...readRegion(region, () => true)]).toEqual([{ index: 5, level: undefined }])
})

/** A region file with these chunks, by their place in it. */
function regionOf(chunks: Record<number, Value>): Buffer {
  const parts = [Buffer.alloc(8192)]
  let sector = 2
  for (const [index, level] of Object.entries(chunks)) {
    const body = deflateSync(root({ Level: level }))
    const size = Math.ceil((body.length + 5) / 4096)
    const part = Buffer.alloc(size * 4096)
    part.writeUInt32BE(body.length + 1, 0)
    part[4] = 2
    body.copy(part, 5)
    parts[0]!.writeUInt32BE((sector << 8) | size, Number(index) * 4)
    parts.push(part)
    sector += size
  }
  return Buffer.concat(parts)
}

test('biomes come from every kind of tag, and only from the chunks that were asked for', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'gtnh-biomes-'))
  await mkdir(join(dir, 'DIM7', 'region'), { recursive: true })
  const wide = new Uint8Array(512)
  // Biome 300, and 5 in the first block of the second row.
  for (let i = 0; i < 256; i++) wide.set([300 & 255, 300 >> 8], i * 2)
  wide.set([5, 0], 32)
  const region = regionOf({
    0: { Biomes16v2: wide, Biomes: new Uint8Array(256).fill(9) },
    1: { Biomes: new Uint8Array(256).fill(200) },
    33: { Biomes: new Uint8Array(256).fill(1) },
    2: { xPos: 2 },
  })
  await Bun.write(join(dir, 'DIM7', 'region', 'r.-1.0.mca'), region)
  const wanted = new Uint8Array(1024)
  for (const index of [0, 1, 2, 500]) wanted[index] = 1
  const found = await new Save(dir).biomes(
    7,
    new Map([
      ['-1,0', wanted],
      ['4,4', wanted],
    ]),
  )
  expect([...found.keys()]).toEqual(['-1,0'])
  const blocks = found.get('-1,0')!
  const at = (x: number, z: number) => blocks[z * 512 + x]! - 1
  expect([at(0, 0), at(15, 15), at(0, 1), at(1, 1), at(16, 0)]).toEqual([300, 300, 5, 300, 200])
  // Not in the save, not asked for, and nothing there.
  expect([at(32, 0), at(16, 16), at(200, 400)]).toEqual([-1, -1, -1])
})
