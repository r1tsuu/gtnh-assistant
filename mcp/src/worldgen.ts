// What can generate on each planet: ore veins, small ores and underground fluids. It's what the generator picks from,
// the same for every world, so none of it gives away where something is.

export type Planet = {
  name: string
  /** NEI's two letters for it. */
  short: string
  /** NEI's tier. 0 needs no rocket, and up to 9 it's the rocket's. */
  tier: number
  ids: number[]
  /** How many of 100 places for a vein get one. */
  veinChance?: number
  asteroids?: boolean
  /** The heights don't count here: veins go by the ground there is. */
  anyHeight?: boolean
}
/** `ores` has the primary, secondary, in-between and sporadic one. `planets` has the heights on each. */
export type Mix = {
  id: string
  name: string
  ores: [string, string, string, string]
  weight: number
  size: number
  density: number
  planets: Record<string, [number, number]>
}
export type SmallOre = {
  ore: string
  height: [number, number]
  perChunk: number
  planets: string[]
}
/** `chance` is out of 10000, and `amount` is what a cycle gives from one untouched chunk, in liters. */
export type Fluid = {
  name: string
  planets: Record<string, { chance: number; amount: [number, number] }>
}
export type WorldgenData = {
  planets: Record<string, Planet>
  veins: Mix[]
  small: SmallOre[]
  materials: Record<string, { name: string; item?: string }>
  fluids: Record<string, Fluid>
}

const flat = (text: string) =>
  text
    .toLowerCase()
    .replaceAll('α', 'alpha')
    .replace(/^the\s+/, '')
    .replace(/[^a-z0-9]/g, '')
    .replace('barnarda', 'barnard')
const percent = (share: number) => {
  const value = share * 100
  return `${value >= 10 ? Math.round(value) : value >= 0.1 ? Math.round(value * 10) / 10 : Math.round(value * 1000) / 1000}%`
}
const some = (count: number, what: string, more = `${what}s`) =>
  `${count} ${count === 1 ? what : more}`
const heightText = ([low, high]: [number, number]) => `y ${low} to ${high}`

/** The planet somebody means, by its name, NEI's letters for it, or a dimension's number. */
export function findPlanet({ planets }: WorldgenData, text: string): string {
  const all = Object.entries(planets)
  if (/^-?\d+$/.test(text.trim())) {
    const id = Number(text)
    const found = all.find(([, planet]) => planet.ids.includes(id))
    if (!found)
      throw new Error(
        `GregTech puts nothing in dimension ${id}, or doesn't know which planet it is`,
      )
    return found[0]
  }
  const wanted = flat(text)
  const names = ([key, planet]: (typeof all)[number]) => [
    flat(planet.name),
    flat(key),
    flat(planet.short),
  ]
  const exact = all.find((each) => names(each).includes(wanted))
  if (exact) return exact[0]
  const close = wanted
    ? all.filter((each) =>
        names(each)
          .slice(0, 2)
          .some((name) => name.includes(wanted)),
      )
    : []
  if (close.length === 1) return close[0]![0]
  throw new Error(
    close.length
      ? `${text} could be ${close.map(([, planet]) => planet.name).join(', ')}. Pick one`
      : `There's no planet called ${text}. There are: ${all.map(([, planet]) => planet.name).join(', ')}`,
  )
}

/** The ores some words are about: the one with exactly that name, or else every one that has all the words. */
export function findOres(
  { materials }: WorldgenData,
  text: string,
): { ores: string[]; others: string[] } {
  if (/^[^\s:]+:.+@\d+$/.test(text))
    return {
      ores: Object.keys(materials).filter((ore) => materials[ore]!.item === text),
      others: [],
    }
  const words = text
    .toLowerCase()
    .replace(/\b(?:small|ores?|veins?)\b/g, ' ')
    .split(/\s+/)
    .filter(Boolean)
  const nameOf = (ore: string) =>
    materials[ore]!.name.toLowerCase()
      .replace(/\bore\b/g, '')
      .replace(/\s+/g, ' ')
      .trim()
  const fits = words.length
    ? Object.keys(materials).filter((ore) =>
        words.every((word) => `${nameOf(ore)} ${ore.toLowerCase()}`.includes(word)),
      )
    : []
  const exact = fits.filter((ore) => nameOf(ore) === words.join(' '))
  return exact.length
    ? { ores: exact, others: fits.filter((ore) => !exact.includes(ore)) }
    : { ores: fits, others: [] }
}

/** The part of a planet's veins that are of this kind. The generator picks one by weight. */
function shares({ veins }: WorldgenData, planet: string): Map<string, number> {
  const here = veins.filter((vein) => vein.planets[planet])
  const all = here.reduce((sum, vein) => sum + vein.weight, 0)
  return new Map(here.map((vein) => [vein.id, vein.weight / all]))
}

const nameOf = (data: WorldgenData, ore: string) => data.materials[ore]?.name ?? ore
const keyed = (data: WorldgenData, ore: string) =>
  `${nameOf(data, ore)}${data.materials[ore]?.item ? ` (${data.materials[ore]!.item})` : ''}`
