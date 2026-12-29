import { describe as group, expect, test } from 'bun:test'
import { describe, Reply, textParts } from '../src/reply.js'

const shown = (text: string, finished = true) => textParts(text, finished).map((part) => part.text)

group('textParts', () => {
  test('cuts at blank lines, but keeps lists, code and details whole', () => {
    expect(shown('One.\n\nTwo.')).toEqual(['One.', 'Two.'])
    expect(shown('1. a\n\n2. b\n\n   more\n\nAfter')).toEqual(['1. a\n\n2. b\n\n   more', 'After'])
    expect(shown('```\na\n\nb\n```\n\nAfter')).toEqual(['```text\na\n\nb\n```', 'After'])
    // Or GuideNH guesses one, and shows a sentence as YAML.
    expect(shown('Copy this:\n```\nDo: it\n```\n\n~~~json\n{}\n~~~')).toEqual([
      'Copy this:\n```text\nDo: it\n```',
      '~~~json\n{}\n~~~',
    ])
    expect(shown('````\n```\nin it\n```\n````')).toEqual(['````text\n```\nin it\n```\n````'])
    expect(shown('```', false)).toEqual(['```'])
    expect(shown('<details>\n<summary>S</summary>\n\nIn\n\n</details>\n\nAfter')).toEqual([
      '<details>\n<summary>S</summary>\n\nIn\n\n</details>',
      'After',
    ])
  })

  test('escapes what GuideNH would read as code', () => {
    expect(shown('a < b {c} <Foo />')).toEqual(['a \\< b \\{c\\} \\<Foo />'])
    expect(shown('`a < {b}` and \\<')).toEqual(['`a < {b}` and \\<'])
    expect(shown('<RecipesFor id="minecraft:brick" limit="1" />')).toEqual([
      '<RecipesFor id="minecraft:brick" limit="1" />',
    ])
  })

  test('turns item keys into items', () => {
    expect(shown('Take 3 [[gregtech:gt.metaitem.01@11305]].')).toEqual([
      'Take 3 <ItemLink id="gregtech:gt.metaitem.01:11305" showIcon="left" />.',
    ])
  })

  test("turns formulas into GuideNH's, smaller when they're long", () => {
    expect(shown('$$\\frac{a}{b} < 50%$$')).toEqual(['<Latex formula="\\frac{a}{b} \\lt 50\\%" />'])
    expect(shown('So <Latex formula="a^2" /> it is')).toEqual(['So <Latex formula="a^2" /> it is'])
    expect(shown(`$$\\text{${'a'.repeat(128)}}$$`)[0]).toContain('scale="0.50"')
    // It would show nothing.
    expect(shown('$$\\frac{a}{b$$')).toEqual(['`\\frac{a}{b`'])
    expect(shown('costs 5$ or $$')).toEqual(['costs 5$ or $$'])
  })

  test("holds back what isn't whole yet", () => {
    expect(shown('So $$\\frac{a', false)).toEqual(['So'])
    expect(shown('So $$a$', false)).toEqual(['So'])
    expect(shown('See <RecipesFor id=', false)).toEqual(['See'])
    expect(shown('See [[minecraft:br', false)).toEqual(['See'])
    expect(shown('**Bo', false)).toEqual(['**Bo**'])
    expect(shown('run `x', false)).toEqual(['run `x`'])
    expect(shown('Hi\n\n<details>\n<summary>S</summary>\n\nIn', false)).toEqual(['Hi'])
    expect(shown('| a | b |\n| -', false)).toEqual([])
    expect(shown('| a | b |\n| --- | --- |\n| 1 | 2 |\n| 3', false)).toEqual([
      '| a | b |\n| --- | --- |\n| 1 | 2 |',
    ])
  })
})

test('a finished part never changes while the rest streams in', () => {
  const text =
    'Sure, a < b.\n\n- **one** [[minecraft:stone@0]]\n- two\n\n| a | b |\n| --- | --- |\n| 1 | `2` |\n\n<details>\n<summary>S</summary>\n\n<RecipesFor id="minecraft:brick" limit="1" />\n\n</details>\n\nDone.'
  let before: string[] = []
  for (let i = 1; i <= text.length; i++) {
    const now = shown(text.slice(0, i), false)
    expect(now.length).toBeGreaterThanOrEqual(before.length)
    expect(now.slice(0, Math.max(0, before.length - 1))).toEqual(before.slice(0, -1))
    before = now
  }
  expect(before).toEqual(shown(text, true))
})

