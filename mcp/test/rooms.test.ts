import { expect, test } from 'bun:test'
import { Items } from '../src/items.js'
import { placed, roomText, sharingText } from '../src/rooms.js'

const all = new Items(
  Object.entries({
    'gregtech:gt.blockmachines@7': 'Large Pipe',
    'minecraft:stone@0': 'Stone',
    'minecraft:wool@14': 'Red Wool',
    'minecraft:chest@0': 'Chest',
  }).map(([key, name]) => ({ key, name, ores: [] })),
)

test('blocks go where they are in the text', () => {
  const structure = placed(
    [['ab'], [' c', 'a']],
    {
      a: { block: 'Stone' },
      b: { block: 'minecraft:wool@14' },
      c: { block: 'gregtech:gt.blockmachines@7', facing: 'east' },
    },
    all,
  )
  expect(structure).toBe(
    '{size:[2,2,2],palette:[{Name:"minecraft:stone"},{Name:"minecraft:wool"},{Name:"gregtech:gt.blockmachines"}],blocks:[' +
      '{pos:[0,0,0],state:0,meta:0},{pos:[1,0,0],state:1,meta:14},' +
      '{pos:[1,1,0],state:2,meta:0,nbt:{id:"BaseMetaTileEntity",mID:7,mFacing:5s}},{pos:[0,1,1],state:0,meta:0}]}',
  )
})

test("a block's metadata doesn't have to be an item's", () => {
  expect(placed([['c']], { c: { block: 'minecraft:chest@2' } }, all)).toContain('state:0,meta:2')
  expect(() => placed([['c']], { c: { block: 'minecraft:chess@2' } }, all)).toThrow(
    'minecraft:chess',
  )
  expect(() => placed([['c']], { c: { block: 'gregtech:gt.blockmachines@700' } }, all)).toThrow()
})

test('only the pipe that is the source says so', () => {
  const pipe = 'gregtech:gt.blockmachines@7'
  const structure = placed([['Xx']], { X: { block: pipe, source: true }, x: { block: pipe } }, all)
  expect(structure.match(/gtnhAssistantSource:1b/g)).toHaveLength(1)
  expect(structure).toContain(
    'pos:[0,0,0],state:0,meta:0,nbt:{id:"BaseMetaTileEntity",mID:7,mFacing:2s,gtnh',
  )
})

test('what a machine needs comes along with its own data', () => {
  const block = 'gregtech:gt.blockmachines@7'
  const painted = placed([['p']], { p: { block, source: true, nbt: '{mColor:5b}' } }, all)
  expect(painted).toContain(
    'nbt:{id:"BaseMetaTileEntity",mID:7,mFacing:2s,gtnhAssistantSource:1b,mColor:5b}}',
  )
  expect(placed([['p']], { p: { block, nbt: '{mID:7}' } }, all)).toContain('nbt:{mID:7}}')
})

test('says what is wrong with the text', () => {
  const stone = { block: 'minecraft:stone' }
  expect(() => placed([['ab']], { a: stone }, all)).toThrow('"b" is in layers but not in palette')
  expect(() => placed([['a']], { ab: stone }, all)).toThrow('one character')
  expect(() => placed([[' ']], { a: stone }, all)).toThrow('no blocks')
})

test('where machines can share a wall', () => {
  const pair = { one: 'a@1', oneFacing: 'north', twoFacing: 'north' }
  expect(
    sharingText(
      [
        {
          ...pair,
          two: 'a@1',
          ways: [
            { shared: 6, at: [0, 3, 0] },
            { shared: 10, at: [-2, 0, 0] },
          ],
        },
        { ...pair, two: 'b@1', ways: [] },
      ],
      all,
    ),
  ).toEqual([
    'a@1 facing north and another one: -2,+0,+0 shares 10; +0,+3,+0 shares 6',
    'a@1 facing north and b@1 facing north: no wall in common',
  ])
})

test("a room's machines, with the controller first and what a hatch faces", () => {
  const [line] = roomText(
    [
      {
        item: 'grinder@1',
        from: [0, 0, 0],
        to: [2, 3, 2],
        forms: false,
        parts: [
          {
            item: 'bus@1',
            at: [0, 1, 0],
            facing: 'north',
            front: 'gregtech:gt.blockmachines@7',
            joined: false,
          },
          {
            item: 'hatch@1',
            at: [2, 1, 0],
            facing: 'north',
            front: 'gregtech:gt.blockmachines@7',
            joined: true,
          },
          { item: 'grinder@1', at: [1, 1, 0], facing: 'north' },
          ...Array.from({ length: 12 }, () => ({
            item: 'more@1',
            at: [0, 0, 0] as [number, number, number],
          })),
        ],
      },
    ],
    all,
  )
  expect(line).toStartWith(
    'grinder@1: 0,0,0 to 2,3,2, does NOT form here, though it does on its own. controller at 1,1,0 faces north; bus@1 at 0,1,0 faces north, onto Large Pipe, which does NOT connect to it; hatch@1 at 2,1,0 faces north, onto Large Pipe, connected;',
  )
  expect(line).toEndWith('; and 3 more')
})
