import { describe, expect, test } from 'bun:test'
import { gzipSync } from 'node:zlib'
import { readPage, Wiki, wikiLink } from '../src/wiki.js'

const at = 'https://wiki.gtnewhorizons.com'
const page = (body: string, title = 'A page') =>
  `<html><h1 id="firstHeading" class="firstHeading"><span>${title}</span></h1><div class="mw-content-ltr mw-parser-output">${body}</div><ul><li>This page was last edited on 24 December 2026, at 07:23.</li></ul></html>`
const text = (body: string) => readPage(page(body), 'x').text
const urls = [
  'Electric_Blast_Furnace',
  'Platinum_Line',
  'Large_Steam_Turbine',
  'Steam_Age',
  'Version_2.9.0_Steam',
  'Template:Steam',
  'User:Steam',
  'Ore_Generation_(Legacy)',
  'Module:A',
  'Tier_%26_Voltage',
]
const list = `<urlset>${urls.map((name) => `<url><loc>${at}/wiki/${name}</loc><lastmod>2026-11-20T00:00:00Z</lastmod></url>`).join('')}</urlset>`

/** A wiki without the internet, and what was asked of it. */
function fake(pages: Record<string, () => Response> = {}) {
  const asked: string[] = []
  const all: Record<string, () => Response> = {
    [`${at}/sitemap.xml`]: () =>
      new Response(
        `<sitemapindex><sitemap><loc>${at}/sitemaps/0.xml.gz</loc></sitemap></sitemapindex>`,
      ),
    [`${at}/sitemaps/0.xml.gz`]: () =>
      new Response(null, {
        status: 301,
        headers: { location: 'https://static.wikitide.net/0.xml.gz' },
      }),
    'https://static.wikitide.net/0.xml.gz': () => new Response(gzipSync(list)),
    ...pages,
  }
  const wiki = new Wiki(async (url) => {
    asked.push(url)
    return all[url]?.() ?? new Response('', { status: 404 })
  })
  return { wiki, asked }
}

describe('search', () => {
  const found = async (words: string) =>
    (await fake().wiki.search(words, 5)).map(({ title }) => title)
  test('goes by titles, initials and beginnings of words', async () => {
    expect(await found('EBF')).toEqual(['Electric Blast Furnace'])
    expect(await found('plat')).toEqual(['Platinum Line'])
    expect(await found('how do I set up a steam turbine?')).toEqual([
      'Large Steam Turbine',
      'Steam Age',
      'Version 2.9.0 Steam',
    ])
    expect(await found('voltage')).toEqual(['Tier & Voltage'])
    expect(await found('nuclear')).toEqual([])
  })

  test('the list is only read once', async () => {
    const { wiki, asked } = fake()
    await wiki.search('steam', 1)
    await wiki.search('ore', 1)
    expect(asked).toHaveLength(3)
  })
})

describe('page', () => {
  test('goes by title or link, and says the title it ended up at', async () => {
    const { wiki, asked } = fake({
      [`${at}/wiki/EBF`]: () => new Response(page('<p>Hot.</p>', 'Electric Blast Furnace')),
      [`${at}/wiki/Ore_Generation_%28Legacy%29`]: () =>
        new Response(page('<p>Old.</p>', 'Ore Generation (Legacy)')),
    })
    expect(await wiki.page('EBF')).toEqual({
      title: 'Electric Blast Furnace',
      url: `${at}/wiki/Electric_Blast_Furnace`,
      text: 'Hot.',
      edited: '24 December 2026',
      pictures: [],
    })
    expect((await wiki.page(`${at}/wiki/Ore_Generation_(Legacy)#Old`)).url).toBe(
      `${at}/wiki/Ore_Generation_%28Legacy%29`,
    )
    expect(asked).toHaveLength(2)
  })

  test('a missing one names the closest', async () => {
    await expect(fake().wiki.page('Steam Turbines')).rejects.toThrow(
      'no page "Steam Turbines". Closest: Large Steam Turbine',
    )
  })

  test('never leaves the wiki', async () => {
    const { wiki, asked } = fake({
      [`${at}/wiki/Away`]: () =>
        new Response(null, { status: 302, headers: { location: 'https://example.com/' } }),
    })
    await expect(wiki.page('https://example.com/wiki/EBF')).rejects.toThrow('only reads pages on')
    await expect(wiki.page('Special:Search/ebf')).rejects.toThrow('about the wiki itself')
    await expect(wiki.page('Away')).rejects.toThrow('somewhere else, to example.com')
    expect(asked).toEqual([`${at}/wiki/Away`])
    // What could end a path stays part of the title.
    await wiki.page('A?action=raw&x=/../w').catch(() => {})
    expect(asked[1]).not.toContain('?')
    expect(asked.every((url) => !url.includes('example.com'))).toBe(true)
  })

  test("says when the wiki doesn't answer", async () => {
    await expect(
      new Wiki(async () => {
        throw new Error('no route')
      }).page('EBF'),
    ).rejects.toThrow("can't be reached: no route")
    await expect(
      new Wiki(async () => new Response('busy', { status: 503 })).page('EBF'),
    ).rejects.toThrow('(503)')
    await expect(
      new Wiki(async () => new Response('<p>Are you human?</p>')).page('EBF'),
    ).rejects.toThrow('something else than a page')
  })
})