test('tool calls go between the text, and repeated ones show once', () => {
  const reply = new Reply()
  reply.write('Looking.')
  reply.call('1', { name: 'mcp__gtnh__list_containers', input: {} })
  reply.call('2', { name: 'mcp__gtnh__list_containers', input: {} })
  reply.call('3', { name: 'mcp__gtnh__sort_containers', input: {} })
  reply.write('Done')
  reply.finish()
  expect(reply.parts()).toEqual([
    { kind: 'text', text: 'Looking.' },
    {
      kind: 'tool',
      text: '3 steps: Looked in your chests, Sorted chests',
      steps: ['Looked in your chests', 'Looked in your chests', 'Sorted chests'].map((text) => ({
        text,
        since: expect.any(Number),
      })),
    },
    { kind: 'text', text: 'Done' },
  ])
})

test('a view goes where it was made, and stays the same object', () => {
  const reply = new Reply()
  reply.write('Here it is.')
  reply.call('1', { name: 'mcp__gtnh__show_here', input: {} })
  reply.show({ title: 'EBF', scene: '<X />' } as { title: string })
  reply.write('It needs 16 coils.')
  reply.finish()
  const parts = reply.parts()
  expect(parts).toEqual([
    { kind: 'text', text: 'Here it is.' },
    {
      kind: 'tool',
      text: 'Made a preview',
      steps: [{ text: 'Made a preview', since: expect.any(Number) }],
    },
    { kind: 'view', text: 'EBF', view: { scene: '<X />' } },
    { kind: 'text', text: 'It needs 16 coils.' },
  ])
  const view = (all: typeof parts) => all[2]!.kind === 'view' && all[2]!.view
  expect(view(reply.parts())).toBe(view(parts))
})

test('a question goes last, without a line that says it was asked', () => {
  const reply = new Reply()
  reply.write("Here's the plan.")
  reply.call('1', { name: 'mcp__gtnh__ask_user', input: {} })
  const ask = [
    { question: 'Move them?', options: [{ label: 'Yes' }, { label: 'No' }], many: false },
  ]
  reply.show({ title: 'Move them?', ask } as { title: string })
  reply.write('Nothing moved yet.')
  reply.finish()
  expect(reply.parts()).toEqual([
    { kind: 'text', text: "Here's the plan." },
    { kind: 'text', text: 'Nothing moved yet.' },
    { kind: 'view', text: 'Move them?', view: { ask } },
  ])
})

test("each step says what it's for, and how long it took once it's done", () => {
  const reply = new Reply()
  reply.call('1', {
    name: 'mcp__gtnh__plan_rate',
    input: { doing: 'Checking if one reactor is enough.' },
  })
  const running = reply.parts()
  reply.done('1')
  expect(running).toEqual([
    {
      kind: 'tool',
      text: 'Checking if one reactor is enough',
      steps: [{ text: 'Checking if one reactor is enough', since: expect.any(Number) }],
    },
  ])
  expect(reply.parts()).toMatchObject([{ steps: [{ took: expect.any(Number) }] }])
})

test("a call that failed isn't listed as done", () => {
  const reply = new Reply()
  reply.call('1', { name: 'mcp__gtnh__draw_map', input: {} })
  reply.failed('1')
  reply.write("There's no map yet.")
  reply.finish()
  expect(reply.parts()).toEqual([{ kind: 'text', text: "There's no map yet." }])
})

