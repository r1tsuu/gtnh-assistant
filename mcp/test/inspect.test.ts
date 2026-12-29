import { expect, test } from 'bun:test'
import { mkdir, mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { gzipSync } from 'node:zlib'
import {
  at,
  type Data,
  describe as show,
  find,
  outline,
  plain,
  saveFile,
  saveFiles,
} from '../src/inspect.js'

test("stacks get their item's key, and long bytes only their size", () => {
  const ids = new Map([[264, 'minecraft:diamond']])
  const data = plain(
    {
      Items: [{ id: 264, Damage: 0, Count: 3 }],
      raw: Buffer.alloc(100),
      few: Buffer.from([1, 255]),
      id: 'Chest',
    },
    ids,
  )
  expect(data).toEqual({
    Items: [{ item: 'minecraft:diamond@0', id: 264, Damage: 0, Count: 3 }],
    raw: '100 bytes',
    few: [1, 255],
    id: 'Chest',
  })
})

test('an outline is as deep as fits', () => {
  expect(outline({ a: 1, b: 'x' })).toBe('{a: 1, b: "x"}')
  expect(outline({ a: { b: { c: [1, 2] } }, big: 5n })).toBe('a:\n  b:\n    c: [1, 2]\nbig: 5')
  const big: Data = {
    rain: 1,
    many: Array.from({ length: 200 }, (_, i) => ({ name: `number ${i}`, text: 'x'.repeat(200) })),
  }
  expect(outline(big)).toBe('rain: 1\nmany: [200 entries, the first has name, text]')
  expect(outline(at(big, 'many/7'))).toContain('number 7')
  expect(
    outline(Object.fromEntries(Array.from({ length: 3000 }, (_, i) => [`key${i}`, i]))).length,
  ).toBeLessThan(7200)
})

test("a path goes deeper, also through keys with a slash, and says what there is when it's wrong", () => {
  const data: Data = { ForgeData: { 'a/b': { c: 7 }, a: 1 }, list: [{ x: 1 }] }
  expect(at(data, 'ForgeData/a/b/c')).toBe(7)
  expect(at(data, '/list/0/x')).toBe(1)
  expect(() => at(data, 'ForgeData/nope')).toThrow('a/b, a')
  expect(() => at(data, 'list/0/x/y')).toThrow('nothing inside')
})

test('a search looks at keys and values', () => {
  const data: Data = {
    Data: { raining: 1, rainTime: 500 },
    mod: [{ name: 'Heavy Rain' }, { name: 'sun' }],
  }
  expect(find(data, 'RAIN')).toBe('Data/raining: 1\nData/rainTime: 500\nmod/0/name: "Heavy Rain"')
  expect(find(data, 'rain heavy')).toBe('mod/0/name: "Heavy Rain"')
  expect(find(data, 'snow')).toContain('Nothing')
  expect(show(data, 'mod', 'rain')).toBe('0/name: "Heavy Rain"')
})

test('save files: NBT, JSON and text, and nothing outside the world', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'inspect-'))
  try {
    const world = join(dir, 'World')
    await mkdir(join(world, 'region'), { recursive: true })
    // {day: 5s}
    await Bun.write(
      join(world, 'data', 'moon.dat'),
      gzipSync(Buffer.from([10, 0, 0, 2, 0, 3, 100, 97, 121, 0, 5, 0])),
    )
    await Bun.write(join(world, 'stats.json'), '{"jumps": 3}')
    await Bun.write(join(world, 'notes.txt'), 'one\ntwo')
    await Bun.write(join(world, 'odd.bin'), new Uint8Array([200, 0, 1]))
    await Bun.write(join(world, 'region', 'r.0.0.mca'), 'chunks')
    await Bun.write(join(dir, 'secret.txt'), 'no')
    expect((await saveFiles(world)).map(({ name }) => name)).toEqual([
      'data/moon.dat',
      'notes.txt',
      'odd.bin',
      'stats.json',
    ])
    const read = async (name: string) => (await saveFile(world, name, new Map())).data
    expect(await read('data/moon.dat')).toEqual({ day: 5 })
    expect(await read('stats.json')).toEqual({ jumps: 3 })
    expect(await read('notes.txt')).toEqual(['one', 'two'])
    expect(read('odd.bin')).rejects.toThrow('format')
    expect(read('../secret.txt')).rejects.toThrow("world's folder")
    expect(read('gone.dat')).rejects.toThrow('no file')
  } finally {
    await rm(dir, { recursive: true })
  }
})
