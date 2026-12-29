// The guides the pack ships for GuideNH, read from the client's files. The game doesn't have to run.
import { readdir } from 'node:fs/promises'
import { join, posix } from 'node:path'
import { inflateRawSync } from 'node:zlib'

/** `id` is what a link to the page takes, such as gregtech:multiblocks/electric_blast_furnace.md. */
export type Page = { id: string; title: string; markdown: string }
export type Hit = { id: string; title: string; section: string; excerpt: string }
export type Naming = (key: string) => string

const PAGE = /^assets\/([^/]+)\/guidenh\/_en_us\/(.+\.md)$/i
const LONGEST = 14_000
export const COMMON = new Set(
  'a an and are as at be by can do does for from get how i in into is it make my of on or should the to up use what when where which why with work works you your'.split(
    ' ',
  ),
)

const idOf = (path: string) => {
  const [, mod, page] = PAGE.exec(path) ?? []
  // Pieces other pages are made of. They can't be opened.
  return mod && page && !/(^|\/)templates\//.test(page) ? `${mod}:${page}` : undefined
}

type Entry = { path: string; method: number; packed: number; at: number }

/** What's in a zip, from the list at its end, so the pictures in it are never read. */
async function entries(file: Bun.BunFile): Promise<Entry[]> {
  const bytes = async (from: number, to: number) =>
    Buffer.from(await file.slice(from, to).arrayBuffer())
  const tail = await bytes(Math.max(0, file.size - 65_557), file.size)
  const end = tail.lastIndexOf(Buffer.from('PK\x05\x06', 'latin1'))
  if (end < 0) throw new Error(`${file.name} isn't a zip`)
  const [size, start] = [tail.readUInt32LE(end + 12), tail.readUInt32LE(end + 16)]
  const list = await bytes(start, start + size)
  const out: Entry[] = []
  for (let at = 0; at + 46 <= list.length && list.readUInt32LE(at) === 0x02014b50;) {
    const [name, extra, comment] = [
      list.readUInt16LE(at + 28),
      list.readUInt16LE(at + 30),
      list.readUInt16LE(at + 32),
    ]
    out.push({
      path: list.toString('utf8', at + 46, at + 46 + name),
      method: list.readUInt16LE(at + 10),
      packed: list.readUInt32LE(at + 20),
      at: list.readUInt32LE(at + 42),
    })
    at += 46 + name + extra + comment
  }
  return out
}

async function unpack(file: Bun.BunFile, { method, packed, at }: Entry): Promise<string> {
  const head = Buffer.from(await file.slice(at, at + 30).arrayBuffer())
  const from = at + 30 + head.readUInt16LE(26) + head.readUInt16LE(28)
  const body = Buffer.from(await file.slice(from, from + packed).arrayBuffer())
  return (method === 8 ? inflateRawSync(body) : body).toString('utf8')
}

/** As GuideNH has it: the zip, or else a folder of the same name. */
async function source(clientDir: string): Promise<{ id: string; read: () => Promise<string> }[]> {
  const base = join(clientDir, 'config', 'guidenh', 'DefaultGuide')
  const zip = Bun.file(`${base}.zip`)
  const paths = (await zip.exists())
    ? (await entries(zip)).map((entry) => ({ path: entry.path, read: () => unpack(zip, entry) }))
    : (await readdir(base, { recursive: true }).catch(() => [])).map((path) => ({
        path: path.replaceAll('\\', '/'),
        read: () => Bun.file(join(base, path)).text(),
      }))
  return paths.flatMap(({ path, read }) => {
    const id = idOf(path)
    return id ? [{ id, read }] : []
  })
}

/** The pages a link can go to. */
export const pageIds = async (clientDir: string) =>
  new Set((await source(clientDir)).map(({ id }) => id))

export async function readGuides(clientDir: string): Promise<Page[]> {
  const pages = await Promise.all(
    (await source(clientDir)).map(async ({ id, read }) => parse(id, await read())),
  )
  if (!pages.length)
    throw new Error(`There are no guides in ${join(clientDir, 'config', 'guidenh')}`)
  return pages
}

