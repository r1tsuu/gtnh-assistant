import { afterAll, beforeAll, expect, test } from 'bun:test'
import { mkdir, mkdtemp, rm, utimes } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { crashes, crashText, frames, logText, parseLog, readLog, scrub } from '../src/logs.js'

const nowhere = async () => undefined
const inGregTech = async (type: string) =>
  type.startsWith('gregtech.')
    ? { mod: 'GT5-Unofficial', path: `git/GT5-Unofficial/${type.replaceAll('.', '/')}.java` }
    : undefined

test('logins, addresses and names in paths are taken out', () => {
  const gone: [string, string][] = [
    [
      '(Session ID is token:0123456789abcdef0123456789abcdef:41c82c877afb4024ba5713d2c99cae77)',
      '0123456789abcdef',
    ],
    ['args: --username Alex --accessToken abcdefghijklmnop --version 1.7.10', 'abcdefghijklmnop'],
    ['accessToken=abcdefghijklmnop', 'abcdefghijklmnop'],
    ['{"access_token": "abcdefghijklmnop"}', 'abcdefghijklmnop'],
    ['password: hunter2hunter2', 'hunter2'],
    ['Authorization: Bearer abc123abc123abc123', 'abc123'],
    ['got eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxMjM0In0.abcdefg back', 'eyJ'],
    ['https://discord.com/api/webhooks/123/abcdef', 'abcdef'],
    ['Alex[/203.0.113.7:51234] logged in with entity id 5', '203.0.113.7'],
    ['Connecting to 203.0.113.7, 25565', '203.0.113.7'],
    ['from [2001:db8:0:0:1:2:3:4]:5000', '2001:db8'],
    ['write to alex@example.com', 'alex@'],
    ['at /home/alex/games/x', 'alex'],
    ['at C:\\Users\\Alex\\games', 'Alex'],
  ]
  for (const [text, secret] of gone) expect(scrub(text)).not.toContain(secret)
  // It only looks like one.
  for (const text of [
    'Basic Macerator at 1, 2, 3',
    'bearer of bad news',
    'NotEnoughItems 2.8.44.7 loaded',
    '127.0.0.1:25570',
    'Unknown token in recipe',
    'secret chamber door',
    '05:42:35 took 12 ms',
    'key: energy',
  ])
    expect(scrub(text)).toBe(text)
})

const line = (time: string, level: string, logger: string, message: string) =>
  `[${time}] [Server thread/${level}] [${logger}/${logger}]: ${message}`
const LOG = [
  line('10:00:00', 'WARN', 'FML', 'something at the start'),
  line('10:00:01', 'TRACE', 'gregtech', 'Sent event FMLServerStartedEvent to mod gregtech'),
  line('10:00:02', 'WARN', 'FML', 'slow by 10 ms'),
  line('10:00:03', 'WARN', 'FML', 'slow by 25 ms'),
  line('10:00:04', 'INFO', 'FML', '<Alex> my secret base is at 5 5, WARN'),
  line('10:00:05', 'INFO', 'MobsInfo[Random things]', 'all good'),
  line('10:20:00', 'ERROR', 'FML', 'Exception ticking a machine'),
  'java.lang.NullPointerException: no recipe',
  '\tat Launch//net.minecraft.world.World.func_1(World.java:5)',
  '\tat Launch//gregtech.api.Machine.run(Machine.java:42)',
  'Caused by: java.lang.IllegalStateException: empty',
].join('\n')
const log = {
  half: 'server' as const,
  path: 'logs/fml-server-latest.log',
  text: LOG,
  changed: new Date(2026, 0, 2, 10, 21, 0),
  cut: false,
}

test('entries keep their trace, and what people wrote is left out', () => {
  const all = parseLog(LOG)
  expect(all.map(({ logger }) => logger)).toEqual([
    'FML',
    'gregtech',
    'FML',
    'FML',
    'MobsInfo[Random things]',
    'FML',
  ])
  expect(all.map(({ starting }) => starting)).toEqual([true, false, false, false, false, false])
  expect(all.at(-1)!.more).toHaveLength(4)
  expect(frames(all.at(-1)!.more)).toEqual([
    { type: 'gregtech.api.Machine', method: 'run', line: 42 },
  ])
})

