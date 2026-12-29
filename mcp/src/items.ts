// Every item the server knows, for turning words into item keys and back.
import type { Found, Half, Recipe } from './api.js'
import type { Book } from './planner.js'
import { POWER } from './machines.js'

export type Item = { key: string; name: string; ores: string[] }

export class Items {
  private readonly byKey = new Map<string, Item>()
  private readonly kinds = new Map<string, string[]>()
  private readonly all: Item[]
  /** `old` has the machines that a newer one of the same name took over from. */
  constructor(
    items: Item[],
    private readonly old: ReadonlySet<string> = new Set(),
  ) {
    for (const item of items) this.byKey.set(item.key, item)
    // `@*` stands for any damage. It's how a recipe asks, not an item to find.
    this.all = items.filter((item) => !item.key.endsWith('@*'))
    for (const { key } of this.all) {
      const base = key.replace(/@\d+$/, '')
      this.kinds.set(base, [...(this.kinds.get(base) ?? []), key])
    }
  }

  get size(): number {
    return this.all.length
  }

  /** The items a recipe's option stands for. */
  variants = (option: string): string[] =>
    option.endsWith('@*') ? (this.kinds.get(option.slice(0, -2)) ?? [option]) : [option]

  static async load(server: Half): Promise<Items> {
    const { items, old } = await server.call<{ items: string[][]; old?: string[] }>('items')
    return new Items(
      items.map(([key, name, ...ores]) => ({ key: key!, name: name!, ores })),
      new Set(old),
    )
  }

  /** A tool's damage is its wear, so a damage nobody listed goes by the new one's name. */
  name = (key: string): string =>
    this.byKey.get(key)?.name ??
    this.byKey.get(key.replace(/@\d+$/, '@0'))?.name ??
    (key === POWER ? 'Power' : key)
  ores = (key: string): readonly string[] => this.byKey.get(key)?.ores ?? []

  /** The best matches first. All the words must be in the name, the key or an ore name. */
  search(text: string, limit = 20): Item[] {
    const wanted = text.trim().toLowerCase()
    const words = wanted.split(/\s+/)
    const scored: { item: Item; score: number }[] = []
    for (const item of this.all) {
      const name = item.name.toLowerCase()
      const key = item.key.toLowerCase()
      let score: number
      if (
        name === wanted ||
        key === wanted ||
        item.ores.some((ore) => ore.toLowerCase() === wanted)
      )
        score = 0
      else if (name.replace(/s$/, '') === wanted.replace(/s$/, '')) score = 1
      else if (name.startsWith(wanted)) score = 2
      else if (words.every((word) => name.includes(word))) score = 3
      else if (
        words.every(
          (word) =>
            name.includes(word) ||
            key.includes(word) ||
            item.ores.some((ore) => ore.toLowerCase().includes(word)),
        )
      )
        score = 4
      else continue
      scored.push({ item, score: score + name.length / 1000 })
    }
    return scored
      .sort((a, b) => a.score - b.score)
      .slice(0, limit)
      .map(({ item }) => item)
  }

  /** The key for what the assistant wrote: a key, or a name only one item has. */
  resolve(text: string): string {
    const given = text.trim()
    if (this.byKey.has(given)) return given
    if (this.byKey.has(`${given}@0`)) return `${given}@0`
    const named = this.all.filter((item) => item.name.toLowerCase() === given.toLowerCase())
    if (named.length === 1) return named[0]!.key
    const current = named.filter((item) => !this.old.has(item.key))
    if (current.length === 1) return current[0]!.key
    // Many mods bring their own Steel Ingot. GregTech's, or else the game's own, is the one recipes use.
    for (const mod of ['gregtech:', 'minecraft:']) {
      const main = named.filter((item) => item.key.startsWith(mod))
      if (main.length === 1) return main[0]!.key
    }
    const close = named.length ? named : this.search(given, 8)
    const list = close
      .slice(0, 12)
      .map((item) => `${item.key} (${item.name})`)
      .join(', ')
    if (named.length)
      throw new Error(`${named.length} items are called "${given}". Use one of these keys: ${list}`)
    throw new Error(
      `No item is called "${given}". ${list ? `Closest: ${list}` : 'Try find_items with other words'}`,
    )
  }
}

/** The planner's view of the server's recipes, each item asked for once. */
export class ServerBook implements Book {
  private readonly made = new Map<string, Promise<Recipe[]>>()
  private readonly used = new Map<string, Promise<Recipe[]>>()
  /** `owned` adds the item keys nobody lists: a worn tool's damage fits a recipe that takes any. */
  constructor(
    private readonly server: Half,
    private readonly items: Items,
    private readonly owned: Iterable<string> = [],
  ) {}

  private variants(option: string): string[] {
    const listed = this.items.variants(option)
    return option.endsWith('@*')
      ? [...listed, ...[...this.owned].filter((key) => key.startsWith(option.slice(0, -1)))]
      : listed
  }
  name = (item: string) => this.items.name(item)
  ores = (item: string) => this.items.ores(item)
  make = (item: string) => this.ask(item, 'make', this.made)
  use = (item: string) => this.ask(item, 'use', this.used)
  private ask(
    item: string,
    direction: 'make' | 'use',
    known: Map<string, Promise<Recipe[]>>,
  ): Promise<Recipe[]> {
    let recipes = known.get(item)
    if (!recipes) {
      recipes = this.server
        .call<Found>('recipes/query', { items: [item], direction, limit: 5000 })
        .then(({ found }) => (found[item]?.recipes ?? []).map((recipe) => this.spelledOut(recipe)))
      known.set(item, recipes)
    }
    return recipes
  }

  private spelledOut(recipe: Recipe): Recipe {
    const wild = (options: string[]) => options.some((option) => option.endsWith('@*'))
    if (!recipe.inputs.some((input) => wild(input.options))) return recipe
    return {
      ...recipe,
      inputs: recipe.inputs.map((input) =>
        wild(input.options)
          ? {
              ...input,
              options: [...new Set(input.options.flatMap((option) => this.variants(option)))],
            }
          : input,
      ),
    }
  }
}