export function parse(id: string, text: string): Page {
  const [, front = '', markdown = text] =
    /^---\r?\n([\s\S]*?)\r?\n---\r?\n([\s\S]*)$/.exec(text) ?? []
  const title =
    /^\s+title:\s*(.+?)\s*$/m.exec(front)?.[1]?.replace(/^(['"])(.*)\1$/, '$2') ??
    /^#\s+(.+)$/m.exec(markdown)?.[1] ??
    id
  return { id, title, markdown }
}

/** GuideNH's item IDs have a colon before the damage. Ours have an @. */
const keyOf = (id: string) =>
  /^([^:]+:[^:]+)(?::(\d+))?/
    .exec(id)
    ?.slice(1)
    .reduce((name, damage) => `${name}@${damage ?? 0}`) ?? id

/** The page as plain markdown: names for items, words for what only shows in the game, and links that say the whole ID. */
export function plain({ id, markdown }: Page, name: Naming = (key) => key): string {
  const item = (tag: string) => {
    const key = /\bid="([^"]+)"/.exec(tag)?.[1]
    return key ? name(keyOf(key)) : ''
  }
  const value = (tag: string, attribute: string) =>
    new RegExp(`\\b${attribute}="([^"]*)"`).exec(tag)?.[1] ?? ''
  const [mod, page] = id.split(':') as [string, string]
  return markdown
    .replace(/\r/g, '')
    .replace(/\{\/\*[\s\S]*?\*\/\}|<!--[\s\S]*?-->/g, '')
    .replace(/<GameScene\b[^>]*\/>|<GameScene\b[\s\S]*?<\/GameScene>/g, (scene) => {
      const machine = /<ImportStructureLib\b[^>]*\bcontroller="([^"]+)"/.exec(scene)?.[1]
      return `(The page has a 3D model here${machine ? ` of ${name(keyOf(machine))}` : ''}.)`
    })
    .replace(/<Template\b([\s\S]*?)\/>/g, (_, attributes: string) =>
      attributes
        .trim()
        .split(/\s*\n\s*/)
        .filter((line) => !line.startsWith('name='))
        .join(', '),
    )
    .replace(
      /<Recipes?(?:For|Usage)?\b[^>]*>/g,
      (tag) =>
        `(The page shows a recipe ${/^<Recipes?Usage/.test(tag) ? 'that uses' : 'for'} ${item(tag)}.)`,
    )
    .replace(/<ItemLink\b[^>]*>/g, (tag) => {
      const key = keyOf(value(tag, 'id'))
      const called = name(key)
      return called === key ? `${key} ` : `${called} (${key}) `
    })
    .replace(/<(?:ItemImage|BlockImage)\b[^>]*>/g, (tag) => `[${item(tag)}] `)
    .replace(/<Latex\b[^>]*?\bformula="([^"]*)"[^>]*>/g, '$1')
    .replace(/<Plot\b[^>]*>/g, (tag) => `(graph: ${value(tag, 'label')} ${value(tag, 'expr')})`)
    .replace(/<QuestLink\b[^>]*>/g, (tag) => value(tag, 'text') || '(a quest)')
    .replace(/<KeyBind\b[^>]*>/g, (tag) => value(tag, 'id'))
    .replace(/<Tab\b[^>]*>/g, (tag) => `**${value(tag, 'title')}**`)
    .replace(/!\[[^\]]*\]\([^)]*\)/g, '')
    .replace(
      /\]\((?![a-z][a-z0-9_]*:)([^)#\s]+\.md)(#[^)\s]*)?\)/g,
      (_, to: string) =>
        `](${mod}:${to.startsWith('/') ? to.slice(1) : posix.join('/', posix.dirname(page), to).slice(1)})`,
    )
    .replace(/<br\b[^>]*>/g, ' ')
    .replace(/<\/?[A-Za-z][^<>]*>/g, '')
    .replace(/(\S) {2,}(?=\S)/g, '$1 ')
    .replace(/ +(?=[.,:;!?)\]])/g, '')
    .replace(/[ \t]+$/gm, '')
    .replace(/\n{3,}/g, '\n\n')
    .trim()
}

/** Each heading with the text under it. The first has what comes before any heading. */
export function sections(text: string): { heading: string; text: string }[] {
  const out = [{ heading: '', text: '' }]
  let fenced = false
  for (const line of text.split('\n')) {
    if (/^\s*(```|~~~)/.test(line)) fenced = !fenced
    const heading = fenced ? undefined : /^#{1,6}\s+(.+?)\s*#*$/.exec(line)?.[1]
    if (heading)
      out.push({
        heading: heading
          .replace(/\[([^\]]*)\]\([^)]*\)/g, '$1')
          .replace(/[*_`]/g, '')
          .trim(),
        text: `${line}\n`,
      })
    else out.at(-1)!.text += `${line}\n`
  }
  return out.filter((section) => section.text.trim())
}

/** Part of a page, or as much of it as is sensible to read at once, and what's left out. */
export function excerpt(text: string, section?: string): { text: string; left: string[] } {
  const all = sections(text)
  let from = 0
  let to = all.length
  if (section) {
    const wanted = section.toLowerCase()
    from = all.findIndex(({ heading }) => heading.toLowerCase() === wanted)
    if (from < 0) from = all.findIndex(({ heading }) => heading.toLowerCase().includes(wanted))
    if (from < 0)
      throw new Error(
        `There's no section "${section}". There are: ${all
          .map(({ heading }) => heading)
          .filter(Boolean)
          .join('; ')}`,
      )
    // With the smaller headings under it.
    const level = (at: number) => /^#*/.exec(all[at]!.text)![0].length
    to = all.findIndex((_, at) => at > from && level(at) <= level(from))
    if (to < 0) to = all.length
  }
  let shown = ''
  let at = from
  for (; at < to; at++) {
    if (shown && shown.length + all[at]!.text.length > LONGEST) break
    shown += all[at]!.text
  }
  return { text: shown.trim(), left: all.slice(at, to).map(({ heading }) => heading) }
}

