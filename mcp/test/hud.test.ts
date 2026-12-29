import { expect, test } from 'bun:test'
import { type Hud, hudText, uncolored } from '../src/hud.js'

const hud: Hud = {
  file: 'InGameInfo.xml',
  shown: true,
  scale: 5,
  inWorld: true,
  positions: [
    {
      at: 'topleft',
      offset: '2 50',
      lines: [
        { text: 'Steve FPS: 71', tags: ['username', 'fps'] },
        { text: '', tags: ['nextrain'] },
      ],
    },
    { at: 'topright', offset: '-2 2', lines: [] },
  ],
  tags: [
    { name: 'fps', kind: 'Misc' },
    { name: 'ping', kind: 'Misc' },
    { name: 'tcwarptotal', kind: 'Thaumcraft' },
  ],
}

test('numbers the lines, and has the tags by kind', () => {
  expect(hudText(hud)).toBe(
    `The HUD is on, at scale 5, where 10 is as large as the chat's text. It's in config/InGameInfoXML/InGameInfo.xml

topleft, offset 2 50:
1. Steve FPS: 71 | tags: username, fps
2. (empty right now) | tags: nextrain

Nothing at: topright

Tags, by kind. find says what they mean. name[0..3] stands for name0 to name3:
Misc: fps, ping
Thaumcraft: tcwarptotal`,
  )
})

test('has what tags mean and the XML of a line when asked', () => {
  const text = hudText(
    {
      ...hud,
      xml: { 'topleft 1': '<line><var>fps</var></line>' },
      tags: [{ name: 'tcwarptotal', kind: 'Thaumcraft', about: 'Total warp.', value: '12' }],
    },
    'warp',
  )
  expect(text).toContain('XML of topleft 1:\n<line><var>fps</var></line>')
  expect(text).toContain('Tags with "warp":\ntcwarptotal | Total warp. | now: 12')
})

test("says when there's no such tag, and when nobody is in a world", () => {
  expect(hudText({ ...hud, tags: [] }, 'tps')).toContain('No tag has "tps" in it')
  expect(hudText({ ...hud, inWorld: false })).toContain("aren't in a world")
})

test('takes the colors out', () => {
  expect(uncolored('+ §dWarp: §f12')).toBe('+ Warp: 12')
})
