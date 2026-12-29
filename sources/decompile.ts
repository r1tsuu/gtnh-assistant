// Decompiles the jars that have no public source, and Minecraft, into `.sources/decompiled/<folder>`.
//
// Vineflower writes the Java, and SRG names (`func_149878_d`) become MCP's (`growTree`), so it reads like the
// checkouts do. `decompiled.json` in each folder says what it was made from, and a folder is only made again when its
// jar or a pin in decompiler.toml changes.
import { $ } from 'bun'
import { createHash } from 'node:crypto'
import { createReadStream } from 'node:fs'
import { mkdir, readdir, rename, rm } from 'node:fs/promises'
import { freemem, homedir, tmpdir, totalmem } from 'node:os'
import { basename, dirname, join } from 'node:path'
import { jdk } from '../tools/jdk.js'
import { exists, type Pin, root, sourcesDir } from './pins.js'

type Download = { url: string; sha256: string }
type Tools = {
  vineflower: Download
  names: Download
  minecraft: { task: string; output: string; sha256: string }
  client: Download
  server: Download
}

/** `decompiled.json`. `incomplete` lists the files with a method Vineflower gave up on. */
export type Made = { jar: string; sha256: string; decompiler: string; incomplete: string[] }

/** What to decompile. */
export type Closed = { folder: string; jar: string; sha256: string; extra?: boolean }

const MADE = 'decompiled.json'
const GAVE_UP = "$VF: Couldn't be decompiled"
/** Each run takes up to 3 GB and four threads. */
const AT_ONCE = Math.max(1, Math.min(3, Math.floor(totalmem() / 7e9)))
/** What a run needs free next to a game. */
const ROOM = 5e9

const out = join(sourcesDir, 'decompiled')
const downloads = join(sourcesDir, 'downloads')
const jars = join(sourcesDir, 'jars')

export async function sha256(file: string): Promise<string> {
  const hash = createHash('sha256')
  for await (const chunk of createReadStream(file)) hash.update(chunk)
  return hash.digest('hex')
}

/** A jar's folder: its first mod ID, or its file name up to the version. */
export const folderOf = (pin: Pick<Pin, 'jar' | 'modids'>): string =>
  pin.modids?.[0] ??
  (pin.jar.replace(/\.jar$/, '').match(/^(.*?)[-_]?v?\d/)?.[1] || pin.jar.replace(/\.jar$/, ''))

/** Everything the output depends on besides the jar. */
const toolsId = (tools: Tools) =>
  [tools.vineflower, tools.names, tools.minecraft].map((tool) => tool.sha256).join(' ')

/** `java` with each identifier `names` has replaced. Strings stay, since reflection looks SRG names up in them. */
export const withMcpNames = (java: string, names: Map<string, string>): string =>
  // An apostrophe in a comment opens nothing, so a character literal is at most eight long.
  java.replace(
    /"(?:\\.|[^"\\\n])*"|'(?:\\.|[^'\\\n]){1,6}'|[A-Za-z0-9_$]+/g,
    (token) => names.get(token) ?? token,
  )

/** MCP's names by SRG name. The tables are `searge,name,side,desc`, and only the description is ever quoted. */
async function readNames(zip: string): Promise<Map<string, string>> {
  const names = new Map<string, string>()
  for (const table of ['methods.csv', 'fields.csv', 'params.csv']) {
    const text = await $`unzip -p ${zip} ${table}`.quiet().text()
    for (const line of text.split('\n').slice(1)) {
      const [srg, name] = line.split(',')
      if (srg && name) names.set(srg, name)
    }
  }
  return names
}

/** The file with `hash` at `target`, made by `make` when it isn't there. */
async function pinned(
  target: string,
  hash: string,
  make: (part: string) => Promise<unknown>,
): Promise<string> {
  if ((await exists(target)) && (await sha256(target)) === hash) return target
  await mkdir(dirname(target), { recursive: true })
  const part = `${target}.part`
  try {
    await make(part)
    const actual = await sha256(part)
    if (actual !== hash)
      throw new Error(`${basename(target)}: SHA-256 ${actual} isn't the pinned ${hash}`)
    await rename(part, target)
  } finally {
    await rm(part, { force: true })
  }
  return target
}

const reflink = (from: string, to: string) => $`cp --reflink=auto ${from} ${to}`.quiet()

/** A pinned download, copied from `nearby` when a file there has the hash. */
const download = ({ url, sha256: hash }: Download, nearby: string[] = []) =>
  pinned(join(downloads, basename(url)), hash, async (part) => {
    for (const file of nearby)
      if ((await exists(file)) && (await sha256(file)) === hash) return reflink(file, part)
    console.log(`downloading ${url}`)
    await $`curl --fail --location --silent --show-error --retry 2 --output ${part} ${url}`.quiet()
  })

/** Where gtnh-profiles keeps the packs it installs from. */
const cachedPack = (kind: 'clients' | 'servers', { url, sha256: hash }: Download) =>
  join(homedir(), 'gtnh-profiles', '.cache', kind, hash, basename(url))

