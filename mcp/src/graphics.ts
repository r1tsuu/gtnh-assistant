// The game's video settings and shaders. The client reads them, and only a click on a card in the chat changes one.
import { cpus, totalmem } from 'node:os'

export type Setting = {
  id: string
  value: string
  allowed: string
  about: string
  impact?: string
  /** It can't be changed, since it goes with another setting that's off. */
  off?: boolean
}
type ShaderOption = { id: string; name: string; value: string; allowed: string; about: string }
export type Shaders = {
  on: boolean
  picked?: string
  packs: string[]
  /** The one these are about, which may not be the picked one. */
  pack?: string
  profile?: string
  profiles?: string[]
  options?: ShaderOption[]
  found?: number
  total?: number
}
/** A card the player applied and didn't take back. */
export type Tried = {
  title: string
  /** In seconds. */ ago: number
  changes: string
  before?: number
  beforeLimit: number
  after?: number
  afterLimit: number
  problem?: string
}
export type Graphics = {
  machine: {
    gpu: string
    driver: string
    /** What the game may use, in MB. */ heap: number
    screen: [number, number]
    hertz: number
  }
  fps?: number
  /** The most the game draws, or 0. */ limit: number
  tried: Tried[]
  settings: Setting[]
  /** Not there when Angelica's shaders are turned off in its config. */ shaders?: Shaders
}
export type Change = {
  setting: string
  value: string
  name: string
  from: string
  to: string
  /** For a position on the HUD: what stays, comes and goes. */ lines?: string[]
  /** Which lines of the value are new. */ added?: number[]
}

const LONGEST_ABOUT = 130
const LONGEST_ALLOWED = 160

const cut = (text: string, most: number) =>
  text.length > most ? `${text.slice(0, most - 3).trimEnd()}...` : text

const limited = (fps: number, limit: number) => limit > 0 && fps >= limit * 0.97

const speed = (fps: number, limit: number) =>
  `${fps} FPS${limited(fps, limit) ? ` (the limit is ${limit}, so it could be faster)` : ''}`

function triedText({
  title,
  ago,
  changes,
  before,
  beforeLimit,
  after,
  afterLimit,
  problem,
}: Tried): string {
  const minutes = Math.round(ago / 60)
  const when =
    minutes < 1
      ? 'just now'
      : minutes < 120
        ? `${minutes} min ago`
        : `${Math.round(minutes / 60)} h ago`
  const measured =
    after === undefined
      ? `${before === undefined ? '' : `${speed(before, beforeLimit)} before. `}They didn't measure it after`
      : `${before === undefined ? 'nobody knows the FPS before' : speed(before, beforeLimit)}, then ${speed(after, afterLimit)}`
  return `"${title}", applied ${when}: ${changes}. ${measured}${problem ? `. Went wrong: ${problem}` : ''}`
}

const optionText = ({ id, name, value, allowed, about }: ShaderOption) =>
  [
    `${id}: ${value}`,
    ...(id.endsWith(`/${name}`) ? [] : [name]),
    `can be ${cut(allowed, LONGEST_ALLOWED)}`,
    ...(about ? [cut(about, LONGEST_ABOUT)] : []),
  ].join(' | ')

function shadersText(shaders: Shaders | undefined, find?: string): string[] {
  if (!shaders)
    return [
      "Shaders: Angelica's are turned off in config/angelica-modules.cfg, which takes a restart to change",
    ]
  const {
    on,
    picked,
    packs,
    pack,
    profile,
    profiles = [],
    options = [],
    found = 0,
    total,
  } = shaders
  const list = packs.length ? packs.join(', ') : 'none. They go in the shaderpacks folder'
  return [
    `Shaders/On: ${on ? 'On' : 'Off'}`,
    `Shaders/Pack: ${picked ?? 'none'} | installed: ${list}`,
    ...(pack
      ? [
          ...(pack === picked ? [] : [`What follows is about ${pack}`]),
          profiles.length
            ? `Shaders/Profile: ${profile ?? 'Custom'} | presets: ${profiles.join(', ')}`
            : 'It has no presets',
          find
            ? `${found} of its ${total} options have "${find}" in them${found > options.length ? `, and these are the first ${options.length}` : ''}`
            : `The options its presets set, and the ones the player changed. It has ${total}, and find searches all of them`,
          ...options.map(optionText),
        ]
      : []),
  ]
}

export function graphicsText(
  { machine, fps, limit, tried, settings, shaders }: Graphics,
  find?: string,
  computer = {
    cpu: cpus()[0]?.model.trim() ?? 'unknown',
    threads: cpus().length,
    memory: totalmem(),
  },
): string {
  const word = find?.trim().toLowerCase()
  const shown = settings.filter(
    ({ id, about }) => !word || `${id} ${about}`.toLowerCase().includes(word),
  )
  return [
    `Graphics card: ${machine.gpu}, driver ${machine.driver}`,
    `Processor: ${computer.cpu}, ${computer.threads} threads. Memory: ${Math.round(computer.memory / 2 ** 30)} GB, of which the game may use ${(machine.heap / 1024).toFixed(1)}`,
    `Game window: ${machine.screen.join('x')}, on a ${machine.hertz} Hz screen`,
    fps === undefined
      ? "FPS: not known. It's counted while the chat is open and they don't move"
      : `FPS: ${speed(fps, limit)}, with the chat open, where they stand now`,
    ...(tried.length ? ['', 'Applied before:', ...tried.map(triedText)] : []),
    '',
    ...shadersText(shaders, word),
    '',
    word
      ? `${shown.length} of ${settings.length} video settings have "${find!.trim()}" in them`
      : 'Video settings, with how much each one costs:',
    ...shown.map(({ id, value, allowed, about, impact, off }) =>
      [
        `${id}: ${value}`,
        `can be ${cut(allowed, LONGEST_ALLOWED)}`,
        ...(impact ? [`${impact} impact`] : []),
        ...(off ? ["can't be changed while the setting it goes with is off"] : []),
        ...(about ? [cut(about, LONGEST_ABOUT)] : []),
      ].join(' | '),
    ),
  ].join('\n')
}
