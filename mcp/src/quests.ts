// The quest book, as Better Questing on the running server has it.
import type { Half } from './api.js'
import type { Items } from './items.js'

type Part = { id: number; type: string; data: Record<string, unknown> }
export type Quest = {
  id: string
  name: string
  text: string
  chapters: string[]
  main: boolean
  needs: string[]
  needsLogic: string
  taskLogic: string
  tasks: Part[]
  rewards: Part[]
}
export type State = 'done' | 'locked' | 'open' | 'unclaimed'
export type Progress = Record<string, { state: Exclude<State, 'locked'>; tasksDone: number[] }>

export class Quests {
  private readonly byId = new Map<string, Quest>()
  constructor(
    readonly all: Quest[],
    private readonly progress: Progress | undefined,
  ) {
    for (const quest of all) this.byId.set(quest.id, quest)
  }

  static async load(server: Half, uuid: string | undefined): Promise<Quests> {
    const [{ quests }, progress] = await Promise.all([
      server.call<{ quests: Quest[] }>('quests'),
      uuid
        ? server
            .call<{ quests: Progress }>('quests/progress', { uuid })
            .then((answer) => answer.quests)
        : undefined,
    ])
    return new Quests(quests, progress)
  }

  get hasProgress(): boolean {
    return this.progress !== undefined
  }

  state = (quest: Quest): State | undefined =>
    this.progress && (this.progress[quest.id]?.state ?? 'locked')
  isDone = (quest: Quest, task: Part): boolean =>
    this.progress?.[quest.id]?.tasksDone.includes(task.id) ?? false

  /** By ID, or by a name only one quest has. */
  find(text: string): Quest {
    const quest = this.byId.get(text.replace(/^.*\(?quest:|\)$/g, ''))
    if (quest) return quest
    const named = this.all.filter((each) => each.name.toLowerCase() === text.trim().toLowerCase())
    if (named.length === 1) return named[0]!
    const close = named.length ? named : this.search(text, 8)
    const list = close
      .map((each) => `${each.id} (${each.name}, ${each.chapters[0] ?? 'no chapter'})`)
      .join('; ')
    throw new Error(
      `${named.length || 'No'} quests are called "${text}". ${list ? `Use an ID: ${list}` : ''}`,
    )
  }

  search(text: string, limit: number): Quest[] {
    const words = text.toLowerCase().split(/\s+/).filter(Boolean)
    const score = (quest: Quest) => {
      const name = quest.name.toLowerCase()
      if (words.every((word) => name.includes(word))) return 0
      if (words.every((word) => name.includes(word) || quest.text.toLowerCase().includes(word)))
        return 1
      return words.every((word) =>
        JSON.stringify([quest.name, quest.text, quest.tasks]).toLowerCase().includes(word),
      )
        ? 2
        : 3
    }
    return this.all
      .map((quest) => ({ quest, at: score(quest) }))
      .filter(({ at }) => at < 3)
      .sort((a, b) => a.at - b.at)
      .slice(0, limit)
      .map(({ quest }) => quest)
  }

  byState = (state: State): Quest[] => this.all.filter((quest) => this.state(quest) === state)

  /** What's left to do before a quest, in an order that works. */
  pathTo(target: Quest): Quest[] {
    const out: Quest[] = []
    const seen = new Set<string>()
    const visit = (quest: Quest) => {
      if (seen.has(quest.id)) return
      seen.add(quest.id)
      const state = this.state(quest)
      if (state === 'done' || state === 'unclaimed') return
      const needs = quest.needs.flatMap((id) => this.byId.get(id) ?? [])
      // Any one will do, so take one that's done, or else the first.
      if (quest.needsLogic === 'OR') {
        const met = needs.some((each) => ['done', 'unclaimed'].includes(this.state(each) ?? ''))
        if (!met && needs[0]) visit(needs[0])
      } else for (const each of needs) visit(each)
      out.push(quest)
    }
    visit(target)
    return out
  }
}

type NbtStack = { id?: number | string; Count?: number; Damage?: number; OreDict?: string }

/** A task or reward in a line. */
export function describePart(part: Part, items: Items): string {
  const stacks = (list: unknown) =>
    (Array.isArray(list) ? list : []).map((stack: NbtStack) => {
      const key = `${stack.id}@${stack.Damage ?? 0}`
      return `${stack.Count ?? 1} ${items.name(key.replace(/@32767$/, '@*'))}${stack.OreDict ? ` (any ${stack.OreDict})` : ''}`
    })
  const kind = part.type.replace(/^.*:/, '').replaceAll('_', ' ')
  const { data } = part
  const listed = [data.requiredItems, data.rewards, data.choices].flatMap(stacks)
  const fluids = (Array.isArray(data.requiredFluids) ? data.requiredFluids : []).map(
    (fluid) => `${fluid.Amount} L ${items.name(`fluid:${fluid.FluidName}`)}`,
  )
  const all = [...listed, ...fluids]
  if (all.length) return `${kind}: ${all.join(', ')}`
  // The others are few and small: a place to visit, a mob to kill, a research to know.
  const rest = Object.entries(data).filter(
    ([, value]) => typeof value !== 'object' && value !== '' && value !== 0 && value !== -1,
  )
  return rest.length
    ? `${kind}: ${rest
        .map(([key, value]) => `${key} ${value as boolean | number | string}`)
        .join(', ')
        .slice(0, 200)}`
    : kind
}
