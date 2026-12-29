import { expect, test } from 'bun:test'
import { type Graphics, graphicsText } from '../src/graphics.js'

const computer = { cpu: 'Ryzen 7', threads: 16, memory: 32 * 2 ** 30 }
const graphics: Graphics = {
  machine: {
    gpu: 'Radeon RX 7800',
    driver: '4.6 Mesa',
    heap: 6144,
    screen: [2560, 1440],
    hertz: 144,
  },
  fps: 71,
  limit: 120,
  tried: [],
  settings: [
    {
      id: 'General/Render Distance',
      value: '12 Chunks',
      allowed: '2 to 32',
      about: 'How far you see.',
      impact: 'high',
    },
    { id: 'Quality/Clouds', value: 'On', allowed: 'On, Off', about: 'The sky.', off: true },
  ],
  shaders: {
    on: true,
    picked: 'Complementary.zip',
    packs: ['Complementary.zip', 'BSL.zip'],
    pack: 'Complementary.zip',
    profile: 'High',
    profiles: ['Low', 'High'],
    options: [
      {
        id: 'Shaders/shadowDistance',
        name: 'Shadow Distance',
        value: '192',
        allowed: '64, 128, 192',
        about: '',
      },
    ],
    found: 1,
    total: 300,
  },
}

test('lists the computer, the shaders and every setting', () => {
  expect(graphicsText(graphics, undefined, computer)).toBe(
    `Graphics card: Radeon RX 7800, driver 4.6 Mesa
Processor: Ryzen 7, 16 threads. Memory: 32 GB, of which the game may use 6.0
Game window: 2560x1440, on a 144 Hz screen
FPS: 71 FPS, with the chat open, where they stand now

Shaders/On: On
Shaders/Pack: Complementary.zip | installed: Complementary.zip, BSL.zip
Shaders/Profile: High | presets: Low, High
The options its presets set, and the ones the player changed. It has 300, and find searches all of them
Shaders/shadowDistance: 192 | Shadow Distance | can be 64, 128, 192

Video settings, with how much each one costs:
General/Render Distance: 12 Chunks | can be 2 to 32 | high impact | How far you see.
Quality/Clouds: On | can be On, Off | can't be changed while the setting it goes with is off | The sky.`,
  )
})

test('only has the settings with the word in them', () => {
  const text = graphicsText(graphics, 'Distance', computer)
  expect(text).toContain('1 of 2 video settings have "Distance" in them')
  expect(text).toContain('1 of its 300 options have "distance" in them')
  expect(text).not.toContain('Quality/Clouds')
})

test("says when nobody knows the FPS, and when they're at the limit", () => {
  const { fps: _, ...unknown } = graphics
  expect(graphicsText(unknown, undefined, computer)).toContain('FPS: not known')
  expect(graphicsText({ ...graphics, fps: 119 }, undefined, computer)).toContain(
    'FPS: 119 FPS (the limit is 120, so it could be faster)',
  )
})

test('has what came of earlier cards', () => {
  const card = { title: 'More FPS', ago: 300, changes: 'Shaders On to Off', beforeLimit: 120 }
  const text = graphicsText(
    {
      ...graphics,
      tried: [
        { ...card, before: 40, after: 70, afterLimit: 120 },
        { ...card, ago: 10, before: 40, afterLimit: 0 },
        { ...card, ago: 3 * 3600, afterLimit: 0, problem: "The shaders didn't start" },
      ],
    },
    undefined,
    computer,
  )
  expect(text).toContain('"More FPS", applied 5 min ago: Shaders On to Off. 40 FPS, then 70 FPS')
  expect(text).toContain("applied just now: Shaders On to Off. 40 FPS before. They didn't measure")
  expect(text).toContain("They didn't measure it after. Went wrong: The shaders didn't start")
})

test("says when Angelica's shaders are turned off", () => {
  const { shaders: _, ...none } = graphics
  expect(graphicsText(none, undefined, computer)).toContain('takes a restart to change')
})
