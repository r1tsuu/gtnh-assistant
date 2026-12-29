// Setup runs this too. Fetches what sources.toml pins into `.sources/`: checkouts in `git/`, decompiled Java in `decompiled/`.
//
//   bun run sources:fetch                       fetch and decompile what's missing
//   bun run sources:fetch --from <mods folder>  take jars from there, and only download the packs for the rest
//   bun run sources:fetch --decompile IC2       decompile that one again
//   bun run sources:fetch --gently              next to a running game: slower, and only with memory to spare
import { $ } from 'bun'
import { mkdir, open, readdir, readFile, rename, rm, writeFile } from 'node:fs/promises'
import { setPriority } from 'node:os'
import { join } from 'node:path'
import { parseArgs } from 'node:util'
import { decompileAll, notDecompiled, type Options } from './decompile.js'
import { exists, type Pin, readPins, root, sourcesDir } from './pins.js'

/** The commit a folder has. A checkout of a commit has it in HEAD, and an archive gets it in a file of ours. */
const head = async (dir: string) => {
  for (const name of ['.git/HEAD', '.commit']) {
    const file = Bun.file(join(dir, name))
    if (await file.exists()) return (await file.text()).trim()
  }
  return ''
}

/** Where GitHub and GitLab have a commit as an archive. */
export const archive = ({ repo, commit }: Pick<Pin, 'commit' | 'repo'>) =>
  new URL(repo!).host === 'gitlab.com'
    ? `${repo}/-/archive/${commit}/${commit}.tar.gz`
    : `${repo}/archive/${commit}.tar.gz`

/** Launchers' sandboxes have no git. */
const hasGit = Bun.which('git') !== null

async function checkout({ repo, commit }: Pin, part: string) {
  await $`git init -q ${part}`.quiet()
  await $`git -C ${part} remote add origin ${repo}`.quiet()
  await $`git -C ${part} fetch -q --depth 1 origin ${commit}`
    .env({ ...process.env, GIT_TERMINAL_PROMPT: '0' })
    .quiet()
  await $`git -C ${part} checkout -q FETCH_HEAD`.quiet()
}

async function unpack(pin: Pin, part: string) {
  const file = `${part}.tar.gz`
  try {
    await $`curl --fail --location --silent --show-error --output ${file} ${archive(pin)}`.quiet()
    await mkdir(part)
    await $`tar -xzf ${file} -C ${part} --strip-components=1`.quiet()
    await writeFile(join(part, '.commit'), pin.commit!)
  } finally {
    await rm(file, { force: true })
  }
}

async function fetchGit(pin: Pin): Promise<'downloaded' | 'kept'> {
  const dir = join(sourcesDir, 'git', pin.folder!)
  if ((await head(dir)) === pin.commit) return 'kept'
  const part = `${dir}.part`
  await rm(part, { recursive: true, force: true })
  await (hasGit ? checkout : unpack)(pin, part)
  await rm(dir, { recursive: true, force: true })
  await rename(part, dir)
  return 'downloaded'
}

/** Tried again, since one of 230 downloads is easily cut off. */
async function patiently<T>(work: () => Promise<T>, tries = 3): Promise<T> {
  for (let left = tries - 1; ; left--) {
    try {
      return await work()
    } catch (error) {
      if (!left) throw error
      await Bun.sleep(2000 * (tries - left))
    }
  }
}

/** One for each checkout. Two jars can come from the same. */
const checkouts = (pins: Pin[]) => [
  ...new Map(pins.filter((pin) => pin.kind === 'git').map((pin) => [pin.folder!, pin])).values(),
]

/** How many sources there should be, and how many of them a fetch still has to get. */
export async function toFetch(dir = sourcesDir): Promise<{ all: number; missing: number }> {
  const { jars } = await readPins()
  const git = checkouts(jars)
  const heads = await Promise.all(git.map((pin) => head(join(dir, 'git', pin.folder!))))
  const closed = jars.filter((pin) => pin.kind !== 'git' && !pin.extra)
  return {
    // And Minecraft.
    all: git.length + closed.length + 1,
    missing:
      git.filter((pin, i) => heads[i] !== pin.commit).length +
      (await notDecompiled(jars, join(dir, 'decompiled'))).length,
  }
}

