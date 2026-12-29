import { afterAll, describe, expect, test } from 'bun:test'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { deflateRawSync } from 'node:zlib'
import { excerpt, Guides, pageIds, parse, plain, readGuides } from '../src/guides.js'

const EBF = `---
item_ids:
  - gregtech:gt.blockmachines:1000
navigation:
  title: Electric Blast Furnace
---
# Electric Blast Furnace
<GameScene interactive={true}>
  <ImportStructureLib controller="gregtech:gt.blockmachines:1000" />
</GameScene>

The <ItemLink id="gregtech:gt.blockmachines:1000" showIcon="left" /> needs <Color color="#fff">heat</Color>. See [cables](../power/cable.md) and [home](/index.md#top).

## Building
<RecipesFor id="gregtech:gt.blockcasings:11" />
Leave the center empty.

### Hatches
One Muffler Hatch on top.

## Trouble
It stops when power runs out.
`
const CABLES =
  "---\nnavigation:\n  title: 'Cable Loss'\n---\n# Cable Loss\nCables lose power over distance. An electric furnace far away gets less.\n"

const page = parse('gregtech:multiblocks/electric_blast_furnace.md', EBF)
const names: Record<string, string> = {
  'gregtech:gt.blockmachines@1000': 'Electric Blast Furnace',
  'gregtech:gt.blockcasings@11': 'Heat Proof Machine Casing',
}
const text = plain(page, (key) => names[key] ?? key)

describe('a page', () => {
  test('has its title, without quotes', () => {
    expect(page.title).toBe('Electric Blast Furnace')
    expect(parse('a:b.md', CABLES).title).toBe('Cable Loss')
    expect(parse('a:b.md', '# Only a heading\n').title).toBe('Only a heading')
  })

  test("becomes text, with names, notes for what's only in the game, and whole links", () => {
    expect(text).toContain('(The page has a 3D model here of Electric Blast Furnace.)')
    expect(text).toContain(
      'The Electric Blast Furnace (gregtech:gt.blockmachines@1000) needs heat.',
    )
    expect(text).toContain('(The page shows a recipe for Heat Proof Machine Casing.)')
    expect(text).toContain('[cables](gregtech:power/cable.md) and [home](gregtech:index.md)')
    expect(text).not.toMatch(/<\/?[A-Z]/)
  })

  test('can be read by section, with the smaller headings under it', () => {
    const { text: part } = excerpt(text, 'building')
    expect(part).toStartWith('## Building')
    expect(part).toContain('Muffler')
    expect(part).not.toContain('Trouble')
    expect(() => excerpt(text, 'nope')).toThrow('Building; Hatches; Trouble')
  })

  test("says what it leaves out when it's long", () => {
    const { text: part, left } = excerpt(
      `# A\n${'x '.repeat(6000)}\n## B\n${'y '.repeat(6000)}\n## C\nz`,
    )
    expect(part).not.toContain('## B')
    expect(left).toEqual(['B', 'C'])
  })
})

describe('a search', () => {
  const guides = new Guides([
    parse('gregtech:power/cable_loss.md', CABLES),
    page,
    parse('gregtech:multiblocks/large_dragon.md', '# Large Dragon\n'),
  ])

  test('leaves out pages that only have a title', () =>
    expect(guides.search('dragon', 5)).toEqual([]))

  test('finds a page by its short name, and by words in the text', () => {
    expect(guides.search('EBF', 5).map(({ id }) => id)).toEqual([page.id])
    expect(guides.search('how does the electric blast furnace work', 5)[0]!.id).toBe(page.id)
    expect(guides.search('muffler hatches', 5)[0]).toMatchObject({
      id: page.id,
      section: 'Hatches',
      excerpt: 'One Muffler Hatch on top.',
    })
  })

  test('reads a page by ID or title, and suggests one for a wrong ID', () => {
    expect(guides.page('electric blast furnace')).toBe(page)
    expect(() => guides.page('gregtech:multiblocks/blast_furnace.md')).toThrow(page.id)
  })
})

/** Just enough of a zip: one file stored, the others packed. */
function zip(files: Record<string, string>): Buffer {
  const bodies: Buffer[] = []
  const list: Buffer[] = []
  let at = 0
  Object.entries(files).forEach(([path, content], i) => {
    const method = i ? 8 : 0
    const body = method ? deflateRawSync(content) : Buffer.from(content)
    const name = Buffer.from(path)
    const local = Buffer.alloc(30)
    local.writeUInt32LE(0x04034b50)
    local.writeUInt16LE(name.length, 26)
    const entry = Buffer.alloc(46)
    entry.writeUInt32LE(0x02014b50)
    entry.writeUInt16LE(method, 10)
    entry.writeUInt32LE(body.length, 20)
    entry.writeUInt16LE(name.length, 28)
    entry.writeUInt32LE(at, 42)
    bodies.push(local, name, body)
    list.push(entry, name)
    at += 30 + name.length + body.length
  })
  const directory = Buffer.concat(list)
  const end = Buffer.alloc(22)
  end.writeUInt32LE(0x06054b50)
  end.writeUInt32LE(directory.length, 12)
  end.writeUInt32LE(at, 16)
  return Buffer.concat([...bodies, directory, end])
}

describe("the pack's files", () => {
  const files = {
    'assets/gregtech/guidenh/_en_us/power/cable_loss.md': CABLES,
    'assets/gregtech/guidenh/_en_us/multiblocks/electric_blast_furnace.md': EBF,
    'assets/gregtech/guidenh/_en_us/multiblocks/templates/properties.md': 'x',
    'assets/gregtech/guidenh/_zh_cn/index.md': 'x',
    'pack.png': 'x',
  }
  const ids = ['gregtech:multiblocks/electric_blast_furnace.md', 'gregtech:power/cable_loss.md']
  const dir = mkdtempSync(join(tmpdir(), 'guides-'))
  afterAll(() => rmSync(dir, { recursive: true }))

  test('are read from the zip, and from a folder without one', async () => {
    const zipped = join(dir, 'zipped')
    await Bun.write(join(zipped, 'config/guidenh/DefaultGuide.zip'), zip(files))
    const folder = join(dir, 'folder')
    for (const [path, content] of Object.entries(files))
      await Bun.write(join(folder, 'config/guidenh/DefaultGuide', path), content)
    for (const client of [zipped, folder]) {
      expect([...(await pageIds(client))].sort()).toEqual(ids)
      expect((await readGuides(client)).map(({ title }) => title).sort()).toEqual([
        'Cable Loss',
        'Electric Blast Furnace',
      ])
    }
  })

  test('say so when there are none', async () => {
    expect(await pageIds(join(dir, 'none'))).toEqual(new Set())
    expect(readGuides(join(dir, 'none'))).rejects.toThrow('There are no guides')
  })
})
