import { expect, test } from 'bun:test'
import { folderOf, withMcpNames } from './decompile.js'

test('names replace whole identifiers outside literals', () => {
  const names = new Map([['func_1_a', 'tick']])
  const cases: [string, string][] = [
    ['this.func_1_a();', 'this.tick();'],
    ['func_1_ab(xfunc_1_a)', 'func_1_ab(xfunc_1_a)'],
    [
      String.raw`find("func_1_a", "\"func_1_a") + func_1_a`,
      String.raw`find("func_1_a", "\"func_1_a") + tick`,
    ],
    [String.raw`c == '"' || func_1_a('\'')`, String.raw`c == '"' || tick('\'')`],
    ["// don't\nfunc_1_a() // é", "// don't\ntick() // é"],
  ]
  for (const [java, named] of cases) expect(withMcpNames(java, names)).toBe(named)
})

test("a jar's folder is its mod ID, or its name without the version", () => {
  expect(folderOf({ jar: 'industrialcraft-2-2.2.828-experimental.jar', modids: ['IC2'] })).toBe(
    'IC2',
  )
  expect(folderOf({ jar: 'EJML-core-0.26.jar' })).toBe('EJML-core')
  expect(folderOf({ jar: 'JourneyMapServer1.0.5_MC1.7.10.jar' })).toBe('JourneyMapServer')
  expect(folderOf({ jar: 'WorldEditCuiFe-v1.0.7-mf-1.7.10-10.13.4.1566.jar' })).toBe(
    'WorldEditCuiFe',
  )
})
