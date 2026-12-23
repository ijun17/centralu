import { readFileSync } from 'node:fs'
import ts from 'typescript'
import { describe, expect, it } from 'vitest'

const SOURCE = readFileSync(new URL('../packages/agent-host/src/sessions/wire.ts', import.meta.url), 'utf8')

type Passer = ts.ArrowFunction | ts.FunctionExpression | ts.MethodDeclaration | ts.GetAccessorDeclaration

const isPasser = (n: ts.Node): n is Passer => ts.isArrowFunction(n) || ts.isFunctionExpression(n) || ts.isMethodDeclaration(n) || ts.isGetAccessorDeclaration(n)

function result(body: ts.ConciseBody | undefined): ts.Expression | undefined {
  if (!body || !ts.isBlock(body)) return body
  const [only, ...rest] = body.statements
  return only && !rest.length && (ts.isReturnStatement(only) || ts.isExpressionStatement(only)) ? only.expression : undefined
}

function passesOn(fn: Passer): boolean {
  const found = result(fn.body)
  const value = found && (ts.isAwaitExpression(found) || ts.isVoidExpression(found)) ? found.expression : found
  if (!value) return false
  if (ts.isGetAccessorDeclaration(fn)) return ts.isIdentifier(value) || ts.isPropertyAccessExpression(value)
  if (!ts.isCallExpression(value)) return false
  const taken = fn.parameters.map((p) => `${p.dotDotDotToken ? '...' : ''}${p.name.getText()}`).filter((name) => !name.startsWith('_'))
  return taken.join() === value.arguments.map((a) => a.getText()).join()
}

function passingOn(source: string): string[] {
  const found: string[] = []
  const walk = (n: ts.Node): void => {
    if (isPasser(n) && passesOn(n)) found.push(n.getText())
    ts.forEachChild(n, walk)
  }
  walk(ts.createSourceFile('wire.ts', source, ts.ScriptTarget.Latest, true))
  return found
}

describe('sessions/wire.ts', () => {
  it('has no arrow, method or getter that only passes a call on: a class calls the owner through `own()`', () => {
    expect(SOURCE).toContain('export function wire')
    expect(passingOn(SOURCE)).toEqual([])
  })

  it.each([
    'const p = { rename: (...a) => settings.rename(...a) }',
    'const p = { interrupt: (id) => inputs.interrupt(id) }',
    'const p = { interrupt: (id) => void inputs.interrupt(id) }',
    'const p = { archive: (_caller, id) => archive.archive(id) }',
    'const p = { stop: () => { context.stop() } }',
    'const p = { ready: async (tool) => { return await registry.ready(tool) } }',
    'const p = { rename(id, name) { return settings.rename(id, name) } }',
    'const p = { get trash() { return archive.trash } }',
  ])('names %s', (source) => {
    expect(passingOn(source)).toHaveLength(1)
  })

  it.each(['const own = () => module', 'const p = { reads: (id) => sessionReads(core, id) }', 'const p = { reader: () => late.reader.peek() ?? null }', 'const p = { set: (n) => store.set(KEY, stored(n)) }'])('lets %s pass: it adds something', (source) => {
    expect(passingOn(source)).toEqual([])
  })
})
