// A GTNH server and client of our own in `.local/dev/`, downloaded the first time, with nothing shared with the game you
// play. The client starts without a launcher or an account, so it only joins this server, which is offline.
import { $ } from 'bun'
import { cp, mkdir, mkdtemp, readdir, rename, rm } from 'node:fs/promises'
import { basename, join } from 'node:path'

type File = { file: string; url?: string; sha256?: string; sha1?: string; from?: string }
/** With `off` it's there to pick in the game, but not on. */
type Look = File & { off?: boolean }
type Pack = {
  version: string
  world: { seed: number; type: string; radius: number }
  server: File
  client: File
  mods: File[]
  resourcepacks: Look[]
  shader: Look & { settings: Record<string, string> }
}

const root = join(import.meta.dir, '..')
const dev = join(root, '.local', 'dev')
const downloads = join(dev, 'downloads')
/** The offline player. The server knows them by an ID made from the name. */
export const PLAYER = 'Player'
export const PORT = 25570
/** The mod's own ports, away from those of a game you play. */
export const PORTS = { server: 25790, client: 25791 }

/** `world` is the land the playground starts from, once it's generated. */
export type Game = {
  server: string
  client: string
  instance: string
  world: string
  land: Pack['world']
}

const exists = (path: string) => Bun.file(path).exists()

async function hash(path: string, kind: 'sha1' | 'sha256') {
  const hasher = new Bun.CryptoHasher(kind)
  for await (const chunk of Bun.file(path).stream()) hasher.update(chunk)
  return hasher.digest('hex')
}

/** Downloads a file unless it's there, and never leaves half of one. Nothing is used before its hash is right. */
export async function download(want: File, path: string): Promise<string> {
  const kind = want.sha256 ? 'sha256' : 'sha1'
  const right = want[kind]
  if (await exists(path)) {
    if ((await hash(path, kind)) === right) return path
    await rm(path)
  }
  if (!want.url) throw new Error(`${want.file} has no public download. It's on ${want.from}`)
  const part = `${path}.${process.pid}.part`
  for (let attempt = 1; ; attempt++) {
    try {
      const response = await fetch(want.url)
      if (!response.ok) throw new Error(`HTTP ${response.status}`)
      // Creates the folder too.
      await Bun.write(part, response)
      const got = await hash(part, kind)
      if (got !== right) throw new Error(`its hash is ${got}, not ${right}`)
      await rename(part, path)
      return path
    } catch (error) {
      await rm(part, { force: true })
      if (attempt === 3)
        throw new Error(`Couldn't download ${want.url}: ${(error as Error).message}`)
      await Bun.sleep(attempt * 2000)
    }
  }
}

const cached = (want: File) => download(want, join(downloads, want.file))

/** Many small files at once. */
async function each<T>(all: T[], work: (one: T) => Promise<unknown>, at = 24) {
  const left = [...all]
  await Promise.all(
    Array.from({ length: at }, async () => {
      for (let next = left.shift(); next; next = left.shift()) await work(next)
    }),
  )
}

/** Fills a folder, which only gets its name once all of it is there. */
export async function once(dir: string, fill: (part: string) => Promise<unknown>) {
  if ((await readdir(dir).catch(() => [])).length) return
  await mkdir(dev, { recursive: true })
  const part = await mkdtemp(join(dev, 'part-'))
  try {
    await fill(part)
    await rm(dir, { recursive: true, force: true })
    await rename(part, dir)
  } finally {
    await rm(part, { recursive: true, force: true })
  }
}

/** `key=value` or `key:value` lines, with some set and the rest as they were. */
export function withLines(text: string, set: Record<string, string>, between = '='): string {
  const lines = text
    .split('\n')
    .filter(
      (line) => line.trim() && !Object.keys(set).some((key) => line.startsWith(key + between)),
    )
  return `${[...lines, ...Object.entries(set).map(([key, value]) => `${key}${between}${value}`)].join('\n')}\n`
}

async function setLines(path: string, set: Record<string, string>, between?: string) {
  await Bun.write(
    path,
    withLines(
      await Bun.file(path)
        .text()
        .catch(() => ''),
      set,
      between,
    ),
  )
}

/** The mod's settings on one side. */
const settings = (chat = '') =>
  `ports {\n    I:clientPort=${PORTS.client}\n    I:serverPort=${PORTS.server}\n}\n\nchat {\n    ${chat}\n}\n`

