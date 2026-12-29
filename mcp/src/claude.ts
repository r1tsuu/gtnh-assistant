// Claude Code, which answers the chat: where it is, who's signed in, and getting it there from the chat's settings.
import { chmodSync, existsSync, mkdtempSync, rmSync } from 'node:fs'
import { readdir, stat } from 'node:fs/promises'
import { homedir, tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { root } from './config.js'

const isWindows = process.platform === 'win32'

/** Its path, or nothing when it isn't installed. The server may have been started without the shell's PATH. */
export function findClaude(): string | undefined {
  const onPath = Bun.which('claude') ?? undefined
  if (!isWindows)
    return (
      onPath ??
      [
        join(homedir(), '.local/bin/claude'),
        join(homedir(), '.claude/local/claude'),
        '/opt/homebrew/bin/claude',
        '/usr/local/bin/claude',
      ].find((path) => existsSync(path))
    )
  // What npm puts on the PATH is a script. That garbles what it passes on, so it has to be the program itself.
  return [
    ...(onPath?.toLowerCase().endsWith('.exe') ? [onPath] : []),
    join(homedir(), '.local', 'bin', 'claude.exe'),
    ...(onPath
      ? [join(dirname(onPath), 'node_modules', '@anthropic-ai', 'claude-code', 'bin', 'claude.exe')]
      : []),
  ].find((path) => existsSync(path))
}

const running = new Set<Bun.Subprocess>()

/** Has `stopAll` stop it too. */
export function tracked<Child extends Bun.Subprocess>(child: Child): Child {
  running.add(child)
  void child.exited.then(() => running.delete(child))
  return child
}

/** Claude Code still says what an answer used when it's interrupted, so it gets a moment for that. */
export async function stopAll(): Promise<void> {
  const children = [...running]
  for (const child of children) child.kill('SIGINT')
  await Promise.race([Promise.all(children.map((child) => child.exited)), Bun.sleep(3000)])
  for (const child of children) child.kill()
}

/** In bytes. */
export type Progress = { done: number; total: number }

/** Where Anthropic's installer gets Claude Code, and the folder it downloads to. */
const RELEASES = 'https://downloads.claude.ai/claude-code-releases'
const downloads = () => join(homedir(), '.claude', 'downloads')

/** The address of a file the installer is downloading, from its name: claude-2.1.358-linux-x64, or that with .zst or .exe. */
export function release(name: string): string | undefined {
  const [, version, platform, end = ''] =
    name.match(
      /^claude-(\d+\.\d+\.\d+(?:-(?!linux|darwin|win32)\w+)*)-((?:linux|darwin|win32)[\w-]*)(\.zst|\.exe)?$/,
    ) ?? []
  return version && `${RELEASES}/${version}/${platform}/claude${end}`
}

/** The installer says nothing while it downloads, so this looks at how large the file has become. */
async function watchDownload(show: (progress: Progress) => void, isOver: () => boolean) {
  const start = Date.now()
  const totals = new Map<string, number>()
  let isPacked = false
  while (!isOver()) {
    await Bun.sleep(200)
    for (const name of await readdir(downloads()).catch(() => [])) {
      const url = release(name)
      const file = await stat(join(downloads(), name)).catch(() => undefined)
      // One from before is what's left of another try.
      if (!url || !file || file.mtimeMs < start - 1000) continue
      // After a packed one comes what was in it, and that's not a download.
      if (name.endsWith('.zst')) isPacked = true
      else if (isPacked) continue
      if (!totals.has(name)) {
        const about = await fetch(url, { method: 'HEAD' }).catch(() => undefined)
        totals.set(name, about?.ok ? Number(about.headers.get('content-length')) || 0 : 0)
      }
      const total = totals.get(name)!
      if (total && !isOver()) show({ done: Math.min(file.size, total), total })
    }
  }
}

/** Runs Anthropic's installer, which puts it in the home folder. */
export async function install(show: (progress: Progress) => void = () => {}): Promise<string> {
  const script = await fetch(`https://claude.ai/install.${isWindows ? 'ps1' : 'sh'}`)
  if (!script.ok) throw new Error(`Claude Code's installer can't be downloaded (${script.status})`)
  const text = await script.text()
  const dir = mkdtempSync(join(tmpdir(), 'gtnh-install-'))
  let isOver = false
  try {
    let command = ['bash']
    if (isWindows) {
      // PowerShell can't read a whole script from stdin, and only runs one from a file when it's told to.
      const file = join(dir, 'install.ps1')
      await Bun.write(file, text)
      command = ['powershell', '-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass']
      command.push('-File', file)
    }
    const child = tracked(
      Bun.spawn(command, {
        cwd: homedir(),
        stdin: isWindows ? 'ignore' : new Blob([text]),
        stdout: 'pipe',
        stderr: 'pipe',
      }),
    )
    void watchDownload(show, () => isOver)
    const [said, errors] = await Promise.all([
      new Response(child.stdout).text(),
      new Response(child.stderr).text(),
    ])
    const code = await child.exited
    const claude = findClaude()
    if (code || !claude) {
      const words = (errors.trim() || said.trim()).split('\n')
      // PowerShell says what's wrong first, and then where in the script.
      const why = (isWindows ? words[0] : words.at(-1)) ?? ''
      throw new Error(`Claude Code didn't install. ${why}`.trim())
    }
    return claude
  } finally {
    isOver = true
    rmSync(dir, { recursive: true, force: true })
  }
}

/** What the chat's settings show. It's Claude Code's own login, so the same one as in the player's terminal. */
export type Account = {
  installed: boolean
  signedIn: boolean
  email?: string
  /** Such as Max 5x. Without one, they pay the API by the token. */
  plan?: string
  /** It's signed in as far as Claude Code knows, and Claude said no to it. */
  expired?: true
  /** The login is only the game's. Its launcher keeps it in a sandbox, so the mod gave it a home folder of its own. */
  own?: true
}

const isOwn = homedir() === join(root, '.local', 'home')

/** max_5x as Max 5x. */
const planName = (tier: string) => {
  const words = tier.replaceAll('_', ' ')
  return words.charAt(0).toUpperCase() + words.slice(1)
}

export async function account(claude = findClaude()): Promise<Account> {
  if (!claude) return { installed: false, signedIn: false }
  const asked = Bun.spawn([claude, 'auth', 'status'], { stdout: 'pipe', stderr: 'ignore' })
  const said = await new Response(asked.stdout).text()
  if (await asked.exited) return { installed: true, signedIn: false }
  // An older one may say it in words. Then it's signed in all the same.
  const { email, planTier, subscriptionType } = parsed(said)
  const tier = planTier || subscriptionType
  return {
    installed: true,
    signedIn: true,
    ...(isOwn && { own: true }),
    ...(typeof email === 'string' && { email }),
    ...(typeof tier === 'string' && { plan: planName(tier) }),
  }
}

function parsed(text: string): Record<string, any> {
  try {
    return JSON.parse(text) ?? {}
  } catch {
    return {}
  }
}

/** Signs out everything on this computer that uses this login. */
export async function signOut(claude: string): Promise<void> {
  const child = Bun.spawn([claude, 'auth', 'logout'], { stdout: 'ignore', stderr: 'pipe' })
  const errors = await new Response(child.stderr).text()
  if (await child.exited)
    throw new Error(`Signing out didn't work. ${errors.trim().split('\n').at(-1)}`.trim())
}

/** What Claude Code says about a failed answer: the kind, from its last message, and the result itself. */
type Failure = { kind?: string; status?: null | number; reason?: string; text: string }

/** Claude Code's own words are for a terminal. This says what the player can do about it in the game. */
export function explain({ kind, status, reason, text }: Failure): string {
  if (reason === 'prompt_too_long') return 'This chat got too long for Claude. Start a new one.'
  switch (kind) {
    case 'authentication_failed':
    case 'oauth_org_not_allowed':
      return "Claude doesn't accept this login anymore. Sign in again in the settings."
    case 'billing_error':
      return `${text.split(' · ')[0]}. Add credits in the Claude Console, or sign in with a plan in the settings.`
    case 'model_not_found':
      return "Your account can't use this model. Pick another one next to Send."
    case 'overloaded':
    case 'server_error':
      return status
        ? 'Claude has too much to do right now, or something broke there. Try again in a minute.'
        : "Claude can't be reached. Check your internet connection, then try again."
    case 'rate_limit':
      // It says which limit, and when that's over. Commands such as /upgrade only work in a terminal.
      return text
        .replace(/^API Error: /, '')
        .split(' · ')
        .filter((part) => !/(^|\s)\/[a-z]/.test(part))
        .join(', ')
    default:
      return text
  }
}

/** How much of the plan is gone, by everything that uses it. `resets` is in milliseconds. */
export type Limit = { name: string; percent: number; resets?: number }

/** Asking costs nothing. It may change with any version of Claude Code, so without an answer there are no limits. */
export async function limits(claude: string): Promise<Limit[]> {
  const child = tracked(
    Bun.spawn(
      [
        claude,
        '--print',
        '--input-format',
        'stream-json',
        '--output-format',
        'stream-json',
        '--verbose',
        '--tools',
        '',
        '--strict-mcp-config',
        '--setting-sources',
        '',
        '--no-session-persistence',
      ],
      { cwd: tmpdir(), stdin: 'pipe', stdout: 'pipe', stderr: 'ignore' },
    ),
  )
  const late = setTimeout(() => child.kill(), 10_000)
  try {
    const request = { subtype: 'get_usage', skip_behaviors: true }
    void child.stdin.write(
      `${JSON.stringify({ type: 'control_request', request_id: 'usage', request })}\n`,
    )
    void child.stdin.flush()
    for await (const line of lines(child.stdout)) {
      const { type, response } = parsed(line)
      if (type === 'control_response') return readLimits(response?.response?.rate_limits?.limits)
    }
    return []
  } finally {
    clearTimeout(late)
    child.kill()
  }
}

export function readLimits(given: unknown): Limit[] {
  if (!Array.isArray(given)) return []
  return given.flatMap((each) => {
    const model = each?.scope?.model?.display_name
    const name =
      each?.kind === 'session'
        ? 'This session'
        : each?.kind === 'weekly_all'
          ? 'This week'
          : each?.kind === 'weekly_scoped' && model
            ? `This week, ${model}`
            : undefined
    if (!name || typeof each.percent !== 'number') return []
    const resets = Date.parse(each.resets_at)
    return [{ name, percent: each.percent, ...(resets && { resets }) }]
  })
}

export async function* lines(stream: ReadableStream<Uint8Array>) {
  const decoder = new TextDecoder()
  let rest = ''
  for await (const chunk of stream) {
    const whole = (rest + decoder.decode(chunk, { stream: true })).split('\n')
    rest = whole.pop()!
    yield* whole.filter(Boolean)
  }
  if (rest.trim()) yield rest
}

/**
 * Runs Claude Code's own login, and is done once they signed in. It opens the page with $BROWSER, so that gives the
 * link. The page then goes back to a port on this computer, so there's no code to paste. With `api`, they pay by the
 * token instead of with a plan.
 *
 * On Windows it opens the page itself, and there's no link. A script can't stand in for a browser there.
 */
export async function signIn(
  claude: string,
  show: (link: string) => void,
  { api = false } = {},
): Promise<void> {
  const dir = mkdtempSync(join(tmpdir(), 'gtnh-sign-in-'))
  // Also when the player stops the answer, which ends this program right away.
  const clean = () => rmSync(dir, { recursive: true, force: true })
  process.once('exit', clean)
  let login: Bun.Subprocess | undefined
  try {
    const [browser, opened] = [join(dir, 'browser'), join(dir, 'link')]
    if (!isWindows) {
      await Bun.write(
        browser,
        `#!/bin/sh\nprintf %s "$1" > '${opened}.part' && mv '${opened}.part' '${opened}'\n`,
      )
      chmodSync(browser, 0o700)
    }
    const child = tracked(
      Bun.spawn([claude, 'auth', 'login', ...(api ? ['--console'] : [])], {
        env: { ...process.env, ...(!isWindows && { BROWSER: browser }) },
        // Left open: it also waits there for a code.
        stdin: 'pipe',
        stdout: 'ignore',
        stderr: 'pipe',
      }),
    )
    login = child
    const errors = new Response(child.stderr).text()
    let isOver = false
    void child.exited.then(() => (isOver = true))
    while (!isOver && !existsSync(opened)) await Bun.sleep(100)
    if (!isOver) {
      const link = await Bun.file(opened).text()
      if (!/^https:\/\/claude\.(ai|com)\//.test(link))
        throw new Error("Claude Code gave a sign-in link that isn't Claude's")
      show(link)
    }
    if (await child.exited)
      throw new Error(`Signing in didn't work. ${(await errors).trim().split('\n').at(-1)}`.trim())
  } finally {
    login?.kill()
    process.off('exit', clean)
    clean()
  }
}
