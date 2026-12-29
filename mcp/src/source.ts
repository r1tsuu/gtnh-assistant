// The pinned 2.9.3 sources under `.sources/`.
import { realpath, stat } from 'node:fs/promises'
import { join, sep } from 'node:path'
import { folderOf } from '../../sources/decompile.js'
import { fetching } from '../../sources/fetch.js'
import { exists, type Pin, readPins, sourcesDir } from '../../sources/pins.js'

type Folder = { path: string; name: string; pins: Pin[] }

/** Each mod's folder, relative to `.sources`. */
async function folders(): Promise<Folder[]> {
  const out = new Map<string, Folder>()
  const { jars } = await readPins()
  for (const pin of jars) {
    const name = pin.kind === 'git' ? pin.folder! : folderOf(pin)
    const path = join(pin.kind === 'git' ? 'git' : 'decompiled', name)
    const folder = out.get(path) ?? { path, name, pins: [] }
    folder.pins.push(pin)
    out.set(path, folder)
  }
  out.set('decompiled/Minecraft', {
    path: join('decompiled', 'Minecraft'),
    name: 'Minecraft',
    pins: [],
  })
  return [...out.values()]
}

const matching = (all: Folder[], mod: string) => {
  const wanted = mod.toLowerCase()
  const names = (folder: Folder) =>
    [folder.name, ...folder.pins.flatMap((pin) => [pin.jar, ...(pin.modids ?? [])])].map((name) =>
      name.toLowerCase(),
    )
  const exact = all.filter((folder) => names(folder).includes(wanted))
  return exact.length
    ? exact
    : all.filter((folder) => names(folder).some((name) => name.includes(wanted)))
}

/** How many mods' sources are here, for `status`. */
export async function haveSources(): Promise<{ here: number; missing: string[] }> {
  const all = (await folders()).filter(({ pins }) => !pins.length || pins.some((pin) => !pin.extra))
  const there = await Promise.all(all.map(({ path }) => exists(join(sourcesDir, path))))
  return {
    here: there.filter(Boolean).length,
    missing: all.filter((_, i) => !there[i]).map(({ name }) => name),
  }
}

/** What to do about sources that aren't here. */
export const howToGet = async () =>
  (await fetching())
    ? "They're being downloaded in the background right now, so this may work in a few minutes"
    : 'fetch_sources gets them. Ask the user first: the first time it downloads 400 MB, and takes 1.4 GB on their disk'

export type Hit = { path: string; line: number; text: string }

export async function searchSource(options: {
  pattern: string
  regex: boolean
  mod?: string
  files?: string
  limit: number
}): Promise<{ hits: Hit[]; total: number; versions: string[] }> {
  const all = await folders()
  const picked = options.mod ? matching(all, options.mod) : all
  if (!picked.length) throw new Error(`No mod is called "${options.mod}"`)
  const present: Folder[] = []
  for (const folder of picked) if (await exists(join(sourcesDir, folder.path))) present.push(folder)
  if (!present.length)
    throw new Error(
      `${options.mod ? `The source of ${options.mod} isn't` : "The mods' sources aren't"} here. ${await howToGet()}`,
    )
  const glob = options.files
    ? [`:(glob)**/${options.files}`]
    : ['*.java', '*.kt', '*.scala', '*.md', '*.lang', '*.cfg', '*.json', '*.zs']
  // git grep is there wherever git is, and uses every core. --no-index has it search files it doesn't track.
  const run = Bun.spawn(
    [
      'git',
      'grep',
      '--no-index',
      '-I',
      '-n',
      '-z',
      '--no-color',
      options.regex ? '-E' : '-F',
      '-i',
      '-e',
      options.pattern,
      '--',
      ...present.flatMap(({ path }) =>
        glob.map((each) =>
          each.startsWith(':(glob)') ? `:(glob)${path}/${each.slice(7)}` : `${path}/${each}`,
        ),
      ),
    ],
    {
      cwd: sourcesDir,
      stdout: 'pipe',
      stderr: 'pipe',
      env: { ...process.env, GIT_CEILING_DIRECTORIES: sourcesDir },
    },
  )
  const [text, problem] = await Promise.all([
    new Response(run.stdout).text(),
    new Response(run.stderr).text(),
  ])
  if ((await run.exited) > 1) throw new Error(problem.trim() || 'The search failed')
  const lines = text.split('\n').filter(Boolean)
  const hits = lines.map((line) => {
    const [path, at, ...rest] = line.split('\0')
    return { path: path!, line: Number(at), text: rest.join('').trim().slice(0, 240) }
  })
  // Code before translations of it.
  const weight = (path: string) =>
    /\/(ru_RU|zh_CN|de_DE|fr_FR|ja_JP|pl_PL|ko_KR|pt_BR|es_ES)/.test(path)
      ? 2
      : path.endsWith('.java')
        ? 0
        : 1
  hits.sort((a, b) => weight(a.path) - weight(b.path))
  const shown = hits.slice(0, options.limit)
  const used = present.filter((folder) =>
    shown.some((hit) => hit.path.startsWith(folder.path + sep)),
  )
  return {
    hits: shown,
    total: hits.length,
    versions: used.map(
      (folder) =>
        `${folder.name} ${folder.pins.map((pin) => pin.version ?? pin.tag ?? pin.jar).join(', ') || '1.7.10'}`,
    ),
  }
}

const places = new Map<string, undefined | { mod: string; path: string }>()

/** The file a class is in, by its full name. Mods bring copies of each other's APIs, so a mod's own code comes first. */
export async function whereIs(type: string): Promise<undefined | { mod: string; path: string }> {
  const file = type.replace(/\$.*$/, '').replaceAll('.', '/')
  if (!/^[\w/]+$/.test(file)) return undefined
  if (places.has(file)) return places.get(file)
  const all = await folders()
  const own = ['src/main/java', 'src/main/scala', 'src/main/kotlin']
  const tries = [
    all.flatMap((folder) =>
      folder.path.startsWith('git')
        ? own.flatMap((dir) =>
            (dir.endsWith('java') ? ['.java'] : ['.scala', '.kt']).map((end) => ({
              folder,
              path: join(folder.path, dir, file + end),
            })),
          )
        : [{ folder, path: join(folder.path, `${file}.java`) }],
    ),
    all.map((folder) => ({ folder, path: join(folder.path, 'src/api/java', `${file}.java`) })),
  ]
  let found: undefined | { mod: string; path: string }
  for (const some of tries) {
    const there = await Promise.all(some.map(({ path }) => exists(join(sourcesDir, path))))
    const hit = some[there.indexOf(true)]
    if (hit && !found) found = { mod: hit.folder.name, path: hit.path }
  }
  places.set(file, found)
  return found
}

export async function readSource(
  path: string,
  start: number,
  count: number,
): Promise<{ text: string; total: number }> {
  const base = await realpath(sourcesDir)
  const file = await realpath(join(base, path)).catch(() => undefined)
  if (!file?.startsWith(base + sep)) throw new Error(`There's no ${path} in the sources`)
  if ((await stat(file)).size > 5_000_000) throw new Error(`${path} is too big to read`)
  const lines = (await Bun.file(file).text()).split('\n')
  return {
    text: lines
      .slice(start - 1, start - 1 + count)
      .map((line, i) => `${start + i}\t${line}`)
      .join('\n'),
    total: lines.length,
  }
}