const tierText = ({ tier }: Planet) => `T${tier}`
const layers = (data: WorldgenData, { ores: [primary, secondary, between, sporadic] }: Mix) =>
  `top ${nameOf(data, primary)}, middle ${nameOf(data, between)}, bottom ${nameOf(data, secondary)}, all through it ${nameOf(data, sporadic)}`
const built = ({ size, density, weight }: Mix) =>
  `size ${size}, density ${density}, weight ${weight}`
const placeText = (planet: Planet, height: [number, number]) =>
  planet.asteroids
    ? 'in asteroids'
    : planet.anyHeight
      ? "at the ground's height"
      : heightText(height)
const byTier = (data: WorldgenData) => {
  const order = Object.keys(data.planets)
  return (a: string, b: string) =>
    data.planets[a]!.tier - data.planets[b]!.tier || order.indexOf(a) - order.indexOf(b)
}

const TIERS =
  "T is NEI's tier for a planet: T0 needs no rocket, T1 to T9 need a rocket of that tier, and T10 is the Deep Dark."
const ABOUT_END =
  "The main island has The End's, and so do the big islands further out. The asteroids between them have the other."
const VEIN_NOTE =
  "The percentages are of the veins there, by weight. A vein that finds no place is rolled again, so they're close but not exact."

export function oreText(data: WorldgenData, text: string, only?: string): string {
  const { ores, ...close } = findOres(data, text)
  let { others } = close
  let veins = data.veins.filter((vein) => vein.ores.some((ore) => ores.includes(ore)))
  if (!ores.length) {
    // They may have named the vein.
    const words = text
      .toLowerCase()
      .replace(/\bveins?\b/g, ' ')
      .split(/\s+/)
      .filter(Boolean)
    veins = words.length
      ? data.veins.filter((vein) => words.every((word) => vein.name.toLowerCase().includes(word)))
      : []
    others = []
    if (!veins.length)
      throw new Error(
        `No vein or small ore on any planet has "${text}". It may come from processing another ore: look at get_recipes`,
      )
  }
  const small = data.small.filter((each) => ores.includes(each.ore))
  const out = [
    ores.length
      ? `Ores: ${ores.map((ore) => keyed(data, ore)).join(', ')}`
      : `No ore is called that, but ${veins.length === 1 ? 'a vein is' : 'veins are'}: ${veins.map((vein) => vein.name).join(', ')}`,
  ]
  if (others.length)
    out.push(
      `Not in here, but close: ${others
        .slice(0, 12)
        .map((ore) => nameOf(data, ore))
        .join(', ')}`,
    )
  const on = (planet: string) => !only || planet === only

  const places = new Map<string, { share: number; veins: string[] }>()
  for (const planet of Object.keys(data.planets).filter(on)) {
    const share = shares(data, planet)
    const here = veins.filter((vein) => vein.planets[planet]).sort((a, b) => b.weight - a.weight)
    if (here.length)
      places.set(planet, {
        share: here.reduce((sum, vein) => sum + share.get(vein.id)!, 0),
        veins: here.map(
          (vein) =>
            `${vein.name} ${percent(share.get(vein.id)!)} ${placeText(data.planets[planet]!, vein.planets[planet]!)}`,
        ),
      })
  }
  const shown = veins.filter((vein) => Object.keys(vein.planets).some(on))
  if (shown.length) {
    out.push('', '## Veins that have it')
    for (const vein of shown) out.push(`${vein.name}: ${layers(data, vein)} | ${built(vein)}`)
    out.push(
      '',
      '## Where, and how many of the veins there have it',
      ...[...places]
        .sort(([a], [b]) => byTier(data)(a, b))
        .map(
          ([planet, { share, veins }]) =>
            `${data.planets[planet]!.name} (${tierText(data.planets[planet]!)}): ${percent(share)}. ${veins.join('; ')}`,
        ),
      VEIN_NOTE,
    )
  } else out.push(only ? `No vein on ${data.planets[only]!.name} has it.` : 'No vein has it.')

  const lines = small.flatMap((each) => {
    const planets = each.planets.filter(on).sort(byTier(data))
    return planets.length
      ? [
          `${nameOf(data, each.ore)}: ${heightText(each.height)}, up to ${each.perChunk} a chunk, on ${planets.map((planet) => `${data.planets[planet]!.name} (${tierText(data.planets[planet]!)})`).join(', ')}`,
        ]
      : []
  })
  if (lines.length) out.push('', '## As small ore, spread through the ground', ...lines)
  return [...out, '', TIERS].join('\n')
}

const amountText = ([low, high]: [number, number]) => `${low} to ${high} L`
const FLUID_NOTE =
  "The chance is for a field of 8x8 chunks. The amount is what one untouched chunk gives in a cycle at full speed. It goes down as it's pumped, and high ones are rare."

