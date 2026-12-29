import { expect, test } from 'bun:test'
import { type Quest, Quests } from '../src/quests.js'

const quest = (id: string, name: string): Quest =>
  ({
    id,
    name,
    chapters: [],
    text: '',
    tasks: [],
    rewards: [],
    needs: [],
    needsLogic: 'AND',
    taskLogic: 'AND',
  }) as unknown as Quest

test('a quest is found by its ID, its name or the link the chat uses', () => {
  const quests = new Quests(
    [
      quest('AAAAAAAAAAAAAAAAAAAAKA==', 'You Shall Proceed'),
      quest('AAAAAAAAAAAAAAAAAAAAKQ==', 'Macerator (v1.0)'),
    ],
    undefined,
  )
  for (const text of [
    'AAAAAAAAAAAAAAAAAAAAKA==',
    'you shall proceed',
    'quest:AAAAAAAAAAAAAAAAAAAAKA==',
    '[You Shall Proceed](quest:AAAAAAAAAAAAAAAAAAAAKA==)',
  ])
    expect(quests.find(text).name).toBe('You Shall Proceed')
  expect(quests.find('Macerator (v1.0)').id).toBe('AAAAAAAAAAAAAAAAAAAAKQ==')
})