/** The jars of both packs, mods and libraries, unpacked once into `.sources/jars`. */
async function packJars(tools: Tools): Promise<string> {
  const done = join(jars, '.from')
  const id = `${tools.client.sha256} ${tools.server.sha256}`
  if ((await exists(done)) && (await Bun.file(done).text()) === id) return jars
  await rm(jars, { recursive: true, force: true })
  for (const [side, kind] of [
    ['client', 'clients'],
    ['server', 'servers'],
  ] as const) {
    const zip = await download(tools[side], [cachedPack(kind, tools[side])])
    const to = join(jars, side)
    await mkdir(to, { recursive: true })
    await $`unzip -q -o ${zip} ${'*.jar'} -d ${to}`.quiet()
    // It's a copy of a big file, and the jars are what's needed from it.
    await rm(zip)
  }
  await Bun.write(done, id)
  return jars
}

async function findJars(dir: string): Promise<string[]> {
  if (dir.endsWith('.jar')) return [dir]
  const entries = await readdir(dir, { recursive: true })
  return entries.filter((name) => name.endsWith('.jar')).map((name) => join(dir, name))
}

async function minecraftJar({ minecraft }: Tools): Promise<string> {
  const mod = join(root, 'mod')
  const built = join(mod, minecraft.output)
  return pinned(join(downloads, basename(minecraft.output)), minecraft.sha256, async (part) => {
    if (!(await exists(built)) || (await sha256(built)) !== minecraft.sha256) {
      console.log(`running the mod's ${minecraft.task}`)
      await $`sh gradlew --console=plain --quiet --no-daemon ${minecraft.task}`
        .cwd(mod)
        // Without git, it can't tell which version this is. That makes no difference here.
        .env({ ...process.env, JAVA_HOME: await jdk(), VERSION: '0' })
        .quiet()
    }
    await reflink(built, part)
  })
}

const isCurrent = async (dir: string, closed: Closed, id: string): Promise<boolean> => {
  const file = Bun.file(join(dir, MADE))
  if (!(await file.exists())) return false
  const made = (await file.json()) as Made
  return made.sha256 === closed.sha256 && made.decompiler === id
}

/** The Java of `jar` in `target`, which is replaced once it's whole. */
async function decompile(
  jar: string,
  closed: Closed,
  target: string,
  tools: {
    id: string
    java: string
    vineflower: string
    libraries: string[]
    names: Map<string, string>
  },
): Promise<Made> {
  const part = `${target}.part`
  const [raw, java] = [join(part, 'raw'), join(part, 'java')]
  await rm(part, { recursive: true, force: true })
  await mkdir(raw, { recursive: true })
  try {
    const args = [
      '-Xmx3g',
      '-jar',
      tools.vineflower,
      '--log-level=error',
      '--threads=4',
      ...tools.libraries.filter((library) => library !== jar).map((library) => `-e=${library}`),
      jar,
      raw,
    ]
    // Hundreds of libraries are long for a command line, so they go in an argument file.
    const file = join(part, 'args')
    await Bun.write(
      file,
      args.map((arg) => `"${arg.replaceAll('\\', '\\\\').replaceAll('"', '\\"')}"`).join('\n'),
    )
    const run = await $`${tools.java} @${file}`.cwd(tmpdir()).quiet().nothrow()
    if (run.exitCode !== 0)
      throw new Error(`Vineflower failed (${run.exitCode}): ${run.stderr.toString().trim()}`)

    const incomplete: string[] = []
    let files = 0
    for (const name of (await readdir(raw, { recursive: true })).sort()) {
      // META-INF has a multi-release jar's other versions of its classes.
      if (!name.endsWith('.java') || name.startsWith('META-INF')) continue
      const text = await Bun.file(join(raw, name)).text()
      if (text.includes(GAVE_UP)) incomplete.push(name)
      await Bun.write(join(java, name), withMcpNames(text, tools.names))
      files++
    }
    if (files === 0) throw new Error('Vineflower wrote no Java')
    const made: Made = {
      jar: basename(jar),
      sha256: closed.sha256,
      decompiler: tools.id,
      incomplete,
    }
    await Bun.write(join(java, MADE), `${JSON.stringify(made, null, 2)}\n`)
    await rm(target, { recursive: true, force: true })
    await rename(java, target)
    return made
  } finally {
    await rm(part, { recursive: true, force: true })
  }
}

export type Options = {
  /** Jars and folders with jars, looked in first. The official packs are only downloaded for what's in none of them. */
  from: string[]
  /** Only these folders, made again even if they're current. */
  only: string[]
  /** One at a time, and only while there's memory for it, since a game may be running. */
  gently?: boolean
}

/** Only Linux says how much a program could get. A Mac makes room by itself. */
async function room() {
  if (process.platform !== 'linux' || freemem() > ROOM) return
  console.log('Waiting for free memory. It goes on by itself, such as when the game closes')
  while (freemem() < ROOM) await Bun.sleep(30_000)
}

