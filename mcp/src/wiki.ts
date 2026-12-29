// The GTNH wiki, read live. Only its normal pages and its list of pages: its robots.txt asks programs to leave the search
// and the API alone. What gets sent is the name of a page, never the question.
import { gunzipSync } from 'node:zlib'
import { COMMON, stem, words } from './guides.js'

const HOST = 'wiki.gtnewhorizons.com'
/** Where Miraheze, which hosts the wiki, keeps its pictures and the list of its pages. */
const FILES = 'static.wikitide.net'
const LARGEST = 8_000_000
/** Pages about the wiki itself. */
const INSIDE =
  /^(special|user|user talk|talk|template|template talk|module|module talk|file|category|mediawiki|help|gt new horizons)(_| )*:/i

export type WikiPage = {
  title: string
  url: string
  text: string
  edited?: string
  pictures: WikiPicture[]
}
export type WikiPicture = { file: string; caption: string; url: string }
type Listed = { title: string; edited: string }

const urlOf = (title: string) =>
  `https://${HOST}/wiki/${encodeURIComponent(title.replace(/ /g, '_'))
    .replace(/%2F/g, '/')
    .replace(/%3A/g, ':')
    .replace(/[()']/g, (char) => `%${char.charCodeAt(0).toString(16)}`)}`

/** A link to a wiki page, or undefined for any other. */
export function wikiLink(to: string): string | undefined {
  const url = URL.parse(to)
  return url?.protocol === 'https:' &&
    url.host === HOST &&
    !url.username &&
    url.pathname.startsWith('/wiki/') &&
    !url.search
    ? url.href
    : undefined
}

export class Wiki {
  private list?: Promise<Listed[]>

  constructor(
    private readonly get: (url: string, init: RequestInit) => Promise<Response> = fetch,
  ) {}

  private async load(url: string): Promise<Response> {
    for (let hops = 0, to = new URL(url); hops < 4; hops++) {
      if (to.protocol !== 'https:' || (to.host !== HOST && to.host !== FILES))
        throw new Error(`The wiki sent us somewhere else, to ${to.host}`)
      const response = await this.get(to.href, {
        redirect: 'manual',
        signal: AbortSignal.timeout(15_000),
        headers: { 'User-Agent': 'Mozilla/5.0 (compatible; GTNH wiki reader)' },
      }).catch((error: Error) => {
        throw new Error(
          `The wiki can't be reached: ${error.name === 'TimeoutError' ? 'no answer in 15 seconds' : error.message}`,
        )
      })
      const next =
        response.status >= 300 && response.status < 400 && response.headers.get('location')
      if (!next) return response
      to = new URL(next, to)
    }
    throw new Error('The wiki keeps sending us around in circles')
  }

  private async body(response: Response): Promise<Buffer> {
    const bytes = Buffer.from(await response.arrayBuffer())
    if (bytes.length > LARGEST) throw new Error("That's too big to read")
    // The list comes packed, and some servers unpack it on the way.
    return bytes[0] === 0x1f && bytes[1] === 0x8b
      ? gunzipSync(bytes, { maxOutputLength: LARGEST })
      : bytes
  }

  private async sitemap(url: string): Promise<string> {
    const response = await this.load(url)
    if (!response.ok) throw new Error(`The wiki's list of pages didn't load (${response.status})`)
    return (await this.body(response)).toString('utf8')
  }

