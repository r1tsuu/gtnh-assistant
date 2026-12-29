// The lines InGame Info XML draws over the game. The client reads them, and only a click on a card in the chat changes them.

export const POSITIONS = [
  'topleft',
  'topcenter',
  'topright',
  'middleleft',
  'middlecenter',
  'middleright',
  'bottomleft',
  'bottomcenter',
  'bottomright',
] as const

type Line = { text: string; tags: string[] }
type Tag = { name: string; kind: string; about?: string; value?: string }
export type Hud = {
  file: string
  shown: boolean
  scale: number
  inWorld: boolean
  positions: { at: string; /** x and y */ offset: string; lines: Line[] }[]
  /** Of the lines that were asked for, such as `topleft 3`. */ xml?: Record<string, string>
  tags: Tag[]
}

const lineText = ({ text, tags }: Line, at: number) =>
  `${at + 1}. ${text || (tags.length ? '(empty right now)' : '(always empty)')}${tags.length ? ` | tags: ${tags.join(', ')}` : ''}`

function tagsText(tags: Tag[], find?: string): string[] {
  if (find)
    return tags.length
      ? [
          `Tags with "${find}":`,
          ...tags.map(
            ({ name, about, value }) =>
              `${name} | ${about}${value === undefined ? '' : ` | now: ${value || 'empty'}`}`,
          ),
        ]
      : [
          `No tag has "${find}" in it, so the HUD can't show that. Try another word before saying so`,
        ]
  return [
    'Tags, by kind. find says what they mean. name[0..3] stands for name0 to name3:',
    ...[...Map.groupBy(tags, ({ kind }) => kind)].map(
      ([kind, each]) => `${kind}: ${each.map(({ name }) => name).join(', ')}`,
    ),
  ]
}

export function hudText(
  { file, shown, scale, inWorld, positions, xml, tags }: Hud,
  find?: string,
): string {
  const used = positions.filter(({ lines }) => lines.length)
  const free = positions.filter(({ lines }) => !lines.length)
  return [
    `The HUD is ${shown ? 'on' : 'off'}, at scale ${scale}, where 10 is as large as the chat's text. It's in config/InGameInfoXML/${file}`,
    ...(inWorld ? [] : ["They aren't in a world, so the lines show the names of their tags"]),
    ...used.flatMap(({ at, offset, lines }) => [
      '',
      `${at}, offset ${offset}:`,
      ...lines.map(lineText),
    ]),
    ...(free.length ? ['', `Nothing at: ${free.map(({ at }) => at).join(', ')}`] : []),
    ...Object.entries(xml ?? {}).flatMap(([line, text]) => ['', `XML of ${line}:`, text]),
    '',
    ...tagsText(tags, find?.trim()),
  ].join('\n')
}

/** Without the codes that color it in the game. */
export const uncolored = (text: string) => text.replaceAll(/§./g, '')