/** Everything to decompile, and with what. */
async function wanted(pins: Pin[]) {
  const tools = Bun.TOML.parse(
    await Bun.file(join(import.meta.dir, 'decompiler.toml')).text(),
  ) as Tools
  const id = toolsId(tools)
  const minecraft: Closed = {
    folder: 'Minecraft',
    jar: basename(tools.minecraft.output),
    sha256: tools.minecraft.sha256,
  }
  const all: Closed[] = [
    ...pins
      .filter((pin) => pin.kind !== 'git')
      .map((pin) => ({
        folder: folderOf(pin),
        jar: pin.jar,
        sha256: pin.sha256,
        extra: pin.extra,
      })),
    minecraft,
  ]
  return { tools, id, minecraft, all }
}

/** The folders that aren't there or are out of date. Without the ones that most people's games don't have. */
export async function notDecompiled(pins: Pin[], dir = out): Promise<string[]> {
  const { id, all } = await wanted(pins)
  const needed = all.filter(({ extra }) => !extra)
  const there = await Promise.all(
    needed.map((closed) => isCurrent(join(dir, closed.folder), closed, id)),
  )
  return needed.filter((_, i) => !there[i]).map(({ folder }) => folder)
}

/** Bring `.sources/decompiled` up to date. Gives what failed. */
export async function decompileAll(
  pins: Pin[],
  { from, only, gently }: Options,
): Promise<string[]> {
  const { tools, id, minecraft, all } = await wanted(pins)
  const unknown = only.filter((folder) => !all.some((closed) => closed.folder === folder))
  if (unknown.length)
    throw new Error(
      `Not a closed jar: ${unknown.join(', ')}. There's ${all.map((c) => c.folder).join(', ')}`,
    )
  await mkdir(out, { recursive: true })

  const counts = { kept: 0, decompiled: 0 }
  const todo: Closed[] = []
  for (const closed of all) {
    if (only.length) {
      if (only.includes(closed.folder)) todo.push(closed)
      continue
    }
    if (await isCurrent(join(out, closed.folder), closed, id)) counts.kept++
    else todo.push(closed)
  }

  const failed: string[] = []
  if (todo.length) {
    const [vineflower, namesZip, srg] = [
      await download(tools.vineflower),
      await download(tools.names),
      await (gently ? room() : Promise.resolve()).then(() => minecraftJar(tools)),
    ]
    const near = (await Promise.all(from.map(findJars))).flat()
    const among = async (all: string[], closed: Closed) => {
      for (const jar of all)
        if (basename(jar) === closed.jar && (await sha256(jar)) === closed.sha256) return jar
    }
    const have = new Map<Closed, string>([[minecraft, srg]])
    for (const closed of todo) {
      const jar = have.get(closed) ?? (await among(near, closed))
      if (jar) have.set(closed, jar)
    }
    let packed: string[] = []
    if (todo.some((closed) => !have.has(closed) && !closed.extra)) {
      packed = await findJars(await packJars(tools))
      for (const closed of todo) {
        const jar = have.get(closed) ?? (await among(packed, closed))
        if (jar) have.set(closed, jar)
      }
    }
    // Nobody can have a question about a mod that isn't in their game.
    const absent = todo.filter(
      (closed) => closed.extra && !have.has(closed) && !only.includes(closed.folder),
    )
    todo.splice(0, todo.length, ...todo.filter((closed) => !absent.includes(closed)))
    if (absent.length)
      console.log(
        `Left out, since they aren't in the pack or in your folders: ${absent.map(({ folder }) => folder).join(', ')}`,
      )
    // One of each name is enough for Vineflower to know the types.
    const libraries = [
      srg,
      ...new Map([...packed, ...near].map((jar) => [basename(jar), jar])).values(),
    ]
    const ready = {
      id,
      java: join(await jdk(), 'bin', 'java'),
      vineflower,
      libraries,
      names: await readNames(namesZip),
    }
    const work = async () => {
      for (let closed = todo.shift(); closed; closed = todo.shift()) {
        try {
          const jar = have.get(closed)
          if (!jar)
            throw new Error(
              "it isn't in the official packs. Pass --from <mods folder> with a folder that has it",
            )
          const started = performance.now()
          if (gently) await room()
          const made = await decompile(jar, closed, join(out, closed.folder), ready)
          const gaveUp = made.incomplete.length
            ? `, ${made.incomplete.length} files incomplete`
            : ''
          console.log(
            `decompiled ${closed.folder} in ${((performance.now() - started) / 1000).toFixed(0)} s${gaveUp}`,
          )
          counts.decompiled++
        } catch (error) {
          failed.push(`${closed.jar}: ${error instanceof Error ? error.message : String(error)}`)
        }
      }
    }
    await Promise.all(Array.from({ length: gently ? 1 : AT_ONCE }, work))
  }
  console.log(`Decompiled: ${counts.decompiled} made, ${counts.kept} already here`)
  return failed
}