async function makeServer(pack: Pack, dir: string, jar: string) {
  await once(dir, async (part) => {
    await $`${jar} xf ${await cached(pack.server)}`.cwd(part)
    // They agreed before the download.
    await Bun.write(join(part, 'eula.txt'), 'eula=true\n')
    await Bun.write(join(part, 'config/gtnhassistant.cfg'), settings(`S:folder=${root}`))
  })
}

async function makeClient(pack: Pack, dir: string, jar: string) {
  await once(dir, async (part) => {
    const unpacked = join(part, 'zip')
    await mkdir(unpacked)
    await $`${jar} xf ${await cached(pack.client)}`.cwd(unpacked)
    const [inner] = await readdir(unpacked)
    for (const name of await readdir(join(unpacked, inner!)))
      await rename(join(unpacked, inner!, name), join(part, name))
    await rm(unpacked, { recursive: true })

    const game = join(part, '.minecraft')
    for (const mod of pack.mods) await cp(await cached(mod), join(game, 'mods', mod.file))
    const packs: string[] = []
    for (const each of pack.resourcepacks) {
      if (!each.url && !(await exists(join(downloads, each.file)))) {
        console.log(`Going without "${each.file}", which is only on ${each.from}`)
        continue
      }
      await cp(await cached(each), join(game, 'resourcepacks', each.file))
      if (!each.off) packs.push(each.file)
    }
    await cp(await cached(pack.shader), join(game, 'shaderpacks', pack.shader.file))
    await setLines(join(game, 'shaderpacks', `${pack.shader.file}.txt`), pack.shader.settings)
    await setLines(join(game, 'config', 'shaders.properties'), {
      enableShaders: String(!pack.shader.off),
      shaderPack: pack.shader.file,
    })
    // What you change in the game later stays.
    await setLines(
      join(game, 'options.txt'),
      {
        resourcePacks: JSON.stringify(packs),
        guiScale: '2',
        pauseOnLostFocus: 'false',
        enableVsync: 'false',
        // The highest the game's slider goes, which it takes as no limit.
        maxFps: '260',
      },
      ':',
    )
    await Bun.write(join(game, 'config/gtnhassistant.cfg'), settings())
  })
}

function gameDirs(pack: Pack): Game {
  const instance = join(dev, `client-${pack.version}`)
  return {
    server: join(dev, `server-${pack.version}`),
    instance,
    client: join(instance, '.minecraft'),
    land: pack.world,
    world: join(
      dev,
      `world-${pack.version}-${pack.world.type}-${pack.world.seed}-${pack.world.radius}`,
    ),
  }
}

/** Both folders, made the first time. */
export async function game(jdk: string): Promise<Game> {
  const pack = Bun.TOML.parse(await Bun.file(join(import.meta.dir, 'pack.toml')).text()) as Pack
  const dirs = gameDirs(pack)
  const jar = join(jdk, 'bin', 'jar')
  if (!(await readdir(dirs.server).catch(() => [])).length) {
    console.log(`Getting GTNH ${pack.version}. The first time downloads about 1.5 GB`)
    if (
      !confirm(
        "Minecraft's server only runs once you agree to its EULA, at https://www.minecraft.net/eula. Do you?",
      )
    )
      throw new Error("Then there's no server to start")
    await Promise.all(
      [pack.server, pack.client, ...pack.mods, ...pack.resourcepacks, pack.shader]
        .filter((file) => file.url)
        .map(cached),
    )
  }
  await makeServer(pack, dirs.server, jar)
  await makeClient(pack, dirs.instance, jar)
  return dirs
}

type Artifact = { url: string; sha1: string }
type Library = {
  name: string
  'MMC-hint'?: string
  downloads?: { artifact?: Artifact; classifiers?: unknown }
  rules?: { action: string; os?: { name: string } }[]
}
type Component = {
  mainClass?: string
  minecraftArguments?: string
  assetIndex?: Artifact & { id: string }
  mainJar?: Library
  libraries?: Library[]
  '+jvmArgs'?: string[]
  '+tweakers'?: string[]
}

const os = process.platform === 'darwin' ? 'osx' : process.platform
const systems = process.arch === 'arm64' ? [`${os}-arm64`] : [os]

/** The last rule that's about this system wins. Without rules, every system has it. */
export function isForHere(rules: Library['rules'], here = systems): boolean {
  return rules
    ? rules.reduce(
        (allowed, rule) =>
          !rule.os || here.includes(rule.os.name) ? rule.action === 'allow' : allowed,
        false,
      )
    : true
}

