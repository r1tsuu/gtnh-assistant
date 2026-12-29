import { expect, test } from 'bun:test'
import { type Rules, rulesText } from '../src/rules.js'

const usual: Rules = {
  pack: '2.9.3',
  difficulty: 'hard',
  hardcore: false,
  mode: 'survival',
  rules: { keepInventory: 'false', mobGriefing: 'true', commandBlockOutput: 'false' },
  settings: { pollution: true, maintenance: true, explosions: true, rain: true },
}

test('a world with everything as usual takes one short line', () => {
  expect(rulesText(usual)).toBe(
    "GTNH 2.9.3, hard difficulty, the player is in survival mode. Pollution is on. Game rules are as usual. GregTech's settings are as usual.",
  )
})

test("only what's different is listed", () => {
  const { mode: _, ...offline } = usual
  const text = rulesText({
    ...offline,
    hardcore: true,
    rules: { ...usual.rules, keepInventory: 'true', someMod: '5' },
    settings: { ...usual.settings, pollution: false, rain: false },
  })
  expect(text).toBe(
    "GTNH 2.9.3, hard difficulty, HARDCORE: dying ends this world. Pollution is OFF: machines make none, so leave it out of any advice. Game rules that aren't as usual: keepInventory is true. GregTech settings that aren't as usual: rain doesn't make machines explode.",
  )
  expect(rulesText({ ...usual, settings: { explosions: false, rain: false } })).toEndWith(
    "aren't as usual: machines don't explode.",
  )
})
