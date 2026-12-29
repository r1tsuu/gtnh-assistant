// Turns Claude's text into the parts the game's chat shows. The game compiles each part as GuideNH markdown, which reads
// < and { as code, so a stray one is escaped. A part never changes once the next one has started.

import { wikiLink } from './wiki.js'

/** One tool call. `since` is when it started, and `took` is there once it's done. Both in milliseconds. */
export type Doing = { text: string; since: number; took?: number }
export type Part =
  | { kind: 'text'; text: string }
  | { kind: 'tool'; text: string; steps: Doing[] }
  | { kind: 'view'; text: string; view: object }

/** The only tags that go through. Any other < is a plain character. */
const TAGS = /^<(\/?)(ItemLink|ItemImage|RecipesFor|details|summary|br)\b[^<>]*?(\/?)>/
const CODE = /(`+)(?:(?!\1)[\s\S])*?\1(?!`)/y
const ITEM = /^\[\[([^\s\][@"]+:[^\][@"]+)@(\d+)\]\]/
const LINK = /^\[([^[\]\n]+)\]\(([^()\n]+)\)/
/** A block, or a box between two corners. */
const SPOT = String.raw`-?\d+,-?\d+,-?\d+(?:\.\.-?\d+,-?\d+,-?\d+)?`
/** A place in the world: blocks to use, or somewhere to go, and a dimension when it isn't the overworld. */
const PLACE = new RegExp(String.raw`^(at|near):(${SPOT}(?:;${SPOT})*)(?:/(-?\d+))?$`)
/** An item's key. The tags have a colon before the damage, so that's fine here too. */
const ICON = /^icon=([^:]+:.+)[@:](\d{1,5})$/
/** A quest, by the ID the quests tool gives. */
const QUEST = /^quest:([\w-]{20,24}={0,2})$/
/** A formula, however it's written. */
const FORMULA = /^(?:\$\$([^$]+)\$\$|<Latex\s+formula="([^"]*)"[^<>]*>)/
/** About how many letters of a formula fit in the chat's narrowest usual width. */
const FORMULA_WIDTH = 64
const LIST = /^\s*(?:[-*+]|\d+[.)])\s/

