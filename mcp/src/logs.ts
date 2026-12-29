// The game's logs and crash reports, without what's private in them: the problems, each once, with the mod they come from.
import { readdir, stat } from 'node:fs/promises'
import { homedir } from 'node:os'
import { basename, join } from 'node:path'

/** Logs get this long in a session, and what matters is mostly at the end. */
const MOST_READ = 24 << 20
const LONGEST_LINE = 400

/** Takes out logins, addresses and the user's name in paths. Whatever leaves this file goes through it. */
export function scrub(text: string): string {
  return (
    text
      .replaceAll(homedir(), '~')
      .replace(/\/(home|Users)\/[^/\s:"']+/g, '/$1/(user)')
      .replace(/\b([A-Z]:\\Users\\)[^\\\s:"']+/gi, '$1(user)')
      .replace(/\beyJ[\w-]{8,}\.[\w-]+\.?[\w-]*/g, '(hidden)')
      .replace(
        /https?:\/\/[^\s"'<>]*(?:webhooks?|token|key|secret|sig(?:nature)?)[^\s"'<>]*/gi,
        '(hidden link)',
      )
      .replace(/\b(bearer|basic)\s+(?=[\w.~+/=-]*[\d=])[\w.~+/=-]{16,}/gi, '$1 (hidden)')
      .replace(
        /((?:token|passw(?:or)?d|secret|api[-_ ]?key|session id)["']?(?:\s*[=:]\s*| is |, ?)["']?|--\w*(?:token|password|secret|key)\s+)(?!\(hidden)[^\s"',)\]}]{6,}/gi,
        '$1(hidden)',
      )
      .replace(/[\w.+-]+@[\w-]+\.[a-z]{2,}\b/gi, '(email)')
      // Four numbers are an address when something says so. Mods have versions like that too.
      .replace(
        /(\/|\b(?:from|to|at|ip|host|address|server|connect\w*)[\s:=]+\/?)(?!127\.0\.0\.1|0\.0\.0\.0)\d{1,3}(?:\.\d{1,3}){3}(?::\d+)?\b/gi,
        '$1(address)',
      )
      .replace(/\b(?!127\.0\.0\.1|0\.0\.0\.0)\d{1,3}(?:\.\d{1,3}){3}:\d{2,5}\b/g, '(address)')
      .replace(/\[?\b(?:[\da-f]{1,4}:){4,7}[\da-f]{1,4}\b\]?(?::\d+)?/gi, '(address)')
  )
}

/** What people wrote to each other, and the commands they ran. */
const isTalk = (message: string) =>
  /^(\[[^\]]*\] ?)*<[^>]{1,40}> |\[CHAT\]|issued server command|^\[[^\]]{1,40}(: | -> )|whispers? to /i.test(
    message,
  )

export type Entry = {
  time: string
  thread: string
  level: string
  logger: string
  message: string
  more: string[]
  starting: boolean
}

export function parseLog(text: string): Entry[] {
  const out: Entry[] = []
  for (const line of text.split(/\r?\n/)) {
    const [, time, thread, level, logger = '', message = ''] =
      /^\[(?:\S+ )?(\d\d:\d\d:\d\d)(?:\.\d+)?\] \[(.*?)\/([A-Z]+)\](?: \[(.*?)\])?: (.*)$/.exec(
        line,
      ) ?? []
    if (time)
      out.push({
        time,
        thread: thread!,
        level: level!,
        logger: logger.replace(/\/.*$/, ''),
        message,
        more: [],
        starting: false,
      })
    else if (line.trim() && out.length && out.at(-1)!.more.length < 200) out.at(-1)!.more.push(line)
  }
  // Every start of the pack has hundreds of warnings that mean nothing.
  const loaded = out.findIndex(
    ({ thread, message }) =>
      thread.startsWith('Client') && /successfully loaded \d+ mods/.test(message),
  )
  // Without either it broke off while starting, and then those warnings may say why.
  const ready =
    loaded < 0
      ? out.findLastIndex(({ message }) =>
          /^Done \([\d.,]+ ?s\)!|event FMLServerStartedEvent/.test(message),
        )
      : loaded
  for (let i = 0; i < ready; i++) out[i]!.starting = true
  return out.filter(({ message }) => !isTalk(message))
}

const PROBLEM = /^(ERROR|FATAL|SEVERE|WARN|WARNING)$/
const GRAVE = /^(ERROR|FATAL|SEVERE)$/
/** Java, the game and the loader are in every trace, and seldom at fault. */
const COMMON =
  /^(java|javax|jdk|sun|com\.sun|net\.minecraft|net\.minecraftforge|cpw\.mods|org\.(spongepowered|apache|objectweb|lwjgl|lwjglx)|io\.netty|it\.unimi|com\.google|com\.gtnewhorizons\.retrofuturabootstrap|me\.eigenraven\.lwjgl3ify)\./

export type Frame = { type: string; method: string; line?: number }

/** The parts of a trace that are a mod's, nearest to the fault first. */
export function frames(lines: string[]): Frame[] {
  const out: Frame[] = []
  for (const line of lines) {
    const [, name, source] = /^\s*at (?:[^\s/(]+\/{1,2})*([\w.$]+)\(([^)]*)\)/.exec(line) ?? []
    if (!name) continue
    const dot = name.lastIndexOf('.')
    const number = /:(\d+)$/.exec(source!)?.[1]
    // Mixins add a mod's code to someone else's class, and leave its ID in the method's name.
    if (!COMMON.test(name) || /\$[a-z]+\d+\$/.test(name))
      out.push({
        type: name.slice(0, dot),
        method: name.slice(dot + 1),
        ...(number && { line: Number(number) }),
      })
  }
  return out
}

/** Where a frame's code is, when the sources have it. */
export type Where = (type: string) => Promise<undefined | { mod: string; path: string }>

async function framesText(lines: string[], where: Where, most: number): Promise<string> {
  const seen = new Set<string>()
  const out: string[] = []
  for (const { type, method, line } of frames(lines)) {
    if (out.length >= most) break
    if (seen.has(`${type}.${method}`)) continue
    seen.add(`${type}.${method}`)
    const found = await where(type)
    out.push(
      `  at ${type}.${method}${line ? `:${line}` : ''}${found ? `, from ${found.mod}, ${found.path}` : ''}`,
    )
  }
  return out.join('\n')
}

export type LogFile = {
  half: 'client' | 'server'
  path: string
  text: string
  changed: Date
  cut: boolean
}

/** @param earlier 0 for the last start of the game, 1 for the one before it */
export async function readLog(
  half: 'client' | 'server',
  dir: string,
  earlier: number,
): Promise<LogFile | undefined> {
  // Their numbers go up until there are three, so only their dates say which is which.
  const old = (
    await Promise.all(
      [1, 2, 3].map(async (number) => ({
        name: `fml-${half}-${number}.log`,
        changed:
          (await stat(join(dir, 'logs', `fml-${half}-${number}.log`)).catch(() => undefined))
            ?.mtimeMs ?? 0,
      })),
    )
  )
    .filter(({ changed }) => changed)
    .sort((a, b) => b.changed - a.changed)
  for (const name of earlier
    ? old.slice(earlier - 1, earlier).map((each) => each.name)
    : [`fml-${half}-latest.log`, 'latest.log']) {
    const file = Bun.file(join(dir, 'logs', name))
    if (!(await file.exists())) continue
    const from = Math.max(0, file.size - MOST_READ)
    return {
      half,
      path: `logs/${name}`,
      text: await file.slice(from).text(),
      changed: new Date(file.lastModified),
      cut: from > 0,
    }
  }
  return undefined
}

const shape = ({ level, logger, message, more }: Entry) =>
  `${level}|${logger}|${message.replace(/0x[\da-f]+|@[\da-f]{4,}|-?\d+(\.\d+)?/gi, '#').slice(0, 200)}|${more.find((line) => /^\s*at /.test(line)) ?? ''}`
const short = (text: string) =>
  text.length > LONGEST_LINE ? `${text.slice(0, LONGEST_LINE)}...` : text
const seconds = (time: string) => time.split(':').reduce((sum, part) => sum * 60 + Number(part), 0)

/** The problems in a log, each once, worst and latest first. With `find`, whatever has those words, in order. */
export async function logText(
  log: LogFile,
  options: { find?: string; minutes?: number; limit: number; starting: boolean },
  where: Where,
): Promise<string> {
  const all = parseLog(log.text)
  const head = `${log.half === 'server' ? 'Server' : 'Client'}, ${log.path}, last written ${log.changed.toLocaleTimeString('en-GB')} on ${log.changed.toLocaleDateString('en-CA')}${log.cut ? ' (only the end of it)' : ''}`
  const now = seconds(log.changed.toLocaleTimeString('en-GB'))
  // It only has times, so one later than the end is from the day before.
  const recent = ({ time }: Entry) =>
    !options.minutes || (now - seconds(time) + 86_400) % 86_400 <= options.minutes * 60
  const words = options.find?.toLowerCase().split(/\s+/).filter(Boolean) ?? []
  if (words.length) {
    const hits = all.filter(
      (entry) =>
        recent(entry) &&
        words.every((word) =>
          `${entry.level} ${entry.logger} ${entry.message}\n${entry.more.join('\n')}`
            .toLowerCase()
            .includes(word),
        ),
    )
    const shown = hits.slice(-options.limit)
    const rows = await Promise.all(
      shown.map(async (entry) =>
        [
          `${entry.time} ${entry.level}${entry.logger && ` [${entry.logger}]`} ${short(entry.message)}`,
          ...entry.more
            .filter((line) => !/^\s*(at |\.\.\. )/.test(line))
            .slice(0, 3)
            .map((line) => `  ${short(line.trim())}`),
          await framesText(entry.more, where, 4),
        ]
          .filter(Boolean)
          .join('\n'),
      ),
    )
    return scrub(
      [
        `${head}. ${hits.length} entries with ${options.find}${hits.length > shown.length ? `, the last ${shown.length}` : ''}:`,
        ...rows,
      ].join('\n'),
    )
  }
  const groups = new Map<string, Entry[]>()
  let skipped = 0
  for (const entry of all) {
    if (!PROBLEM.test(entry.level) || !recent(entry)) continue
    if (entry.starting && !options.starting) skipped++
    else groups.set(shape(entry), [...(groups.get(shape(entry)) ?? []), entry])
  }
  const weight = (each: Entry[]) =>
    (GRAVE.test(each[0]!.level) ? 2 : 0) + (each[0]!.more.length ? 1 : 0)
  const order = [...groups.values()]
    .map((each, i) => ({ each, i }))
    .sort((a, b) => weight(b.each) - weight(a.each) || b.i - a.i)
    .map(({ each }) => each)
  const rows = await Promise.all(
    order.slice(0, options.limit).map(async (each) => {
      const last = each.at(-1)!
      const often = each.length > 1 ? ` (${each.length} times, from ${each[0]!.time})` : ''
      const causes = last.more
        .filter((line) => !/^\s*(at |\.\.\. )/.test(line))
        .slice(0, 3)
        .map((line) => `  ${short(line.trim())}`)
      return [
        `${last.time}${often} ${last.level}${last.logger && ` [${last.logger}]`} ${short(last.message)}`,
        ...causes,
        await framesText(last.more, where, 4),
      ]
        .filter(Boolean)
        .join('\n')
    }),
  )
  return scrub(
    [
      `${head}. ${order.length ? `${order.length} different problems${order.length > rows.length ? `, the worst ${rows.length}` : ''}:` : 'No problems'}`,
      ...rows,
      ...(all.length && !all.some(({ starting }) => starting)
        ? ["It never got past starting, or this isn't the whole log"]
        : []),
      ...(skipped
        ? [
            `${skipped} warnings and errors from while it was starting aren't shown. Most packs have those. Use starting to see them`,
          ]
        : []),
    ].join('\n'),
  )
}

export type Crash = { half: 'client' | 'server'; name: string; path: string; changed: Date }

/** The newest first. Java's own crashes, hs_err files, are in the game's folder itself. */
export async function crashes(half: 'client' | 'server', dir: string): Promise<Crash[]> {
  const list = async (folder: string, fits: RegExp) =>
    (await readdir(folder).catch(() => []))
      .filter((name) => fits.test(name))
      .map((name) => join(folder, name))
  const paths = [
    ...(await list(join(dir, 'crash-reports'), /^crash-.*\.txt$/)),
    ...(await list(dir, /^hs_err_pid\d+\.log$/)),
  ]
  const all = await Promise.all(
    paths.map(async (path) => ({
      half,
      name: basename(path),
      path,
      changed: (await stat(path)).mtime,
    })),
  )
  return all.sort((a, b) => b.changed.getTime() - a.changed.getTime())
}

/** What went wrong in a crash report, without its list of mods. */
export async function crashText(text: string, where: Where): Promise<string> {
  if (!text.trim())
    return 'The file is empty, so the game was closed or killed while writing it. The log of that run may have more'
  if (/^#\s*$/m.test(text.slice(0, 200))) {
    // Java itself died, or something it ran outside of Java.
    const head = text
      .split('\n')
      .filter((line) => /^# {1,2}\S/.test(line))
      .slice(0, 14)
      .map((line) => line.replace(/^#\s*/, ''))
    return scrub(
      [
        "Java itself crashed, so a driver, a native library or Java is at fault rather than a mod's Java code:",
        ...head,
      ].join('\n'),
    )
  }
  const lines = text.split(/\r?\n/)
  const value = (name: string) =>
    lines
      .find((line) => line.trimStart().startsWith(`${name}: `))
      ?.trim()
      .slice(name.length + 2)
  const start = lines.findIndex((line) => line.startsWith('Description: '))
  const end = lines.findIndex((line, i) => i > start && line.startsWith('A detailed walkthrough'))
  if (start < 0)
    return scrub(
      [
        "It isn't laid out like the game's own reports. It starts with:",
        ...lines.slice(0, 40).map(short),
      ].join('\n'),
    )
  const trace = lines.slice(start + 1, end < 0 ? start + 120 : end)
  const causes = trace
    .filter((line) => line.trim() && !/^\s*(at |\.\.\. )/.test(line))
    .slice(0, 6)
    .map(short)
  // The block, mob or screen it was busy with.
  const details = lines
    .slice(end < 0 ? lines.length : end)
    .join('\n')
    .split(/^-- /m)
    .slice(1)
    .filter((part) => !/^(System Details|Head)/.test(part))
    .slice(0, 5)
    .map((part) => {
      const [title, ...rest] = part.split('\n')
      const facts = rest
        .filter((line) => /^\t[^\t].*?: /.test(line) && !/^\s*at /.test(line))
        .slice(0, 12)
        .map((line) => `  ${short(line.trim())}`)
      return facts.length ? `${title!.replace(/ --.*$/, '')}\n${facts.join('\n')}` : ''
    })
  const suspects = await framesText(trace, where, 8)
  const vanilla = trace
    .filter((line) => /^\s*at /.test(line))
    .slice(0, 6)
    .map((line) => `  ${line.trim()}`)
    .join('\n')
  return scrub(
    [
      `Time: ${value('Time') ?? 'unknown'}`,
      `What it was doing: ${value('Description') ?? 'unknown'}`,
      ...causes,
      suspects
        ? `The mods' code in it, nearest to the fault first:\n${suspects}`
        : `No mod's code is in the trace itself:\n${vanilla}`,
      ...details.filter(Boolean),
      ...(value('Memory') ? [`Memory: ${value('Memory')}`] : []),
    ].join('\n'),
  )
}
