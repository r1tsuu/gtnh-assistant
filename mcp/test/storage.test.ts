import { expect, test } from 'bun:test'
import { mkdtemp } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { Compound } from '../src/nbt.js'
import { Offline, type Store } from '../src/api.js'
import { Save, type Tile } from '../src/save.js'
import { ideas, sortRules } from '../src/storage.js'
import { once, type Place } from '../src/world.js'

class Fake extends Save {
  override itemIds = async () =>
    new Map([
      [1, 'minecraft:iron_block'],
      [2, 'minecraft:iron_ingot'],
      [4, 'StorageDrawers:upgradeCreative'],
    ])
}
const save = new Fake('/nowhere')
const holds = (nbt: Compound, id = 'x') =>
  save.contents({ dimension: 0, position: [0, 0, 0], id, nbt } satisfies Tile)

test('drawers, barrels and super chests in the save', async () => {
  const one = (id: number, Count: number) => ({ ItemStack: { id, Count: 1, Damage: 0 }, Count })
  expect(await holds({ Cap: 8, Slots: [one(1, 5000), {}, one(2, 0)] })).toEqual([
    { item: 'minecraft:iron_block@0', count: 5000 },
  ])
  // Before drawers kept whole stacks.
  expect(await holds({ Cap: 8, Slots: [{ Item: 2, Meta: 3, Count: 70 }] })).toEqual([
    { item: 'minecraft:iron_ingot@3', count: 70 },
  ])
  expect(
    await holds({
      Cap: 8,
      Upgrades: [{ id: 4, Damage: 1, Count: 1, Slot: 0 }],
      Slots: [one(1, 5)],
    }),
  ).toEqual([])
  const barrel = (more: Compound) => ({
    storage: { amount: 4000, maxstacks: 64, current_item: { id: 2, Count: 0, Damage: 0 }, ...more },
  })
  expect(await holds(barrel({}))).toEqual([{ item: 'minecraft:iron_ingot@0', count: 4000 }])
  expect(await holds(barrel({ alwaysProvide: 1 }))).toEqual([])
  expect(
    await holds({
      mItemCount: 900000,
      mItemStack: { id: 2, Count: 1, Damage: 0 },
      Inventory: [{ IntSlot: 1, id: 2, Count: 64, Damage: 0 }],
    }),
  ).toEqual([{ item: 'minecraft:iron_ingot@0', count: 900064 }])
})

test('linked chests count once, and the live one wins', () => {
  const place = (x: number, live: boolean, shared?: string): Place => ({
    dimension: 0,
    position: [x, 0, 0],
    block: 'x',
    items: [],
    live,
    ...(shared && { shared }),
  })
  expect(
    once([
      place(1, false, 'a'),
      place(2, true, 'a'),
      place(3, true, 'a'),
      place(4, true),
      place(5, false, 'b'),
    ]).map((each) => each.position[0]),
  ).toEqual([2, 4, 5])
})

test("the player's own sort rules, and what happens without the client", async () => {
  const dir = await mkdtemp(join(tmpdir(), 'sort-'))
  const never = () => Promise.reject(new Error('asked for looks'))
  expect((await sortRules(dir, never)).rules).toBeUndefined()
  const write = (names: string[]) =>
    Bun.write(
      join(dir, 'config/bogosorter/sortRulesConfig.json'),
      JSON.stringify({
        ItemSortRules: names.map((name) => ({ name, inverted: name === 'id' })),
        NbtSortRules: [],
      }),
    )
  await write(['mod', 'id'])
  expect((await sortRules(dir, never)).rules).toEqual({
    items: [
      { name: 'mod', inverted: false },
      { name: 'id', inverted: true },
    ],
    nbt: [],
  })
  await write(['color', 'id'])
  expect((await sortRules(dir, async () => ({ a: { color: 1, name: 'A' } }))).rules?.looks).toEqual(
    { a: { color: 1, name: 'A' } },
  )
  const offline = await sortRules(dir, () =>
    Promise.reject(new Offline("The client isn't running")),
  )
  expect(offline.rules?.items.map((rule) => rule.name)).toEqual(['id'])
  expect(offline.about).toContain('may still change')
})

test('ten stacks of cobblestone want a barrel', () => {
  const cobble = { item: 'minecraft:cobblestone@0', name: 'Cobblestone' }
  const chest: Store = {
    positions: [[0, 64, 0]],
    name: 'Chest',
    slots: 27,
    free: 10,
    items: [
      { ...cobble, count: 640, slots: 10 },
      { item: 'x:sword@0', name: 'Sword', count: 9, slots: 9 },
    ],
  }
  const barrel: Store = {
    positions: [[5, 64, 0]],
    name: 'Barrel',
    slots: 1,
    free: 0,
    bulk: true,
    room: 0,
    items: [{ ...cobble, count: 10, room: 4086 }],
  }
  expect(ideas([chest]).slice(1)).toEqual([
    '- 640 Cobblestone (minecraft:cobblestone@0) take up 10 chest slots. A barrel or drawers for it would free them.',
  ])
  expect(ideas([chest, barrel])[1]).toContain(
    'The Barrel at 5, 64, 0 has it already, with room for 4086 more',
  )
  expect(ideas([{ ...chest, items: [{ ...cobble, count: 64, slots: 1 }] }])).toEqual([])
  expect(ideas([{ ...chest, free: 2, items: [] }])[1]).toContain('Only 2 of 27')
})
