// What a world plays by, in a line or two. It goes along with every question in the game's chat.

/** `mode` is only there for a player who's online. */
export type Rules = {
  pack: string
  difficulty: string
  hardcore: boolean
  mode?: string
  rules: Record<string, string>
  settings: Record<string, boolean>
}

/** The rules that change what's good advice, as the pack starts a world with. */
const USUAL: Record<string, string> = {
  disableHunger: 'false',
  doDaylightCycle: 'true',
  doFireTick: 'true',
  doMobLoot: 'true',
  doMobSpawning: 'true',
  doTileDrops: 'true',
  doWeatherCycle: 'true',
  keepInventory: 'false',
  mobGriefing: 'true',
  naturalRegeneration: 'true',
  'openblocks:spawn_graves': 'true',
  playersSleepingPercentage: '50',
  randomTickSpeed: '3',
  tfEnforcedProgression: 'true',
}
/** GregTech's, which the pack all has on, and what it means when one is off. */
const OFF: Record<string, string> = {
  maintenance: 'multiblocks need no maintenance',
  explosions: "machines don't explode",
  rain: "rain doesn't make machines explode",
  thunder: "thunderstorms don't make machines explode",
  fire: "fire next to machines doesn't make them explode",
  burning: "machines don't catch fire",
  wrench: 'breaking a machine without a wrench is safe',
  cleanroom: 'recipes need no cleanroom',
  lowGravity: 'recipes need no low gravity',
  chunkloaders: "machines don't load chunks",
}

export function rulesText({ pack, difficulty, hardcore, mode, rules, settings }: Rules): string {
  const changed = Object.entries(USUAL)
    .filter(([rule, usual]) => rules[rule] !== undefined && rules[rule] !== usual)
    .map(([rule]) => `${rule} is ${rules[rule]}`)
  // With no explosions at all, the reasons for one don't matter.
  const off = Object.entries(OFF)
    .filter(
      ([setting]) =>
        settings[setting] === false &&
        (settings.explosions !== false || !['rain', 'thunder', 'fire', 'wrench'].includes(setting)),
    )
    .map(([, means]) => means)
  return [
    `GTNH ${pack}, ${difficulty} difficulty${hardcore ? ', HARDCORE: dying ends this world' : ''}${mode ? `, the player is in ${mode} mode` : ''}.`,
    `Pollution is ${settings.pollution === false ? 'OFF: machines make none, so leave it out of any advice' : 'on'}.`,
    changed.length
      ? `Game rules that aren't as usual: ${changed.join(', ')}.`
      : 'Game rules are as usual.',
    off.length
      ? `GregTech settings that aren't as usual: ${off.join(', ')}.`
      : "GregTech's settings are as usual.",
  ].join(' ')
}
