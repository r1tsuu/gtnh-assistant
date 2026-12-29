// How the player sorts, and what storage they could use more of.
import { join } from 'node:path'
import { Offline, Refused, type Store } from './api.js'

type Rule = { name: string; inverted: boolean }
/** A color's hue and a name for each item, as only the client knows them. */
export type Looks = Record<string, { color: number; name: string }>
export type SortRules = { items: Rule[]; nbt: Rule[]; looks?: Looks }

const BY_LOOKS = new Set(['color', 'display_name'])

/**
 * The rules for a middle click, from InventoryBogoSorter's settings in the client. Undefined means its defaults, which
 * the server knows. `looks` is only asked when a rule goes by color or name.
 */
export async function sortRules(
  client: string | undefined,
  looks: () => Promise<Looks>,
): Promise<{ rules?: SortRules; about: string }> {
  const file = client && Bun.file(join(client, 'config', 'bogosorter', 'sortRulesConfig.json'))
  const saved = file && (await file.json().catch(() => undefined))
  if (!Array.isArray(saved?.ItemSortRules))
    return {
      about:
        "In the order a middle click gives by default. The player's own sorting settings weren't found.",
    }
  const read = (list: unknown): Rule[] =>
    (Array.isArray(list) ? list : []).map((rule) =>
      typeof rule === 'string'
        ? { name: rule, inverted: false }
        : { name: String(rule.name ?? rule.key), inverted: rule.inverted === true },
    )
  const rules: SortRules = { items: read(saved.ItemSortRules), nbt: read(saved.NbtSortRules) }
  const about = "In the order of the player's own middle click, so that one changes nothing now."
  if (!rules.items.some((rule) => BY_LOOKS.has(rule.name))) return { rules, about }
  try {
    return { rules: { ...rules, looks: await looks() }, about }
  } catch (error) {
    if (!(error instanceof Offline || error instanceof Refused)) throw error
    return {
      rules: { ...rules, items: rules.items.filter((rule) => !BY_LOOKS.has(rule.name)) },
      about: `The player sorts by color or name, and only their client knows those (${error.message}). So this used their other rules, and a middle click may still change something.`,
    }
  }
}

/** How many chest slots one item has to fill before it's worth a barrel. */
const MANY = 8

/** What the player could build or use, for the assistant to propose. */
export function ideas(stores: Store[]): string[] {
  const chests = stores.filter((store) => !store.bulk)
  const bulk = stores.filter((store) => store.bulk && !store.endless)
  const piles = new Map<string, { name: string; item: string; count: number; slots: number }>()
  for (const store of chests) {
    for (const { item, name, count, slots = 0 } of store.items) {
      const pile = piles.get(`${item} ${name}`) ?? { item, name, count: 0, slots: 0 }
      piles.set(`${item} ${name}`, {
        ...pile,
        count: pile.count + count,
        slots: pile.slots + slots,
      })
    }
  }
  const out = [...piles.values()]
    // Tools and other things that don't stack are no better off in a barrel.
    .filter(({ count, slots }) => slots >= MANY && count > slots)
    .sort((a, b) => b.slots - a.slots)
    .slice(0, 5)
    .map(({ item, name, count, slots }) => {
      const pile = `${count} ${name} (${item}) take up ${slots} chest slots`
      const own = bulk.find((store) =>
        store.items.some(
          (held) => held.item === item && held.name === name && (held.room ?? 0) > 0,
        ),
      )
      if (own)
        return `${pile}. The ${own.name} at ${own.positions[0]!.join(', ')} has it already, with room for ${own.items.find((held) => held.item === item && held.name === name)!.room} more. Offer to move them there.`
      const empty = bulk.find((store) => store.free > 0 && (store.room ?? 0) > 0)
      if (empty)
        return `${pile}. The ${empty.name} at ${empty.positions[0]!.join(', ')} has space. Offer to move them there.`
      return `${pile}. A barrel or drawers for it would free them.`
    })
  const slots = chests.reduce((sum, store) => sum + store.slots, 0)
  const free = chests.reduce((sum, store) => sum + store.free, 0)
  if (slots && free < slots / 10)
    out.push(`Only ${free} of ${slots} chest slots are free, so another chest would help.`)
  return out.length
    ? [
        'Ideas to propose. The player places the block, and then you can fill it:',
        ...out.map((idea) => `- ${idea}`),
      ]
    : []
}
