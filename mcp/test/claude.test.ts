import { afterAll, beforeAll, beforeEach, expect, test } from 'bun:test'
import { chmod, mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { delimiter, join } from 'node:path'
import { account, explain, lines, readLimits, release, signIn } from '../src/claude.js'
import { type Period, type Purpose, usage } from '../src/usage.js'

const ANN = { installed: true, signedIn: true, email: 'ann@example.com', plan: 'Max 5x' }
const LINK = 'https://claude.com/cai/oauth/authorize?code=true&state=a%2Fb'
let dir: string
let claude: string

/** Stands in for Claude Code. It's signed in once `signed-in` is there, and it answers with what it was asked. */
const STUB = `#!/bin/sh
here=$(dirname "$0")
case "$1 $2" in
  'auth status') test -e "$here/signed-in" && echo '{"email":"ann@example.com","planTier":"max_5x"}' ;;
  'auth logout') rm "$here/signed-in" ;;
  'auth login')
    test -e "$here/refused" && { echo 'The login was refused' >&2; exit 1; }
    echo "$@" > "$here/login"
    "$BROWSER" "$(cat "$here/link")"
    while ! test -e "$here/signed-in"; do sleep 0.05; done ;;
  *)
    read -r asked
    echo '{"type":"system","subtype":"init","session_id":"s1","model":"stub"}'
    echo '{"type":"stream_event","event":{"type":"content_block_start","content_block":{"type":"text"}}}'
    printf '{"type":"stream_event","event":{"type":"content_block_delta","delta":{"type":"text_delta","text":"Heard: %s"}}}\\n' "$asked"
    test "$asked" = expired && echo '{"type":"assistant","error":"authentication_failed","message":{"content":[]}}' &&
      echo '{"type":"result","is_error":true,"api_error_status":401,"result":"Please run /login"}' && exit 1
    test "$asked" = busy && echo '{"type":"system","subtype":"api_retry","attempt":1,"max_retries":10,"error_status":529}' &&
      echo '{"type":"stream_event","event":{"type":"message_start"}}'
    test "$asked" = wait && { trap 'stopped=1' INT; while ! test "$stopped"; do sleep 0.05; done; }
    echo '{"type":"result","total_cost_usd":9,"modelUsage":{"stub":{"inputTokens":900,"costUSD":9}},"model_usage_since_last_result":{"stub":{"inputTokens":2,"outputTokens":3,"cacheReadInputTokens":40,"cacheCreationInputTokens":5,"costUSD":0.25}}}' ;;
esac
`

beforeAll(async () => {
  dir = await mkdtemp(join(tmpdir(), 'gtnh-claude-'))
  claude = join(dir, 'claude')
  await Bun.write(claude, STUB)
  await chmod(claude, 0o755)
  await Bun.write(
    join(dir, 'config.json'),
    JSON.stringify({ server: { dir: join(dir, 'server'), port: 1 } }),
  )
})
afterAll(() => rm(dir, { recursive: true, force: true }))
beforeEach(async () => {
  await Promise.all(
    ['signed-in', 'refused', 'login', '.local'].map((name) =>
      rm(join(dir, name), { recursive: true, force: true }),
    ),
  )
  await Bun.write(join(dir, 'link'), LINK)
})

const signedIn = () => Bun.write(join(dir, 'signed-in'), '')

test('signing in gives the link and ends once they did', async () => {
  expect(await account(claude)).toEqual({ installed: true, signedIn: false })
  const links: string[] = []
  await signIn(claude, (link) => {
    links.push(link)
    void signedIn()
  })
  expect(links).toEqual([LINK])
  expect(await account(claude)).toEqual(ANN)
})

test('a login that fails says why', async () => {
  await Bun.write(join(dir, 'refused'), '')
  await expect(signIn(claude, () => {})).rejects.toThrow(
    "Signing in didn't work. The login was refused",
  )
})

test("only Claude's own page is shown", async () => {
  await Bun.write(join(dir, 'link'), 'https://claude.com.example.org/login')
  const shown: string[] = []
  await expect(signIn(claude, (link) => shown.push(link))).rejects.toThrow("isn't Claude's")
  expect(shown).toEqual([])
})

type Change = Record<string, any>

/** Runs the program the mod runs, up to its end or until `stopped` says so. */
async function chat(question: object, seen: (change: Change) => unknown = () => {}) {
  const child = Bun.spawn([process.execPath, join(import.meta.dir, '..', 'src', 'chat.ts')], {
    env: {
      ...process.env,
      PATH: [dir, process.env.PATH].join(delimiter),
      GTNH_ASSISTANT_CONFIG: join(dir, 'config.json'),
    },
    stdin: 'pipe',
    stdout: 'pipe',
  })
  void child.stdin.write(`${JSON.stringify(question)}\n`)
  void child.stdin.flush()
  const changes: Change[] = []
  for await (const line of lines(child.stdout)) {
    const change = JSON.parse(line)
    changes.push(change)
    if ((await seen(change)) === 'stop') child.kill()
  }
  await child.exited
  return changes
}

test('the settings sign in, switch and sign out', async () => {
  expect(await chat({ account: 'look' })).toEqual([
    { account: { installed: true, signedIn: false } },
    { end: true },
  ])
  const signing = await chat({ account: 'sign in' }, ({ link }) => link && signedIn())
  expect(signing.slice(-3)).toEqual([{ link: LINK }, { account: ANN }, { end: true }])
  // Once more does nothing, and for another account there's a button of its own.
  await rm(join(dir, 'login'))
  expect(await chat({ account: 'sign in' })).toEqual([{ account: ANN }, { end: true }])
  expect(await Bun.file(join(dir, 'login')).exists()).toBe(false)
  await chat({ account: 'switch', api: true })
  expect(await Bun.file(join(dir, 'login')).text()).toBe('auth login --console\n')
  expect(await chat({ account: 'sign out' })).toEqual([
    { account: { installed: true, signedIn: false } },
    { end: true },
  ])
})

test('a question without a login sends them to the settings', async () => {
  const changes = await chat({ text: 'What do I own?' })
  expect(changes[0]).toEqual({ account: { installed: true, signedIn: false } })
  expect(changes.at(-1)!.error).toContain('signed in')
})

test('what an answer used is counted, also when it was stopped', async () => {
  await signedIn()
  const answered = await chat({ text: 'What do I own?' })
  expect(answered.flatMap(({ parts = [] }) => parts).at(-1).text).toBe('Heard: What do I own?')
  await chat({ text: 'wait' }, ({ parts }) => parts?.length && 'stop')
  const [{ usage }] = (await chat({ usage: true })) as [Change]
  // Only what's new since the last answer, without what the conversation used before.
  expect(usage.all).toMatchObject({ cost: 0.5, tokens: 100 })
  expect(usage.periods[0].models).toEqual([
    { model: 'stub', input: 4, output: 6, cacheRead: 80, cacheWrite: 10, cost: 0.5 },
  ])
})

test('usage goes by day', () => {
  const run = (at: Date, cost: number, purpose: Purpose = 'answer') => ({
    at: at.getTime(),
    for: purpose,
    models: { a: { input: 1, output: 1, cacheRead: 0, cacheWrite: 0, cost } },
  })
  const { periods, all } = usage(
    [
      run(new Date(2026, 9, 1), 100),
      run(new Date(2026, 11, 28, 23, 59), 4),
      run(new Date(2026, 11, 29, 0, 0), 1),
      run(new Date(2026, 11, 29, 13, 5), 2, 'title'),
    ],
    new Date(2026, 11, 29, 14),
  )
  const [today, week, month] = periods as [Period, Period, Period]
  expect([today.cost, week.cost, month.cost, all.cost]).toEqual([3, 7, 7, 107])
  expect(today.extras).toEqual({ cost: 2, tokens: 2 })
  expect(today.bars.map(({ cost }) => cost).filter(Boolean)).toEqual([1, 2])
  expect(week.bars.map(({ cost }) => cost)).toEqual([0, 0, 0, 0, 0, 4, 3])
  expect(month.bars).toHaveLength(30)
})

test("the plan's limits, as far as they're known", () => {
  const resets_at = '2026-12-29T04:40:00+00:00'
  expect(
    readLimits([
      { kind: 'session', percent: 6, resets_at },
      { kind: 'weekly_all', percent: 45, resets_at: null },
      { kind: 'weekly_scoped', percent: 0, scope: { model: { display_name: 'Fable' } } },
      { kind: 'something_new', percent: 1 },
    ]),
  ).toEqual([
    { name: 'This session', percent: 6, resets: Date.parse(resets_at) },
    { name: 'This week', percent: 45 },
    { name: 'This week, Fable', percent: 0 },
  ])
  expect(readLimits(undefined)).toEqual([])
})

test("the installer's download is known by its file", () => {
  const at = 'https://downloads.claude.ai/claude-code-releases/2.1.358'
  expect(release('claude-2.1.358-linux-x64')).toBe(`${at}/linux-x64/claude`)
  expect(release('claude-2.1.358-linux-arm64-musl.zst')).toBe(`${at}/linux-arm64-musl/claude.zst`)
  expect(release('claude-2.1.358-darwin-arm64')).toBe(`${at}/darwin-arm64/claude`)
  expect(release('claude-2.1.358-win32-x64.exe')).toBe(`${at}/win32-x64/claude.exe`)
  expect(release('something-else')).toBeUndefined()
})

test('what went wrong at Claude is said for somebody in the game', async () => {
  expect(
    explain({
      kind: 'rate_limit',
      status: 429,
      text: "You've hit your session limit · resets 4:40am (Europe/London) · /upgrade to get more",
    }),
  ).toBe("You've hit your session limit, resets 4:40am (Europe/London)")
  const failed = (kind: string, status: null | number = 400, reason = 'api_error') =>
    explain({ kind, status, reason, text: 'Credit balance is too low' })
  expect(failed('billing_error')).toStartWith('Credit balance is too low. Add credits')
  expect(failed('server_error', 529)).toContain('in a minute')
  expect(failed('server_error', null)).toContain('internet')
  expect(failed('model_not_found', 404)).toContain('next to Send')
  expect(failed('invalid_request', 400, 'prompt_too_long')).toContain('Start a new one')
  expect(failed('unknown')).toBe('Credit balance is too low')
})

test('a login Claude refuses goes to the settings, and a wait is shown until it goes on', async () => {
  await signedIn()
  const refused = await chat({ text: 'expired' })
  expect(refused).toContainEqual({ account: { installed: true, signedIn: false, expired: true } })
  expect(refused.at(-1)!.error).toContain('Sign in again')
  const waits = (await chat({ text: 'busy' })).flatMap(({ waiting }) => waiting ?? [])
  expect(waits).toEqual(['Claude is busy, trying again (1 of 10)', ''])
})