describe('readPage', () => {
  test('keeps headings, lists and entities', () => {
    expect(
      text(
        '<div class="mw-heading"><h2 id="A">Parts<span class="mw-editsection">[edit]</span></h2></div><p>One &amp; <b>two</b>&#160;x&lt;y<br>three</p><ul><li>a<ol><li>b</li><li>c</li></ol></li><li>d</li></ul>',
      ),
    ).toBe('## Parts\n\nOne & two x<y\nthree\n\n- a\n  1. b\n  2. c\n- d')
  })

  test('leaves out what nobody sees', () => {
    expect(
      text(
        '<p>Seen</p><!-- a --><script>if (a < b) {}</script><div style="color:red;display: none">Move all items</div><span hidden>b</span><div class="navbox">c</div><style>.a>b{}</style>',
      ),
    ).toBe('Seen')
  })

  test('a cell over several rows is in each of them', () => {
    expect(
      text(
        '<table class="wikitable"><tbody><tr><th>Tier</th><th>Head</th><th>Speed</th></tr><tr><td rowspan="2">LV</td><td>Iron</td><td>6</td></tr><tr><td>Steel</td><td>7</td></tr><tr><td>MV</td><td colspan="2">None</td></tr></tbody></table>',
      ),
    ).toBe('Tier | Head | Speed\nLV | Iron | 6\nLV | Steel | 7\nMV | None')
  })

  test("tables that only place things don't count as tables", () => {
    expect(
      text(
        '<table><tr><td><h2>Left</h2><p>a</p></td><td><table><tr><td>b</td><td>c</td></tr></table></td></tr></table>',
      ),
    ).toBe('## Left\n\na\n\nb | c')
  })

  test('good and bad signs, formulas and the box on the side', () => {
    expect(
      text(
        '<table><tr><td><img src="//x/thumb/6/6e/Buff.png/16px-Buff.png"></td><td>Cheap</td></tr><tr><td><img src="//x/5/5f/Nerf.png"></td><td>Slow</td></tr></table>',
      ),
    ).toBe('+ | Cheap\n- | Slow')
    expect(
      text(
        '<p><math><mi>a</mi><mo>=</mo><mfrac><mn>1</mn><mn>2</mn></mfrac></math><math><mi>b</mi></math></p>',
      ),
    ).toBe('a=(1)/(2)\nb')
    expect(
      text(
        '<aside class="portable-infobox"><h2 class="pi-item pi-title">EBF</h2><div class="pi-item pi-data"><h3 class="pi-data-label">Tier</h3><div class="pi-data-value pi-font">LV</div></div></aside><p>x</p>',
      ),
    ).toBe('EBF\n\nTier: LV\n\nx')
  })
})

describe('pictures', () => {
  const image = (src: string, width: number) => `<img src="${src}" width="${width}" height="80">`
  const figure = `<figure><a href="/wiki/File:EBF_(two).png">${image('//static.wikitide.net/gtnhwiki/thumb/f/f3/EBF_%28two%29.png/175px-EBF_%28two%29.png', 175)}</a><figcaption>Shared <b>walls</b></figcaption></figure>`
  const file = 'https://static.wikitide.net/gtnhwiki/f/f3/EBF_%28two%29.png'

  test('are named in the text, once each, without icons or ones from elsewhere', () => {
    const found = readPage(
      page(
        `${figure}${figure}${image('//static.wikitide.net/gtnhwiki/1/11/Icon.png', 16)}${image('https://example.com/gtnhwiki/1/11/Big.png', 300)}`,
      ),
      'x',
    )
    expect(found.pictures).toEqual([{ file: 'EBF_(two).png', caption: 'Shared walls', url: file }])
    expect(found.text).toContain('(Picture: EBF_(two).png)\nShared walls')
    expect(found.text).not.toContain('Big')
  })

  test('load in full size, by name or caption', async () => {
    const { wiki, asked } = fake({ [file]: () => new Response('png') })
    const from = readPage(page(figure), 'x')
    expect((await wiki.picture(from, 'shared walls')).bytes.toString()).toBe('png')
    expect((await wiki.picture(from, 'ebf_(two).PNG')).file).toBe('EBF_(two).png')
    expect(asked).toEqual([file, file])
    await expect(wiki.picture(from, 'nope')).rejects.toThrow('It has: EBF_(two).png (Shared walls)')
  })
})

test('only real wiki pages count as wiki links', () => {
  expect(wikiLink(`${at}/wiki/EBF#Usage`)).toBe(`${at}/wiki/EBF#Usage`)
  for (const other of [
    'http://wiki.gtnewhorizons.com/wiki/EBF',
    'https://a@wiki.gtnewhorizons.com/wiki/EBF',
    `${at}/w/api.php`,
    `${at}/wiki/EBF?action=edit`,
    'https://example.com/wiki/EBF',
    'javascript:alert(1)',
    'EBF',
  ])
    expect(wikiLink(other)).toBeUndefined()
})