test('a place in the world becomes a link the mod knows', () => {
  expect(shown("In [Bob's (old) chest](at:100,64,200).")).toEqual([
    "In [Bob's (old) chest](https://at.invalid/0/100,64,200#Bob%27s%20%28old%29%20chest).",
  ])
  expect(shown('[**Ores**](at:1, 2, 3; -4,5,-6/-1)')).toEqual([
    '[**Ores**](https://at.invalid/-1/1,2,3;-4,5,-6#Ores)',
  ])
  expect(shown('[Mesa](near:100,64,-200) and [Fort](near:1,2,3/-1)')).toEqual([
    '[Mesa](https://at.invalid/0/100,64,-200?near#Mesa) and [Fort](https://at.invalid/-1/1,2,3?near#Fort)',
  ])
  expect(
    shown(
      '[EBF](at:4,64,-2 .. 1,67,-5;1,2,3?icon=gregtech:gt.blockmachines@1000) [Ore](near:1,2,3/-1?icon=a:b c:7)',
    ),
  ).toEqual([
    '[EBF](https://at.invalid/0/4,64,-2..1,67,-5;1,2,3?icon=gregtech%3Agt.blockmachines%401000#EBF) [Ore](https://at.invalid/-1/1,2,3?near&icon=a%3Ab%20c%407#Ore)',
  ])
  // Without an icon that makes sense, it's still a place.
  expect(shown('[Food](at:1,2,3?icon=bread)')).toEqual(['[Food](https://at.invalid/0/1,2,3#Food)'])
  expect(shown('[Ores](at:1,2)')).toEqual(['Ores'])
})

test("a quest's name opens it in the quest book", () => {
  const shown = (text: string) => {
    const reply = new Reply()
    reply.write(text)
    reply.finish()
    return reply.parts().map((part) => part.text)
  }
  expect(shown('Do [Steam Engine](quest:AAAAAAAAAAAAAAAAAAACWg==) next')).toEqual([
    'Do [Steam Engine](https://at.invalid/quest/AAAAAAAAAAAAAAAAAAACWg==) next',
  ])
  expect(shown('[a](quest:12) [b](quest:AAAAAAAAAAAAAAAAAAACWg/../x)')).toEqual(['a b'])
})

test("a link goes through when it's to a guide page, and is only its text otherwise", () => {
  const link = (text: string, finished = true) =>
    textParts(text, finished, new Set(['gregtech:power/cable.md'])).map((part) => part.text)
  expect(link('See [Cable {1}](gregtech:power/cable.md#loss).')).toEqual([
    'See [Cable \\{1\\}](gregtech:power/cable.md#loss).',
  ])
  expect(link('[EBF](https://wiki.gtnewhorizons.com/wiki/Electric_Blast_Furnace)')).toEqual([
    '[EBF](https://wiki.gtnewhorizons.com/wiki/Electric_Blast_Furnace)',
  ])
  expect(
    link(
      '[a](https://wiki.gtnewhorizons.com.evil.net/wiki/A) [b](http://wiki.gtnewhorizons.com/wiki/A) [c](https://wiki.gtnewhorizons.com/w/index.php?title=A)',
    ),
  ).toEqual(['a b c'])
  expect(link('See [this](https://example.com) or [that](gregtech:nope.md).')).toEqual([
    'See this or that.',
  ])
  expect(link('See [Cable](gregtech:pow', false)).toEqual(['See'])
})

test("an icon of its own goes in front of a vein's link", () => {
  expect(
    shown('| <ItemImage id="gregtech:gt.blockores2:810" /> [Redstone](at:-72,27,24) |'),
  ).toEqual([
    '| <ItemImage id="gregtech:gt.blockores2:810" /> [Redstone](https://at.invalid/0/-72,27,24#Redstone) |',
  ])
})

test('says which tool it looked at', () => {
  expect(describe({ name: 'tinker_tools', input: {} })).toBe("Looked at your Tinkers' tools")
  expect(describe({ name: 'tinker_tools', input: { make: 'pickaxe' } })).toBe(
    'Compared ways to make a pickaxe',
  )
  expect(describe({ name: 'tinker_tools', input: { tool: 'slot:4' } })).toBe(
    "Looked at your Tinkers' tools",
  )
  expect(describe({ name: 'watch', input: {} })).toBe('Watched a block for a while')
  expect(describe({ name: 'watch', input: { of: 'player' } })).toBe('Watched you for a while')
  expect(describe({ name: 'logs', input: { crash: 'latest' } })).toBe('Read a crash report')
})