export function fluidText(data: WorldgenData, text: string, only?: string): string {
  const wanted = text
    .toLowerCase()
    .replace(/^fluid:/, '')
    .trim()
  const all = Object.entries(data.fluids)
  const exact = all.filter(
    ([key, fluid]) => key.toLowerCase() === wanted || fluid.name.toLowerCase() === wanted,
  )
  const words = wanted.split(/\s+/).filter(Boolean)
  const found = exact.length
    ? exact
    : all.filter(([key, fluid]) =>
        words.every((word) => `${fluid.name} ${key}`.toLowerCase().includes(word)),
      )
  if (!found.length || !words.length)
    throw new Error(
      `No planet has "${text}" underground. There's ${all
        .map(([, fluid]) => fluid.name)
        .sort()
        .join(', ')}`,
    )
  const out: string[] = []
  for (const [key, fluid] of found) {
    const planets = Object.keys(fluid.planets).filter(
      (planet) => data.planets[planet] && (!only || planet === only),
    )
    out.push(`## ${fluid.name} (fluid:${key})`)
    // The most a cycle gives on average, first.
    const worth = (planet: string) =>
      fluid.planets[planet]!.chance * fluid.planets[planet]!.amount[1]
    out.push(
      ...planets
        .sort((a, b) => worth(b) - worth(a))
        .map(
          (planet) =>
            `${data.planets[planet]!.name} (${tierText(data.planets[planet]!)}): ${percent(fluid.planets[planet]!.chance / 10000)} of the fields, ${amountText(fluid.planets[planet]!.amount)}`,
        ),
    )
    if (!planets.length)
      out.push(
        `Not on ${data.planets[only!]!.name}. It's on ${Object.keys(fluid.planets)
          .map((planet) => data.planets[planet]?.name ?? planet)
          .join(', ')}`,
      )
  }
  return [...out, '', FLUID_NOTE, TIERS].join('\n')
}

export function planetText(data: WorldgenData, planet: string): string {
  const about = data.planets[planet]!
  const share = shares(data, planet)
  const veins = data.veins
    .filter((vein) => share.has(vein.id))
    .sort((a, b) => b.weight - a.weight || a.name.localeCompare(b.name))
  const small = data.small
    .filter((each) => each.planets.includes(planet))
    .sort((a, b) => b.perChunk - a.perChunk)
  const fluids = Object.values(data.fluids)
    .flatMap(({ name, planets }) => (planets[planet] ? [{ name, ...planets[planet] }] : []))
    .sort((a, b) => b.chance - a.chance)
  const out = [
    `${about.name} (${tierText(about)}${about.ids.length ? `, dimension ${about.ids.join(', ')}` : ''})${about.veinChance === undefined || !veins.length ? '' : `. ${about.asteroids ? 'Its ores are in asteroids' : `${about.veinChance}% of the places for a vein have one, and those are 48 blocks apart`}`}`,
  ]
  const beside = Object.values(data.planets).filter(
    (other) => other !== about && other.ids.some((id) => about.ids.includes(id)),
  )
  if (beside.length)
    out.push(
      `The same dimension also has ${beside.map(({ name }) => name).join(', ')}, with a list of its own. ${ABOUT_END}`,
    )
  out.push(
    '',
    `## ${some(veins.length, 'kind of vein', 'kinds of veins')}`,
    ...veins.map(
      (vein) =>
        `${percent(share.get(vein.id)!)} ${vein.name}: ${layers(data, vein)} | ${placeText(about, vein.planets[planet]!)} | ${built(vein)}`,
    ),
  )
  if (veins.length) out.push(VEIN_NOTE)
  out.push(
    '',
    `## ${some(small.length, 'small ore')}, spread through the ground`,
    ...small.map(
      (each) =>
        `${nameOf(data, each.ore)}: ${heightText(each.height)}, up to ${each.perChunk} a chunk`,
    ),
  )
  out.push(
    '',
    `## ${some(fluids.length, 'underground fluid')}`,
    ...fluids.map(
      (fluid) =>
        `${fluid.name}: ${percent(fluid.chance / 10000)} of the fields, ${amountText(fluid.amount)}`,
    ),
  )
  if (fluids.length) out.push(FLUID_NOTE)
  return [...out, '', TIERS].join('\n')
}

/** Every planet, for when nothing was asked for. */
export function planetsText(data: WorldgenData): string {
  const count = (planet: string) =>
    [
      some(shares(data, planet).size, 'kind of vein', 'kinds of veins'),
      some(data.small.filter((each) => each.planets.includes(planet)).length, 'small ore'),
      some(Object.values(data.fluids).filter((fluid) => fluid.planets[planet]).length, 'fluid'),
    ].join(', ')
  return [
    ...Object.keys(data.planets)
      .sort(byTier(data))
      .map(
        (planet) =>
          `${data.planets[planet]!.name} (${tierText(data.planets[planet]!)}${data.planets[planet]!.ids.length ? `, dimension ${data.planets[planet]!.ids.join(', ')}` : ''}): ${count(planet)}`,
      ),
    '',
    TIERS,
  ].join('\n')
}
