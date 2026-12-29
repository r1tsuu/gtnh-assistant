import { expect, test } from 'bun:test'
import { changesIn, notes, VERSION } from './release.js'

const changelog = `# Changelog

## 0.1.0-alpha.3

- Mobs
- Labels

## 0.1.0-alpha.2

- Settings

## 0.1.0-alpha.1
`

test('a release has what the changelog says about that version only', () => {
  expect(changesIn(changelog, '0.1.0-alpha.3')).toBe('- Mobs\n- Labels')
  expect(changesIn(changelog, '0.1.0-alpha.2')).toBe('- Settings')
  expect(changesIn(changelog, '0.1.0-alpha.1')).toBe('')
  expect(changesIn(changelog, '0.1.0-alpha')).toBe('')
  expect(changesIn(changelog.replaceAll('\n', '\r\n'), '0.1.0-alpha.3')).toBe('- Mobs\n- Labels')
})

test('only the first release has no update note', () => {
  expect(notes('- Mobs')).toBe('- Mobs\n')
  const text = notes('- Mobs', '0.1.0-alpha.2', '- Show mobs\n')
  expect(text).toStartWith('- Mobs\n\n**To update:**')
  expect(text).toContain('since 0.1.0-alpha.2</summary>\n\n- Show mobs\n\n</details>')
})

test('versions', () => {
  for (const version of ['0.1.0', '0.1.0-alpha.3', '1.20.3-rc.1']) expect(version).toMatch(VERSION)
  for (const version of ['v0.1.0', '0.1', '0.1.0-alpha', '0.1.0-dev.1', '0.1.0 '])
    expect(version).not.toMatch(VERSION)
})