export const words = (text: string) => text.toLowerCase().match(/[\p{L}\p{N}]+/gu) ?? []
/** So that hatches finds hatch. */
export const stem = (word: string) =>
  word.length > 4 ? word.replace(/(?:(?<=ch|sh|x|ss)es|(?<!s)s|ing|ed)$/, '') : word
const count = (all: string[]) => {
  const out = new Map<string, number>()
  for (const word of all) out.set(stem(word), (out.get(stem(word)) ?? 0) + 1)
  return out
}

type Indexed = {
  page: Page
  title: Map<string, number>
  parts: { heading: string; text: string; head: Map<string, number>; body: Map<string, number> }[]
  all: Map<string, number>
}

/** Finds pages by words. Titles count most, and EBF finds Electric Blast Furnace. */
export class Guides {
  private readonly index: Indexed[]

  constructor(
    readonly pages: Page[],
    name?: Naming,
  ) {
    this.index = pages.flatMap((page) => {
      const text = plain(page, name)
      // Many pages only have their title so far.
      if (!text.replace(/^#.*$/gm, '').trim()) return []
      const initials = page.title
        .split(/[\s-]+/)
        .map((word) => word[0] ?? '')
        .join('')
      const title = count([...words(page.title), ...(initials.length > 1 ? words(initials) : [])])
      const parts = sections(text).map((part) => ({
        ...part,
        head: count(words(part.heading)),
        body: count(words(part.text)),
      }))
      return [
        {
          page,
          title,
          parts,
          all: count([...words(page.title), ...words(initials), ...words(text)]),
        },
      ]
    })
  }

  page(asked: string): Page {
    const wanted = asked.trim().toLowerCase()
    const found =
      this.pages.find(({ id }) => id.toLowerCase() === wanted) ??
      this.pages.find(({ title }) => title.toLowerCase() === wanted)
    if (found) return found
    const close = this.search(asked.replace(/\.md$/, '').replace(/[_:/]/g, ' '), 5)
    throw new Error(
      `There's no page "${asked}".${close.length ? ` Closest: ${close.map(({ id }) => id).join(', ')}` : ''}`,
    )
  }

  search(text: string, limit: number): Hit[] {
    const all = [...new Set(words(text))]
    const asked = (
      all.some((word) => !COMMON.has(word)) ? all.filter((word) => !COMMON.has(word)) : all
    ).map(stem)
    // A word that's everywhere says little about where to look.
    const weight = new Map(
      asked.map((word) => [
        word,
        Math.log(
          1 + this.index.length / (1 + this.index.filter((each) => each.all.has(word)).length),
        ),
      ]),
    )
    const often = (times = 0) => times / (times + 2)
    const total = (score: (word: string) => number) =>
      asked.reduce((sum, word) => sum + weight.get(word)! * score(word), 0)
    return this.index
      .map(({ page, title, parts, all }) => {
        const ranked = parts
          .map((part) => ({
            part,
            score: total((word) => (part.head.has(word) ? 2 : 0) + often(part.body.get(word))),
          }))
          .sort((a, b) => b.score - a.score)
        const best = ranked[0]
        const score =
          total((word) => (title.has(word) ? 5 : 0) + often(all.get(word))) + (best?.score ?? 0)
        // The changelog says what's different, and seldom how a thing works.
        // When the page is all about it, its start says what it is.
        const start =
          asked.every((word) => title.has(word)) && parts.find((part) => around(part.text, asked))
        return {
          page,
          best: start || best?.part,
          score: page.id.startsWith('changelog:') ? score * 0.6 : score,
        }
      })
      .filter(({ score }) => score > 0)
      .sort((a, b) => b.score - a.score)
      .slice(0, limit)
      .map(({ page, best }) => ({
        id: page.id,
        title: page.title,
        section: best?.heading ?? '',
        excerpt: around(best?.text ?? '', asked),
      }))
  }
}

/** A line or two with the words in it. */
function around(text: string, asked: string[]): string {
  const lines = text
    .split('\n')
    .filter(
      (line) => line.trim() && !/^(#|\(The page)/.test(line.trim()) && !/^[\s|:-]+$/.test(line),
    )
  const best =
    lines
      .map((line) => ({
        line,
        score: asked.filter((word) => words(line).some((each) => stem(each) === word)).length,
      }))
      .sort((a, b) => b.score - a.score)[0]?.line ?? ''
  return best.length > 260 ? `${best.slice(0, 260).trimEnd()}...` : best.trim()
}
