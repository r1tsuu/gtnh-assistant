// Raw game data as short text: an outline that fits in an answer, a way deeper into it, and a search.
import { readdir, stat } from 'node:fs/promises'
import { join, relative, resolve, sep } from 'node:path'
import { isCompound, readNbt, type Tag } from './nbt.js'

const LONGEST = 7000
const MOST_FOUND = 60
const MOST_IN_LIST = 40
const LONGEST_STRING = 300

export type Data = bigint | boolean | Data[] | null | number | string | { [key: string]: Data }
const isTree = (data: Data | undefined): data is Data[] | { [key: string]: Data } =>
  typeof data === 'object' && data !== null
const entries = (data: Data[] | { [key: string]: Data }): [string, Data][] =>
  Array.isArray(data) ? data.map((each, i) => [String(i), each]) : Object.entries(data)

/** NBT as plain data. Stacks only have a number for their item, so they get its key too. */
export function plain(tag: Tag, ids: Map<number, string>): Data {
  if (Buffer.isBuffer(tag)) return tag.length > 64 ? `${tag.length} bytes` : [...tag]
  if (Array.isArray(tag)) return tag.map((each) => plain(each as Tag, ids))
  if (!isCompound(tag)) return tag
  const out: { [key: string]: Data } = {}
  if (typeof tag.id === 'number' && typeof tag.Damage === 'number' && tag.Count !== undefined) {
    const name = ids.get(tag.id)
    if (name) out.item = `${name}@${tag.Damage}`
  }
  for (const [key, value] of Object.entries(tag)) out[key] = plain(value, ids)
  return out
}

const scalar = (data: Data): string => {
  if (typeof data === 'string')
    return JSON.stringify(
      data.length > LONGEST_STRING
        ? `${data.slice(0, LONGEST_STRING)}... (${data.length} characters)`
        : data,
    )
  if (typeof data === 'number' && !Number.isInteger(data)) return String(Number(data.toFixed(4)))
  // Never a list or a compound: those are drawn as branches.
  return typeof data === 'object' ? JSON.stringify(data) : String(data)
}

/** Some of the keys, to say what's in something that isn't shown. */
const keys = (data: Data): string => {
  const all = isTree(data) && !Array.isArray(data) ? Object.keys(data) : []
  return all.slice(0, 12).join(', ') + (all.length > 12 ? `, ${all.length - 12} more` : '')
}

/** On one line when it's short, and as only what kind of thing it is when it's deeper than `depth`. */
function print(data: Data, depth: number, indent = ''): string {
  if (!isTree(data)) return scalar(data)
  const all = entries(data)
  const list = Array.isArray(data)
  if (!all.length) return list ? '[]' : '{}'
  if (all.length <= MOST_IN_LIST && all.every(([, each]) => !isTree(each))) {
    const line = all
      .map(([key, each]) => (list ? scalar(each) : `${key}: ${scalar(each)}`))
      .join(', ')
    if (line.length <= 160) return list ? `[${line}]` : `{${line}}`
  }
  // A list of things that are all cut short says nothing.
  if (
    list &&
    depth <= 1 &&
    all.length > 3 &&
    all.every(([, each]) => print(each, 0).startsWith('{has '))
  )
    return `[${all.length} entries, the first has ${keys(data[0]!)}]`
  if (depth <= 0)
    return list
      ? `[${all.length} entries${keys(data[0]!) && `, the first has ${keys(data[0]!)}`}]`
      : `{has ${keys(data)}}`
  const rows = all.slice(0, list ? MOST_IN_LIST : undefined).map(([key, each]) => {
    const text = print(each, depth - 1, `${indent}  `)
    return `\n${indent}${key}:${text.startsWith('\n') ? '' : ' '}${text}`
  })
  if (rows.length < all.length)
    rows.push(`\n${indent}(${all.length - rows.length} more, up to ${all.length - 1})`)
  return rows.join('')
}

