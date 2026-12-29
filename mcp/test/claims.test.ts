import { expect, test } from 'bun:test'
import {
  changedText,
  chunksBetween,
  type Claims,
  claimsText,
  homesText,
  keeps,
  loadedText,
  nearSpawn,
  patches,
} from '../src/claims.js'

const square = (x: number, z: number, size: number, loaded = true, dimension = 0) =>
  Array.from({ length: size * size }, (_, i) => ({
    x: x + (i % size),
    z: z + Math.floor(i / size),
    dimension,
    loaded,
    running: loaded,
  }))
const claims: Claims = {
  player: 'Someone',
  homes: [
    { name: 'copper', position: [500, 40, -900], dimension: 0 },
    { name: 'home', position: [10, 64, 20], dimension: 0 },
    { name: 'moon', position: [0, 70, 0], dimension: 28 },
  ],
  mostHomes: 100,
  acrossDimensions: true,
  loading: true,
  chunks: square(29, -67, 4),
  mostClaimed: 1000,
  mostLoaded: 64,
  offline: true,
}

test('chunks that touch become one place, in blocks', () => {
  expect(patches(claims.chunks!)).toEqual([
    { dimension: 0, from: [464, -1072], to: [527, -1009], count: 16, whole: true },
  ])
  // A corner doesn't count as touching, and neither does the same place in another dimension.
  expect(
    patches([...square(0, 0, 1), ...square(1, 1, 1), ...square(0, 1, 1, true, 28)]).length,
  ).toBe(3)
  expect(patches([...square(0, 0, 2), ...square(2, 0, 1)])[0]).toMatchObject({
    count: 5,
    whole: false,
    to: [47, 31],
  })
})

test('two corners take every chunk they touch, in any order and below zero', () => {
  expect(chunksBetween([15, -1], [16, 0])).toEqual([
    [0, -1],
    [0, 0],
    [1, -1],
    [1, 0],
  ])
  expect(chunksBetween([16, 0], [15, -1])).toEqual(chunksBetween([15, -1], [16, 0]))
  expect(chunksBetween([5, 5], [5, 5])).toEqual([[0, 0]])
})

test('a machine is only kept running in a loaded chunk', () => {
  const kept = keeps({ ...claims, chunks: [...claims.chunks!, ...square(-1, -1, 1, false)] })
  expect([kept(0, 464, -1072), kept(0, 463, -1072), kept(28, 464, -1072), kept(0, -1, -1)]).toEqual(
    [true, false, false, false],
  )
})

test('the chat gets homes and loaded chunks in a few lines', () => {
  expect(claimsText(claims)).toBe(
    'Homes, 3 of 100, as name x,y,z and /dimension outside the overworld: copper 500,40,-900; home 10,64,20; moon 0,70,0/28. Kept loaded: 16 of 64 chunks, x 464 to 527, z -1072 to -1009 (16 chunks). Claimed: 16 of 1000. They stay loaded with nobody online too.',
  )
  const lots = Array.from({ length: 60 }, (_, i) => ({
    name: `h${i}`,
    position: [i, 0, 0] as [number, number, number],
    dimension: 0,
  }))
  expect(claimsText({ ...claims, homes: lots })).toContain(
    'h39 39,0,0; and 20 more, which the homes tool lists.',
  )
})

test('homes come closest first, with other dimensions at the end', () => {
  expect(homesText(claims, { dimension: 0, at: [0, 0] }).split('\n')).toEqual([
    '3 of 100 homes, the closest to 0, 0 first',
    'home | 10, 64, 20 | 22 blocks away',
    'copper | 500, 40, -900 | 1030 blocks away',
    'moon | 0, 70, 0 in dimension 28',
  ])
})

test("what's turned off or missing is said", () => {
  const { chunks: _, loading: __, ...off } = claims
  expect(loadedText(off)).toStartWith('Claiming chunks and keeping them loaded is turned off')
  const { mostLoaded: ___, ...teamless } = claims
  expect(loadedText({ ...teamless, chunks: [] })).toStartWith('They have no team')
  expect(claimsText({ ...claims, homes: [], mostHomes: 0 })).toStartWith(
    "Homes are turned off on this server. That's home, under commands",
  )
  expect(
    loadedText({
      ...claims,
      offline: false,
      chunks: square(0, 0, 1).map((chunk) => ({ ...chunk, running: false })),
    }),
  ).toContain('not kept by the game right now: x 0 to 15, z 0 to 15 (1 chunk)')
})

test('loading chunks says what was claimed, what was left alone and how to undo it', () => {
  const text = changedText(
    {
      changed: [[33, -67]],
      claimed: [[33, -67]],
      already: [[32, -67]],
      refused: { "another team's": [[34, -67]] },
    },
    true,
    0,
    { ...claims, chunks: [...claims.chunks!, ...square(33, -67, 1)] },
  )
  expect(text.split('\n')).toEqual([
    'Now kept loaded: x 528 to 543, z -1072 to -1057 (1 chunk)',
    '1 of those had to be claimed for it',
    'Already kept loaded: x 512 to 527, z -1072 to -1057 (1 chunk)',
    "Left alone, because it's another team's: x 544 to 559, z -1072 to -1057 (1 chunk)",
    'Kept loaded: 17 of 64 chunks, x 464 to 543, z -1072 to -1009 (17 chunks, not all of that square). Claimed: 17 of 1000. They stay loaded with nobody online too.',
    "To undo it, call this again for the same place with load false. The chunks stay claimed then. They can unclaim them on ServerUtilities' own chunk map",
  ])
})

test('land around the spawn is told apart, by the middle of its chunk', () => {
  const near = nearSpawn({ ...claims, spawn: [0, 0] })
  expect([
    near(0, 0, 0),
    near(0, 127, -128),
    near(0, 128, 0),
    near(0, 0, -129),
    near(-1, 0, 0),
  ]).toEqual([true, true, false, false, false])
  expect(nearSpawn(claims)(0, 0, 0)).toBe(false)
})