  titles(): Promise<Listed[]> {
    this.list ??= (async () => {
      const index = await this.sitemap(`https://${HOST}/sitemap.xml`)
      const lists = await Promise.all(
        [...index.matchAll(/<sitemap>[\s\S]*?<loc>([^<]+)/g)]
          .slice(0, 10)
          .map(([, url]) => this.sitemap(unescape(url!))),
      )
      return lists.flatMap((list) =>
        [...list.matchAll(/<url>\s*<loc>([^<]+)<\/loc>(?:\s*<lastmod>([^<]+))?/g)].flatMap(
          ([, loc, edited = '']) => {
            const title = decode(new URL(unescape(loc!)).pathname.replace(/^\/wiki\//, '')).replace(
              /_/g,
              ' ',
            )
            return INSIDE.test(title) ? [] : [{ title, edited: edited.slice(0, 10) }]
          },
        ),
      )
    })()
    this.list.catch(() => (this.list = undefined))
    return this.list
  }

  /** Finds pages by their titles, which is all there is to search. EBF finds Electric Blast Furnace, and platinum finds Plat Line. */
  async search(text: string, limit: number): Promise<Listed[]> {
    const all = [...new Set(words(text))]
    const asked = (
      all.some((word) => !COMMON.has(word)) ? all.filter((word) => !COMMON.has(word)) : all
    ).map(stem)
    return (await this.titles())
      .map((page) => {
        const title = words(page.title)
        const initials = title.length > 1 ? title.map((word) => word[0]).join('') : ''
        const stems = title.map(stem)
        const like = (word: string) =>
          stems.includes(word) || word === initials
            ? 1
            : word.length > 3 &&
                stems.some(
                  (each) => each.length > 3 && (each.startsWith(word) || word.startsWith(each)),
                )
              ? 0.6
              : 0
        const score = asked.reduce((sum, word) => sum + like(word), 0)
        // Of two that fit as well, the one with less else in its title. Changelogs only when nothing else fits.
        return {
          page,
          score:
            score && (score - title.length * 0.03) * (page.title.startsWith('Version ') ? 0.5 : 1),
        }
      })
      .filter(({ score }) => score > 0)
      .sort((a, b) => b.score - a.score)
      .slice(0, limit)
      .map(({ page }) => page)
  }

  /** One of a page's pictures, by its file or by words from what's under it. */
  async picture(page: WikiPage, asked: string): Promise<WikiPicture & { bytes: Buffer }> {
    const wanted = asked.trim().toLowerCase()
    const found =
      page.pictures.find(({ file }) => file.toLowerCase() === wanted) ??
      page.pictures.find(({ file, caption }) => `${file} ${caption}`.toLowerCase().includes(wanted))
    if (!found)
      throw new Error(
        page.pictures.length
          ? `${page.title} has no picture "${asked}". It has: ${page.pictures.map(({ file, caption }) => (caption ? `${file} (${caption})` : file)).join('; ')}`
          : `${page.title} has no pictures`,
      )
    const response = await this.load(found.url)
    if (!response.ok) throw new Error(`The picture didn't load (${response.status})`)
    return { ...found, bytes: await this.body(response) }
  }

  /** @param asked a title, a short name the wiki knows such as EBF, or a link to a page */
  async page(asked: string): Promise<WikiPage> {
    let title = asked.trim()
    if (/^https?:/i.test(title)) {
      const link = wikiLink(title.replace(/^http:/i, 'https:'))
      if (!link) throw new Error(`This only reads pages on ${HOST}/wiki/`)
      title = decode(new URL(link).pathname.slice('/wiki/'.length))
    }
    title = title
      .replace(/#.*$/, '')
      .replace(/[\s_]+/g, ' ')
      .trim()
    if (!title || title.length > 120) throw new Error('Give the title of a page, from a search')
    if (INSIDE.test(title))
      throw new Error(
        'That page is about the wiki itself, and this only reads the ones about the game',
      )
    const response = await this.load(urlOf(title))
    if (response.status === 404) {
      const close = await this.search(title, 5).catch(() => [])
      throw new Error(
        `The wiki has no page "${title}".${close.length ? ` Closest: ${close.map((page) => page.title).join('; ')}` : ''}`,
      )
    }
    if (!response.ok)
      throw new Error(`The wiki didn't give the page (${response.status}). Go on without it`)
    return readPage((await this.body(response)).toString('utf8'), title)
  }
}

type Element = { tag: string; attributes: string; kids: (Element | string)[] }

const VOID = new Set('area base br col embed hr img input link meta source track wbr'.split(' '))
const DROPPED = new Set(
  'script style link meta noscript annotation annotation-xml template svg audio video iframe form input button'.split(
    ' ',
  ),
)
/** Menus, edit links and lists of links to other pages. Nor anything a visitor wouldn't see. */
const UNSEEN =
  /\bclass="[^"]*\b(mw-editsection|toc|navbox|mw-cite-backlink|noprint|mw-empty-elt|printfooter|catlinks)\b|\bstyle="[^"]*(display:\s*none|visibility:\s*hidden|font-size:\s*0(?![.\d]))|\shidden(?=[\s=]|$)|\bid="toc"/i
const BLOCK = new Set(
  'p div section article blockquote center figure figcaption dl dt dd table tbody hr details summary'.split(
    ' ',
  ),
)