/** Where a link goes in the game, or undefined when it goes nowhere. */
function target(text: string, to: string, pages: ReadonlySet<string>): string | undefined {
  if (pages.has(to.replace(/#.*$/, ''))) return to
  const quest = QUEST.exec(to.trim())?.[1]
  if (quest) return `https://at.invalid/quest/${quest}`
  const [place = '', more = ''] = to.split('?')
  const [, kind, blocks, dimension = '0'] = PLACE.exec(place.replace(/\s/g, '')) ?? []
  // The client asks before it opens one in the browser.
  if (!blocks) return wikiLink(to)
  // The mod's Pins reads this, and shows the text over the place. GuideNH only takes real URLs.
  const name = encodeURIComponent(text.replace(/[*_`\\]/g, '')).replace(
    /[()']/g,
    (char) => `%${char.charCodeAt(0).toString(16)}`,
  )
  const [, item, damage] = ICON.exec(more.trim()) ?? []
  const extra = [
    ...(kind === 'near' ? ['near'] : []),
    ...(item ? [`icon=${encodeURIComponent(`${item}@${damage}`)}`] : []),
  ].join('&')
  return `https://at.invalid/${dimension}/${blocks}${extra && `?${extra}`}#${name}`
}

/** GuideNH draws nothing at all when it can't read a formula, and lets a long one run out of the chat. */
function formula(source: string): string {
  const tex = source
    .replace(/(?<!\\)%/g, '\\%')
    .replace(/</g, '\\lt ')
    .replace(/>/g, '\\gt ')
    .replace(/"/g, "''")
    .replace(/\s+/g, ' ')
    .trim()
  let depth = 0
  for (const brace of tex.replace(/\\[{}]/g, '').match(/[{}]/g) ?? [])
    if ((depth += brace === '{' ? 1 : -1) < 0) break
  if (!tex || depth) return `\`${source.replace(/\s+/g, ' ').replaceAll('`', "'").trim()}\``
  // A fraction is as wide as its longer half.
  const drawn = tex
    .replace(/\\d?frac\s*\{([^{}]*)\}\s*\{([^{}]*)\}/g, (_, over: string, under: string) =>
      over.length > under.length ? over : under,
    )
    .replace(/\\(?:text|mathrm|mathbf|operatorname|left|right)\b/g, '')
    .replace(/\\[a-z]+/gi, 'x')
    .replace(/[{}^_\\]/g, '')
  const scale = Math.max(0.5, Math.min(1, FORMULA_WIDTH / drawn.length))
  return `<Latex formula="${tex}"${scale < 1 ? ` scale="${scale.toFixed(2)}"` : ''} />`
}

/**
 * Escapes what isn't meant as markup, and turns [[modid:name@damage]] into an item with its icon. A link that's
 * not to a guide page, a place, a quest or the wiki becomes its text: GuideNH would refuse the whole block for it.
 */
function clean(block: string, pages: ReadonlySet<string>): string {
  if (/^\s*(```|~~~)/.test(block)) return block
  let out = ''
  for (let at = 0; at < block.length;) {
    CODE.lastIndex = at
    const rest = block.slice(at)
    const kept =
      (block[at] === '`' && CODE.exec(block)?.[0]) ||
      (block[at] === '\\' && rest.slice(0, 2)) ||
      TAGS.exec(rest)?.[0]
    const math = kept ? null : FORMULA.exec(rest)
    const item = ITEM.exec(rest)
    const link = item ? null : LINK.exec(rest)
    if (kept) out += kept
    else if (math) out += formula(math[1] ?? math[2]!)
    else if (item) out += `<ItemLink id="${item[1]}:${item[2]}" showIcon="left" />`
    else if (link) {
      const to = target(link[1]!, link[2]!, pages)
      out += to ? `[${clean(link[1]!, pages)}](${to})` : clean(link[1]!, pages)
    } else out += '<{}'.includes(block[at]!) ? `\\${block[at]}` : block[at]
    at += kept ? kept.length : ((math ?? item ?? link)?.[0].length ?? 1)
  }
  return out
}

/** How many <details> are still open. */
const open = (text: string) =>
  (text.match(/<details\b/g)?.length ?? 0) - (text.match(/<\/details>/g)?.length ?? 0)

/** Cuts text at blank lines, but not inside code, a list or <details>. */
function blocks(text: string): string[] {
  const out: string[] = []
  let lines: string[] = []
  let fence = ''
  let gap = false
  for (const line of text.split('\n')) {
    const mark = /^\s*(```|~~~)/.exec(line)?.[1] ?? ''
    if (!fence && !line.trim()) {
      gap = true
      lines.push(line)
      continue
    }
    const inside =
      fence ||
      open(lines.join('\n')) > 0 ||
      (LIST.test(lines[0] ?? '') && (LIST.test(line) || /^\s{2,}/.test(line)))
    if (gap && !inside) {
      out.push(lines.join('\n'))
      lines = []
    }
    gap = false
    lines.push(line)
    if (mark && (!fence || fence === mark)) fence = fence ? '' : mark
  }
  out.push(lines.join('\n'))
  return out.map((block) => block.replace(/^\n+|\s+$/g, '')).filter(Boolean)
}

/** GuideNH guesses the language of code that doesn't name one, and then colors a sentence as YAML. */
function named(text: string): string {
  let fence = ''
  return text
    .split('\n')
    .map((line, i, lines) => {
      const [, start = '', mark = '', language] = /^(\s*)(`{3,}|~{3,})\s*(\S*)/.exec(line) ?? []
      if (!mark) return line
      if (fence) {
        if (!language && mark.startsWith(fence)) fence = ''
        return line
      }
      fence = mark
      // On the last line, the language may still be on its way.
      return language || i === lines.length - 1 ? line : `${start}${mark}text`
    })
    .join('\n')
}

/** What can be shown of a block that's still being written. */
function unfinished(block: string): string {
  if (/^\s*(```|~~~)/.test(block)) return block
  // Half a tag, half an item or link, or a <details> that isn't closed yet.
  let shown = block
    .replace(/<\/?[A-Za-z]?[^<>]*$/, '')
    .replace(/\[\[?[^\]]*\]?$/, '')
    .replace(/\[[^[\]]*\]\([^()]*$/, '')
  if (open(shown) > 0) shown = shown.slice(0, shown.indexOf('<details'))
  if (/^\s*\|/.test(shown)) {
    // A table counts as one from its second line on, and a row once it's whole.
    const rows = shown.split('\n').slice(0, -1)
    return rows.length < 2 ? '' : rows.join('\n')
  }
  if ((shown.match(/\$\$/g)?.length ?? 0) % 2) shown = shown.slice(0, shown.lastIndexOf('$$'))
  shown = shown.replace(/[*_`]+$/, '').trimEnd()
  if ((shown.match(/`/g)?.length ?? 0) % 2) shown += '`'
  else if ((shown.match(/\*\*/g)?.length ?? 0) % 2) shown += '**'
  return shown
}

export function textParts(
  text: string,
  finished: boolean,
  pages: ReadonlySet<string> = new Set(),
): Part[] {
  const all = blocks(named(text))
  if (!finished && all.length) all.push(unfinished(all.pop()!))
  return all
    .filter((block) => block.trim())
    .map((block) => ({ kind: 'text', text: clean(block, pages) }))
}

type Call = { name: string; input: Record<string, unknown> }

const said = (value: unknown) =>
  typeof value === 'string' && value.trim() ? value.trim().slice(0, 40) : ''

/** What a tool call looks at or does, in Claude's own words when it gave them. */
export function describe({ name, input }: Call): string {
  const own =
    typeof input.doing === 'string'
      ? input.doing.replace(/\s+/g, ' ').trim().replace(/\.+$/, '')
      : ''
  if (own) return own.length > 80 ? `${own.slice(0, 77).trimEnd()}...` : own
  const item = said(input.item) || said(input.machine) || said(input.text)
  // A key says less to a player than a plain word.
  const about = /\w/.test(item) && !/^[^\s:]+:.+/.test(item) ? item : ''
  switch (name.replace(/^mcp__gtnh__/, '')) {
    case 'list_containers':
      return about ? `Looked for ${about} in your chests` : 'Looked in your chests'
    case 'machines':
      return about ? `Followed the pipes of your ${about}` : 'Checked your machines'
    case 'list_owned':
      return about ? `Counted your ${about}` : 'Counted what you own'
    case 'move_items':
      return 'Moved items'
    case 'sort_containers':
      return 'Sorted chests'
    case 'veins':
      return said(input.ore)
        ? `Looked for ${said(input.ore)} in your ore veins`
        : 'Looked at your ore veins'
    case 'worldgen':
      return said(input.ore) || said(input.fluid) || !said(input.planet)
        ? `Looked up where ${(said(input.ore) || said(input.fluid)).replace(/^\S+:.*/, '') || 'things'} can be`
        : /^here$|^-?\d+$/.test(said(input.planet))
          ? 'Looked up what this place has'
          : `Looked up what ${said(input.planet)} has`
    case 'biomes':
      return said(input.name)
        ? `Looked for ${said(input.name)} on your map`
        : 'Looked at the biomes on your map'
    case 'biome_info':
      return said(input.search) ? `Read about ${said(input.search)}` : 'Looked up biomes'
    case 'mark_veins':
      return input.depleted === false ? 'Took a mark off your map' : 'Marked your map'
    case 'homes':
      return 'Looked at your homes'
    case 'set_home':
      return input.action === 'delete'
        ? `Deleted the home ${said(input.home)}`
        : input.action === 'restore'
          ? `Put the home ${said(input.home)} back`
          : `Set the home ${said(input.home)}`
    case 'loaded_chunks':
      return 'Looked at your loaded chunks'
    case 'load_chunks':
      return input.load === false ? 'Stopped loading chunks' : 'Set chunks to stay loaded'
    case 'waypoints':
      return 'Looked at your waypoints'
    case 'change_waypoints':
      return (
        {
          add: 'Added waypoints',
          change: 'Changed waypoints',
          delete: 'Deleted waypoints',
          undo: 'Took back a change to your waypoints',
        }[String(input.action)] ?? 'Changed waypoints'
      )
    case 'game_settings':
      return 'Looked at your settings and FPS'
    case 'propose_settings':
      return 'Put settings together'
    case 'hud':
      return 'Looked at your HUD'
    case 'propose_hud':
      return 'Put a HUD together'
    case 'explore_land':
      return 'Explored new land'
    case 'tinker_tools':
      return said(input.make)
        ? `Compared ways to make a ${said(input.make)}`
        : said(input.tool) && !said(input.tool).includes(':')
          ? `Looked at your ${said(input.tool)}`
          : "Looked at your Tinkers' tools"
    case 'get_player':
      return 'Checked where you are'
    case 'mobs':
      return said(input.type) ? `Looked for ${said(input.type)}` : 'Looked for mobs'
    case 'inspect':
      return (
        {
          world: 'Checked the world',
          player: 'Checked on you',
          block: 'Looked at a block',
          entities: 'Looked around',
          file: 'Read the save',
        }[String(input.of)] ?? 'Checked the game'
      )
    case 'watch':
      return input.of === 'player'
        ? 'Watched you for a while'
        : `Watched ${input.of === 'entity' ? 'a mob' : 'a block'} for a while`
    case 'live_values':
      return 'Looked inside a mod'
    case 'logs':
      return input.crash ? 'Read a crash report' : 'Read the logs'
    case 'find_items':
      return about ? `Looked up ${about}` : 'Looked up items'
    case 'get_recipes':
      return about ? `Read recipes for ${about}` : 'Read recipes'
    case 'plan_build':
      return 'Planned a build'
    case 'try_machine':
      return 'Tried out machines'
    case 'plan_rate':
      return 'Worked out machine counts'
    case 'find_in_world':
      return about ? `Searched the world for ${about}` : 'Searched the world'
    case 'quests':
      return 'Read the quest book'
    case 'machine_info':
      return about ? `Read about ${about}` : 'Read about a machine'
    case 'bookmark_recipes':
      return 'Added NEI bookmarks'
    case 'show_here':
      return 'Made a preview'
    case 'draw_map':
      return 'Drew a map'
    case 'draw_plan':
      return 'Drew a plan'
    case 'show_page':
      return 'Made a page'
    case 'guides':
      return said(input.search) ? `Searched the guides for ${said(input.search)}` : 'Read a guide'
    case 'wiki':
      return said(input.search)
        ? `Searched the wiki for ${said(input.search)}`
        : /^\w[^/:]*$/.test(said(input.page))
          ? `Read the wiki on ${said(input.page)}`
          : 'Read the wiki'
    case 'search_source':
    case 'read_source':
      return "Read the mods' code"
    case 'suggest_base':
      return 'Looked for your base'
    case 'set_base':
      return 'Remembered your base'
    case 'fetch_sources':
      return "Started getting the mods' code"
    default:
      return 'Checked the game'
  }
}

/** A reply as it comes in: stretches of text, with tool calls and what they show between them. */
export class Reply {
  private readonly stretches: (
    | { calls: Map<string, Doing> }
    | { text: string }
    | { title: string; view: object }
  )[] = []
  private finished = false

  /** @param pages the guide pages a link can go to */
  constructor(private readonly pages: ReadonlySet<string> = new Set()) {}

  /** A new content block, so text after it doesn't run on from the last one. */
  start() {
    const last = this.stretches.at(-1)
    if (last && 'text' in last && last.text) last.text += '\n\n'
  }

  write(text: string) {
    const last = this.stretches.at(-1)
    if (last && 'text' in last) last.text += text
    else this.stretches.push({ text })
  }

  call(id: string, call: Call) {
    // The question itself shows up.
    if (call.name === 'mcp__gtnh__ask_user') return
    const doing: Doing = { text: describe(call), since: Date.now() }
    let last = this.stretches.at(-1)
    if (last && 'text' in last && !last.text.trim()) {
      this.stretches.pop()
      last = this.stretches.at(-1)
    }
    if (last && 'calls' in last) last.calls.set(id, doing)
    else this.stretches.push({ calls: new Map([[id, doing]]) })
  }

  done(id: string) {
    for (const stretch of this.stretches) {
      const doing = 'calls' in stretch ? stretch.calls.get(id) : undefined
      if (doing) doing.took ??= Date.now() - doing.since
    }
  }

  /** The line would say it was done, so it goes. */
  failed(id: string) {
    for (const stretch of this.stretches) if ('calls' in stretch) stretch.calls.delete(id)
  }

  /** A model or picture for the chat, after what's there so far. */
  show({ title, ...view }: { title: string }) {
    this.stretches.push({ title, view })
  }

  finish() {
    this.finished = true
  }

  /** A question goes last, so the buttons are under everything there is to know. */
  parts(): Part[] {
    const asks = (stretch: object) => 'view' in stretch && 'ask' in (stretch.view as object)
    return [
      ...this.stretches.filter((stretch) => !asks(stretch)),
      ...this.stretches.filter(asks),
    ].flatMap((stretch): Part[] => {
      if ('text' in stretch)
        return textParts(
          stretch.text,
          this.finished || stretch !== this.stretches.at(-1),
          this.pages,
        )
      if ('view' in stretch) return [{ kind: 'view', text: stretch.title, view: stretch.view }]
      const steps = [...stretch.calls.values()]
      if (!steps.length) return []
      const kinds = [...new Set(steps.map(({ text }) => text))]
      return [
        {
          kind: 'tool',
          text: steps.length > 1 ? `${steps.length} steps: ${kinds.join(', ')}` : kinds[0]!,
          steps: steps.map((step) => ({ ...step })),
        },
      ]
    })
  }
}