/** Brings `.sources/` up to date. Gives what failed, and the rest is there. */
export async function fetchSources(options: Options): Promise<string[]> {
  const pins = await readPins()
  await mkdir(join(sourcesDir, 'git'), { recursive: true })
  const queue = checkouts(pins.jars)
  const counts = { kept: 0, downloaded: 0 }
  const failed: string[] = []
  const work = async () => {
    for (let pin = queue.shift(); pin; pin = queue.shift()) {
      const each = pin
      try {
        counts[await patiently(() => fetchGit(each))]++
        if (counts.downloaded && counts.downloaded % 50 === 0)
          console.log(`${counts.downloaded} downloaded, ${queue.length} to go`)
      } catch (error) {
        failed.push(
          `${pin.jar}: ${error instanceof $.ShellError ? error.stderr.toString().trim() : String(error)}`,
        )
      }
    }
  }
  await Promise.all(Array.from({ length: 8 }, work))
  console.log(`Checkouts: ${counts.downloaded} downloaded, ${counts.kept} already here`)
  // What decompiles them can fail to download, and then the checkouts are still good.
  return [
    ...failed,
    ...(await decompileAll(pins.jars, options).catch((error) => [
      `Decompiling: ${error instanceof $.ShellError ? error.stderr.toString().trim() : error instanceof Error ? error.message : String(error)}`,
    ])),
  ]
}

const lock = join(sourcesDir, '.fetching')

/** Whether a fetch runs now. */
export async function fetching(): Promise<boolean> {
  const pid = Number(await readFile(lock, 'utf8').catch(() => ''))
  if (!pid) return false
  // After a restart of the computer, another program can have its number.
  const command = await $`ps -o args= -p ${pid}`.quiet().nothrow().text()
  return command.includes('fetch.ts')
}

/** Where a fetch in the background says how it's going. */
export const fetchLog = join(root, '.local', 'sources.log')

/** Starts a fetch that goes on after this program is done. The jars to decompile come from the server and the client. */
export async function startFetching(server: string, client?: string): Promise<void> {
  if (await fetching()) return
  // Forge's own jar is next to the server's folders. With its types, what's decompiled reads better.
  const from = (await readdir(server))
    .filter((name) => name.endsWith('.jar'))
    .map((name) => join(server, name))
  for (const folder of [
    join(server, 'mods'),
    join(server, 'libraries'),
    ...(client ? [join(client, 'mods')] : []),
  ])
    if (await exists(folder)) from.push(folder)
  await mkdir(join(root, '.local'), { recursive: true })
  const log = await open(fetchLog, 'w')
  Bun.spawn(
    [process.execPath, import.meta.path, '--gently', ...from.flatMap((path) => ['--from', path])],
    { cwd: root, stdin: 'ignore', stdout: log.fd, stderr: log.fd, detached: true },
  ).unref()
  await log.close()
}

/** A game may be running, so it comes first in everything, and stays when memory runs out. */
async function stepBack() {
  setPriority(19)
  if (process.platform === 'linux') await writeFile('/proc/self/oom_score_adj', '1000')
}

if (import.meta.main) {
  const { values } = parseArgs({
    options: {
      from: { type: 'string', multiple: true, default: [] },
      decompile: { type: 'string', multiple: true, default: [] },
      gently: { type: 'boolean', default: false },
    },
  })
  if (await fetching()) throw new Error(`Another fetch is running. ${fetchLog} says how it's going`)
  await mkdir(sourcesDir, { recursive: true })
  await writeFile(lock, String(process.pid))
  if (values.gently) await stepBack()
  const failed = await fetchSources({
    from: values.from,
    only: values.decompile,
    gently: values.gently,
  }).finally(() => rm(lock, { force: true }))
  if (failed.length) {
    console.error(`${failed.length} failed:\n  ${failed.join('\n  ')}`)
    process.exit(1)
  }
}