const NAMED: Record<string, string> = {
  amp: '&',
  lt: '<',
  gt: '>',
  quot: '"',
  apos: "'",
  nbsp: ' ',
  times: '×',
  minus: '−',
  ndash: '–',
  mdash: '—',
  deg: '°',
}
const decode = (text: string) => {
  try {
    return decodeURIComponent(text)
  } catch {
    return text
  }
}
const unescape = (text: string) =>
  text.replace(
    /&(?:#(\d{1,7})|#x([\da-f]{1,6})|(\w+));/gi,
    (whole, decimal?: string, hex?: string, name?: string) => {
      const code = decimal ? Number(decimal) : hex ? Number.parseInt(hex, 16) : undefined
      return code === undefined
        ? (NAMED[name!.toLowerCase()] ?? whole)
        : code <= 0x10ffff
          ? String.fromCodePoint(code)
          : ''
    },
  )

function parse(html: string): Element {
  const top: Element = { tag: '', attributes: '', kids: [] }
  const open = [top]
  const tokens =
    /<!--[\s\S]*?-->|<(script|style)\b[\s\S]*?<\/\1\s*>|<(\/?)([a-z][\w:-]*)((?:"[^"]*"|'[^']*'|[^>"'])*)>|[^<]+|</gi
  for (const [whole, raw, closing, name, attributes = ''] of html.matchAll(tokens)) {
    if (raw || whole.startsWith('<!--')) continue
    if (!name) {
      open.at(-1)!.kids.push(unescape(whole))
      continue
    }
    const tag = name.toLowerCase()
    if (closing) {
      const at = open.findLastIndex((each) => each.tag === tag)
      if (at > 0) open.length = at
      continue
    }
    const element: Element = { tag, attributes, kids: [] }
    open.at(-1)!.kids.push(element)
    if (!VOID.has(tag) && !attributes.endsWith('/')) open.push(element)
  }
  return top
}

function find(from: Element, fits: (element: Element) => boolean): Element | undefined {
  for (const kid of from.kids) {
    if (typeof kid === 'string') continue
    const found = fits(kid) ? kid : find(kid, fits)
    if (found) return found
  }
  return undefined
}

const attribute = (element: Element, name: string) =>
  unescape(new RegExp(`(?:^|\\s)${name}="([^"]*)"`, 'i').exec(element.attributes)?.[1] ?? '')
const one = (text: string) => text.replace(/\s+/g, ' ').trim()
const isA = (tag: string) => (kid?: Element | string) => typeof kid === 'object' && kid.tag === tag
/** Two formulas in a row are two lines on the page. */
const inside = (element: Element, list = ''): string =>
  element.kids
    .map(
      (kid, at, all) =>
        (isA('math')(kid) && isA('math')(all[at - 1]) ? '\n' : '') + write(kid, list),
    )
    .join('')
const has = (name: string) => (element: Element) =>
  new RegExp(`\\bclass="[^"]*(?<![\\w-])${name}(?![\\w-])`).test(element.attributes)

/** @param list how far in the list around it is */
function write(node: Element | string, list = ''): string {
  if (typeof node === 'string') return node.replace(/\s+/g, ' ')
  const { tag, attributes } = node
  if (DROPPED.has(tag) || UNSEEN.test(attributes)) return ''
  if (tag === 'br') return '\n'
  if (isPicture(node)) return `(Picture: ${fileOf(node)}) `
  // The box beside a page. Its labels are headings, and would drown out the real ones.
  if (has('pi-data')(node)) {
    const [label, value] = [find(node, has('pi-data-label')), find(node, has('pi-data-value'))].map(
      (part) => (part ? one(inside(part).replace(/^\s*#+ /, '')) : ''),
    )
    return value ? `\n${label ? `${label}: ` : ''}${value}\n` : ''
  }
  if (has('pi-item')(node) && /^h\d$/.test(tag)) return `\n${one(inside(node))}\n`
  if (/^h[1-6]$/.test(tag)) return `\n\n${'#'.repeat(Number(tag[1]))} ${one(inside(node))}\n\n`
  if (tag === 'table') return table(node)
  if (tag === 'pre') return `\n\`\`\`\n${plainText(node).replace(/^\n+|\s+$/g, '')}\n\`\`\`\n`
  if (tag === 'ul' || tag === 'ol') {
    let count = 0
    return `\n${node.kids.map((kid) => (typeof kid !== 'string' && kid.tag === 'li' ? `${list}${tag === 'ol' ? `${++count}.` : '-'} ${inside(kid, `${list}  `).trim()}\n` : write(kid, list))).join('')}`
  }
  if (tag === 'sup') return /\breference\b/.test(attributes) ? inside(node) : `^${inside(node)}`
  // Formulas.
  const parts = () =>
    node.kids.filter((kid) => typeof kid !== 'string' || kid.trim()).map((kid) => write(kid))
  if (tag === 'mfrac') return `(${parts().join(')/(')})`
  if (tag === 'msup') return parts().join('^')
  if (tag === 'msqrt') return `√(${inside(node)})`
  const text = inside(node, list)
  return BLOCK.has(tag) ? `\n${text}\n` : text
}

const plainText = (node: Element | string): string =>
  typeof node === 'string' ? node : node.tag === 'br' ? '\n' : node.kids.map(plainText).join('')

/** The wiki's own pictures for good and bad. */
const SIGNS: Record<string, string> = { Buff: '+', Nerf: '-' }

/** What a cell with only a picture shows, going by its file. */
function picture(cell: Element): string {
  const image = find(cell, isA('img'))
  const file = image && fileOf(image).replace(/\.\w+$/, '')
  return image && file !== undefined
    ? attribute(image, 'alt') || SIGNS[file] || file.replace(/_/g, ' ')
    : ''
}

const fileOf = (image: Element) =>
  decode(/\/([^/]+\.\w+)(?:\/[^/]*)?$/.exec(attribute(image, 'src'))?.[1] ?? '')

/** One that shows something, and isn't an icon in the text. */
function isPicture(node: Element): boolean {
  const source = attribute(node, 'src')
  return (
    node.tag === 'img' &&
    Number(attribute(node, 'width')) >= 100 &&
    /^(https:)?\/\/static\.wikitide\.net\/gtnhwiki\//.test(source) &&
    /\.(png|jpe?g|webp|gif)$/i.test(source)
  )
}

/** Every picture once, in the page's order, each in its full size. */
function pictures(from: Element, caption = ''): WikiPicture[] {
  return from.kids.flatMap((kid) => {
    if (typeof kid === 'string' || DROPPED.has(kid.tag) || UNSEEN.test(kid.attributes)) return []
    if (isPicture(kid)) {
      const url = new URL(attribute(kid, 'src'), `https://${FILES}`).href.replace(
        /\/thumb\/(.+)\/[^/]+$/,
        '/$1',
      )
      return [{ file: fileOf(kid), caption: caption || attribute(kid, 'alt').slice(0, 200), url }]
    }
    const under = kid.tag === 'figure' && find(kid, isA('figcaption'))
    return pictures(kid, under ? one(inside(under)) : caption)
  })
}

/** A line for each row. A cell that covers several rows is said in each, since a row says little without its tier. */
function table(node: Element): string {
  const rows: Element[] = []
  let caption = ''
  const collect = (from: Element) => {
    for (const kid of from.kids) {
      if (typeof kid === 'string' || UNSEEN.test(kid.attributes)) continue
      if (kid.tag === 'tr') rows.push(kid)
      else if (kid.tag === 'caption') caption = one(inside(kid))
      else if (/^t(head|body|foot)$/.test(kid.tag)) collect(kid)
    }
  }
  collect(node)
  const cellsOf = (row: Element) =>
    row.kids.filter(
      (kid): kid is Element =>
        typeof kid !== 'string' && /^t[dh]$/.test(kid.tag) && !UNSEEN.test(kid.attributes),
    )
  // One that only puts things side by side.
  if (
    rows.some((row) =>
      cellsOf(row).some((cell) => find(cell, ({ tag }) => tag === 'table' || /^h[1-6]$/.test(tag))),
    )
  )
    return rows
      .map((row) =>
        cellsOf(row)
          .map((cell) => `\n${inside(cell)}\n`)
          .join(''),
      )
      .join('')
  const below: { text: string; left: number }[] = []
  const lines = rows.map((row) => {
    const line: string[] = []
    const fill = () => {
      for (let cell = below[line.length]; cell && cell.left > 0; cell = below[line.length]) {
        cell.left--
        line.push(cell.text)
      }
    }
    for (const cell of cellsOf(row)) {
      fill()
      const text = inside(cell).split('\n').map(one).filter(Boolean).join('; ') || picture(cell)
      const span = (name: string) => Math.min(200, Math.max(1, Number(attribute(cell, name)) || 1))
      for (let i = span('colspan'), first = true; i > 0; i--, first = false) {
        below[line.length] = { text: first ? text : '', left: span('rowspan') - 1 }
        line.push(first ? text : '')
      }
    }
    fill()
    return line.some(Boolean) ? line.join(' | ').replace(/[\s|]+$/, '') : ''
  })
  return `\n\n${[caption, ...lines].filter(Boolean).join('\n')}\n\n`
}

/** What a page says, as plain markdown. */
export function readPage(html: string, asked: string): WikiPage {
  const top = parse(html)
  const content = find(top, has('mw-parser-output'))
  if (!content) throw new Error('The wiki gave something else than a page. Go on without it')
  const heading = find(top, ({ attributes }) => /\bid="firstHeading"/.test(attributes))
  const title = (heading && one(inside(heading))) || asked
  const edited = /last edited on (\d{1,2} \w+ \d{4})/.exec(html)?.[1]
  const text = inside(content)
    .split('\n')
    .map((line) =>
      line
        .replace(/[ \t]+$/, '')
        .replace(/(\S) {2,}/g, '$1 ')
        .replace(/^ (?=\S)/, ''),
    )
    .join('\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim()
  const all = pictures(content)
  return {
    title,
    url: urlOf(title),
    text,
    pictures: all.filter(({ file }, at) => all.findIndex((each) => each.file === file) === at),
    ...(edited && { edited }),
  }
}