test("the same problem shows once, the worst first, with the mod it's in", async () => {
  const text = await logText(log, { limit: 10, starting: false }, inGregTech)
  expect(text).toContain('2 different problems')
  expect(text.indexOf('Exception ticking')).toBeLessThan(text.indexOf('slow by 25'))
  expect(text).toContain('10:00:03 (2 times, from 10:00:02)')
  expect(text).toContain('gregtech.api.Machine.run:42, from GT5-Unofficial')
  expect(text).toContain('Caused by: java.lang.IllegalStateException: empty')
  expect(text).toContain('1 warnings and errors from while it was starting')
  expect(text).not.toContain('secret base')
  expect(await logText(log, { limit: 10, starting: false, minutes: 5 }, nowhere)).not.toContain(
    'slow by',
  )
  const found = await logText(log, { limit: 10, starting: false, find: 'all good' }, nowhere)
  expect(found).toContain('1 entries')
  expect(
    await logText(log, { limit: 10, starting: false, find: 'secret base' }, nowhere),
  ).toContain('0 entries')
})

test('a start that broke off shows its warnings', async () => {
  const text = await logText(
    { ...log, text: LOG.split('\n')[0]! },
    { limit: 10, starting: false },
    nowhere,
  )
  expect(text).toContain('something at the start')
  expect(text).toContain('never got past starting')
})

let dir = ''
beforeAll(async () => {
  dir = await mkdtemp(join(tmpdir(), 'gtnh-logs-'))
  await mkdir(join(dir, 'logs'))
  await mkdir(join(dir, 'crash-reports'))
  for (const [i, name] of [
    'logs/fml-server-1.log',
    'logs/fml-server-2.log',
    'logs/fml-server-latest.log',
    'crash-reports/crash-1.txt',
    'hs_err_pid12.log',
  ].entries()) {
    await Bun.write(join(dir, name), name)
    await utimes(join(dir, name), 1000 + i, 1000 + i)
  }
})
afterAll(() => rm(dir, { recursive: true }))

test('the run before is the newest of the old logs, whatever its number', async () => {
  expect((await readLog('server', dir, 0))?.path).toBe('logs/fml-server-latest.log')
  expect((await readLog('server', dir, 1))?.path).toBe('logs/fml-server-2.log')
  expect((await readLog('server', dir, 2))?.path).toBe('logs/fml-server-1.log')
  expect(await readLog('server', dir, 3)).toBeUndefined()
  expect(await readLog('client', dir, 0)).toBeUndefined()
  expect((await crashes('server', dir)).map(({ name }) => name)).toEqual([
    'hs_err_pid12.log',
    'crash-1.txt',
  ])
})

test('a crash report says what it was doing, and whose code it was in', async () => {
  const report = [
    '---- Minecraft Crash Report ----',
    '// Hi',
    '',
    'Time: 1/2/26, 10:00',
    'Description: Ticking block entity',
    '',
    'java.lang.NullPointerException: no recipe',
    '\tat Launch//net.minecraft.world.World.func_1(World.java:5)',
    '\tat Launch//gregtech.api.Machine.run(Machine.java:42)',
    '',
    'A detailed walkthrough of the error, its code path and all known details is as follows:',
    '-- Head --',
    'Stacktrace:',
    '-- Block entity being ticked --',
    'Details:',
    '\tName: BaseMetaTileEntity',
    '\tBlock location: World: (1,2,3)',
    '-- System Details --',
    '\tMemory: 5 bytes',
    '\tModlist: huge',
  ].join('\n')
  const text = await crashText(report, inGregTech)
  expect(text).toContain('Ticking block entity')
  expect(text).toContain('gregtech.api.Machine.run:42, from GT5-Unofficial')
  expect(text).toContain('Block location: World: (1,2,3)')
  expect(text).not.toContain('huge')
  expect(await crashText(report.replace(/.*gregtech.*\n/, ''), nowhere)).toContain(
    "No mod's code is in the trace itself",
  )
  expect(await crashText('', nowhere)).toContain('The file is empty')
  expect(await crashText('Something else\nentirely', nowhere)).toContain('entirely')
  expect(
    await crashText(
      '#\n# A fatal error has been detected by the Java Runtime Environment:\n#\n#  SIGSEGV (0xb)\n# Problematic frame:\n# C  [libGL.so+0x1]\n',
      nowhere,
    ),
  ).toContain('libGL.so')
})
