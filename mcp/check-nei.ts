// Compares the server's recipes with what NEI shows, for random items. Both halves must be running:
//   bun mcp/check-nei.ts [items]
import { Half, type Recipe } from './src/api.js'
import { readConfig } from './src/config.js'
import { Items, ServerBook } from './src/items.js'

type Shown = {
  tab: string
  inputs: { item: string; count: number }[]
  outputs: { item: string; count: number }[]
}
const config = await readConfig()
const server = new Half('server', config.server.dir, config.server.port)
const client = new Half('client', config.client!.dir, config.client!.port)
const items = await Items.load(server)
const book = new ServerBook(server, items)

const matches = (recipe: Recipe, item: string, shown: Shown) => {
  const total = (keys: string[]) =>
    shown.inputs
      .filter((part) => keys.includes(part.item))
      .reduce((sum, part) => sum + part.count, 0)
  // Two inputs can share an option, so NEI may show at least as much, not always exactly.
  if (
    !recipe.inputs.every((input) =>
      input.kept
        ? shown.inputs.some((part) => input.options.includes(part.item))
        : total(input.options) >= input.count,
    )
  )
    return false
  return shown.outputs.some(
    (part) =>
      part.item === item &&
      part.count === recipe.outputs.find((output) => output.item === item)!.count,
  )
}

const wanted = Number(process.argv[2] ?? 60)
let [checked, recipes, matched] = [0, 0, 0]
const missing = new Map<string, string[]>()
const all = items.search('', 1e6).sort(() => Math.random() - 0.5)
for (const { key, name } of all) {
  if (checked >= wanted) break
  const made = (await book.make(key)).filter((recipe) => !recipe.flags?.length)
  if (!made.length || made.length > 40) continue
  checked++
  const tabs = (
    await client.call<{ tabs: Record<string, number> }>('nei/query', { item: key, limit: 1 })
  ).tabs
  const shown: Shown[] = []
  for (const tab of Object.keys(tabs))
    shown.push(
      ...(await client.call<{ recipes: Shown[] }>('nei/query', { item: key, tab, limit: 500 }))
        .recipes,
    )
  for (const recipe of made) {
    recipes++
    if (shown.some((each) => matches(recipe, key, each))) matched++
    else
      missing.set(recipe.map, [...(missing.get(recipe.map) ?? []), `${name} (${key}) ${recipe.id}`])
  }
}
console.log(`${matched} of ${recipes} recipes for ${checked} random items are in NEI too`)
for (const [map, list] of missing)
  console.log(`${map}: ${list.length} not found, such as ${list.slice(0, 3).join('; ')}`)