export function at(data: Data, path: string): Data {
  let here = data
  let walked = ''
  let rest = path.replace(/^\/|\/$/g, '')
  while (rest) {
    if (!isTree(here))
      throw new Error(`${walked || 'This'} is ${scalar(here)}, with nothing inside`)
    // A key can have a slash in it, so the longest one that fits wins.
    const key = entries(here)
      .map(([each]) => each)
      .filter((each) => rest === each || rest.startsWith(`${each}/`))
      .sort((a, b) => b.length - a.length)[0]
    if (key === undefined) {
      const keys = Array.isArray(here)
        ? `0 to ${here.length - 1}`
        : Object.keys(here).slice(0, 80).join(', ')
      throw new Error(`Nothing at ${rest} in ${walked || 'this'}. It has ${keys}`)
    }
    here = (here as Record<string, Data>)[key]!
    walked += `${walked && '/'}${key}`
    rest = rest.slice(key.length + 1)
  }
  return here
}

/** As deep as fits. */
export function outline(data: Data): string {
  let text = print(data, 0)
  for (let depth = 1; depth < 12; depth++) {
    const deeper = print(data, depth)
    if (deeper.length > LONGEST) {
      if (depth === 1)
        text = `${deeper.slice(0, LONGEST)}\n(cut here, ${deeper.length - LONGEST} characters more. Use find or a path)`
      break
    }
    text = deeper
  }
  return text.trim()
}

/** Every key and value with the words in it, and where it is. */
export function find(data: Data, words: string): string {
  const wanted = words.toLowerCase().split(/\s+/).filter(Boolean)
  const has = (text: string) => wanted.every((word) => text.toLowerCase().includes(word))
  const found: string[] = []
  let count = 0
  const walk = (here: Data, path: string) => {
    if (!isTree(here)) return
    for (const [key, each] of entries(here)) {
      const deeper = path ? `${path}/${key}` : key
      if (has(Array.isArray(here) ? '' : key) || (!isTree(each) && has(scalar(each)))) {
        if (++count <= MOST_FOUND) found.push(`${deeper}: ${print(each, 0)}`)
      }
      walk(each, deeper)
    }
  }
  walk(data, '')
  if (!count) return `Nothing in it has ${words}`
  return (
    found.join('\n') +
    (count > MOST_FOUND ? `\n(${count - MOST_FOUND} more. Be more exact, or use a path)` : '')
  )
}

export function describe(data: Data, path?: string, words?: string): string {
  const here = path ? at(data, path) : data
  return words ? find(here, words) : outline(here)
}

/** The save's own files, without the chunks. */
export async function saveFiles(
  dir: string,
): Promise<{ name: string; size: number; changed: Date }[]> {
  const out: { name: string; size: number; changed: Date }[] = []
  const walk = async (folder: string) => {
    for (const each of await readdir(folder, { withFileTypes: true }).catch(() => [])) {
      const path = join(folder, each.name)
      if (each.isDirectory()) await walk(path)
      else if (each.isFile() && !/\.mc[ar]$|_old$|\.lock$/.test(each.name)) {
        const info = await stat(path).catch(() => undefined)
        if (info?.size)
          out.push({ name: relative(dir, path), size: info.size, changed: info.mtime })
      }
    }
  }
  await walk(dir)
  return out.sort((a, b) => a.name.localeCompare(b.name))
}

/** One of them, whatever it's written in. */
export async function saveFile(
  dir: string,
  name: string,
  ids: Map<number, string>,
): Promise<{ data: Data; changed: Date }> {
  const path = resolve(dir, name)
  if (!path.startsWith(resolve(dir) + sep))
    throw new Error("Only files in the world's folder can be read")
  const file = Bun.file(path)
  if (!(await file.exists()))
    throw new Error(`The save has no file ${name}. Leave out file to see what there is`)
  if (file.size > 32 << 20) throw new Error(`${name} is too big to read`)
  const bytes = Buffer.from(await file.bytes())
  const changed = new Date(file.lastModified)
  const text = bytes.toString('utf8')
  if (/^\s*[[{]/.test(text)) {
    try {
      return { data: JSON.parse(text) as Data, changed }
    } catch {
      // Some other text that starts the same.
    }
  }
  try {
    const nbt = readNbt(bytes)
    // Every item's and fluid's number, which hides everything else in a search.
    if (name === 'level.dat') for (const key of ['FML', 'Forge']) delete nbt[key]
    return { data: plain(nbt, ids), changed }
  } catch {
    if (text.includes('\0') || text.includes('\uFFFD'))
      throw new Error(`${name} is in a format of its mod's own`)
    return { data: text.split(/\r?\n/), changed }
  }
}