/** `group:name:version:classifier` as Maven files it. */
export function mavenPath(name: string): string {
  const [group, artifact, version, classifier] = name.split(':') as [
    string,
    string,
    string,
    string?,
  ]
  return join(
    ...group.split('.'),
    artifact,
    version,
    `${artifact}-${version}${classifier ? `-${classifier}` : ''}.jar`,
  )
}

/** What goes on the classpath, in order. Of two versions of the same library the newer one does, in the older one's place. */
export function pickLibraries(all: Library[], here = systems): Library[] {
  const picked = new Map<string, Library>()
  for (const library of all) {
    // Only natives for LWJGL 2, which this doesn't use.
    if (
      !isForHere(library.rules, here) ||
      (!library.downloads?.artifact && library['MMC-hint'] !== 'local')
    )
      continue
    const [group, artifact, version, classifier] = library.name.split(':')
    const key = `${group}:${artifact}:${classifier ?? ''}`
    const other = picked.get(key)?.name.split(':')[2]
    if (!other || Bun.semver.order(version!, other) >= 0) picked.set(key, library)
  }
  return [...picked.values()]
}

/** Starts the client as the pack's own instance says to. */
export async function startClient(
  jdk: string,
  { instance, client }: Game,
  log: number,
  size = '1280x720',
) {
  const { components } = (await Bun.file(join(instance, 'mmc-pack.json')).json()) as {
    components: { uid: string }[]
  }
  const parts: Component[] = await Promise.all(
    components.map(({ uid }) => Bun.file(join(instance, 'patches', `${uid}.json`)).json()),
  )
  const minecraft = parts.find((part) => part.minecraftArguments)!

  const classpath: string[] = []
  const missing: { artifact: Artifact; path: string }[] = []
  // The game's own jar comes last, so that the patches in front of it win.
  for (const library of [
    ...pickLibraries(parts.flatMap((part) => part.libraries ?? [])),
    minecraft.mainJar!,
  ]) {
    const artifact = library.downloads?.artifact
    const path = artifact
      ? join(dev, 'libraries', mavenPath(library.name))
      : join(instance, 'libraries', basename(mavenPath(library.name)))
    classpath.push(path)
    if (artifact && !(await exists(path))) missing.push({ artifact, path })
  }
  const assets = join(dev, 'assets')
  const index = minecraft.assetIndex!
  const { objects } = await Bun.file(
    await download({ ...index, file: index.id }, join(assets, 'indexes', `${index.id}.json`)),
  ).json()
  for (const { hash: sha1 } of Object.values(objects) as { hash: string }[]) {
    const place = `${sha1.slice(0, 2)}/${sha1}`
    const path = join(assets, 'objects', place)
    if (!(await exists(path)))
      missing.push({
        artifact: { sha1, url: `https://resources.download.minecraft.net/${place}` },
        path,
      })
  }
  if (missing.length) console.log(`Getting ${missing.length} of Minecraft's own files`)
  await each(missing, ({ artifact, path }) => download({ ...artifact, file: path }, path))

  const [width, height] = size.split('x')
  const uuid = '0'.repeat(32)
  const given: Record<string, string> = {
    auth_player_name: PLAYER,
    version_name: '1.7.10',
    game_directory: client,
    assets_root: assets,
    assets_index_name: index.id,
    auth_uuid: uuid,
    auth_access_token: '0',
    user_properties: '{}',
    user_type: 'legacy',
  }
  const args = minecraft
    .minecraftArguments!.split(' ')
    .map((word) => word.replace(/\$\{(\w+)\}/g, (_, name) => given[name] ?? ''))
  return Bun.spawn(
    [
      join(jdk, 'bin', 'java'),
      ...(process.platform === 'darwin' ? ['-XstartOnFirstThread'] : []),
      '-Xms2G',
      '-Xmx6G',
      ...parts.flatMap((part) => part['+jvmArgs'] ?? []),
      '-cp',
      classpath.join(':'),
      parts.findLast((part) => part.mainClass)!.mainClass!,
      ...args,
      ...parts
        .flatMap((part) => part['+tweakers'] ?? [])
        .flatMap((tweaker) => ['--tweakClass', tweaker]),
      '--width',
      width!,
      '--height',
      height!,
    ],
    { cwd: client, stdin: 'ignore', stdout: log, stderr: log },
  )
}
