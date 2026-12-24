import { afterEach, expect, it } from 'vitest'
import { realOs } from '../os/real.js'
import { removeTree, tempRoot } from '../temp-dir.test-helpers.js'
import { aliases } from '../../../../tooling/aliases.js'
import { SLOW } from '../../../../tooling/test-timing.js'
import { shower } from './assistant-commands.test-helpers.js'

const { env, files, paths, processes } = realOs()
const { join } = paths.path
const VITEST = join(import.meta.dirname, '../../../../node_modules/vitest/vitest.mjs')
const HELPERS = join(import.meta.dirname, 'assistant-commands.test-helpers.ts').replaceAll('\\', '/')

const GOLDEN = '## one\n> centralu {"action":"one"}\n< done\n\n## two\n> centralu {"action":"two"}\n< done\n'

const FILE_TEST = `import { beforeEach, it } from 'vitest'
import { answersGolden } from '${HELPERS}'
let host
beforeEach(() => {
  host = { assistantSlot: { runCentraluTool: async () => ({ text: 'done', isError: false }) }, mail: { view: { notice() {} } } }
})
answersGolden(() => host, './file.golden.txt')
it('one', () => host.assistantSlot.runCentraluTool('s', 'centralu', { action: 'one' }))
it('two', () => host.assistantSlot.runCentraluTool('s', 'centralu', { action: 'two' }))
`

let dir: string | undefined

afterEach(async () => {
  if (dir) await removeTree(dir)
  dir = undefined
})

it.each([
  ['the same 100 seconds', '1767000000500', '1767000000900'],
  ['two sides of a 100 second boundary', '1767000099900', '1767000100300'],
])('numbers the ids of two versions kept in %s the same (#2870)', (_, first, second) => {
  const show = shower()
  expect(show(`${first}-0123456789abcdef`)).toBe('id1-id2')
  expect(show(`${second}-fedcba9876543210`)).toBe('id3-id4')
})

it('a name-filtered run with -u leaves the golden file as it was and says to run the whole file', async () => {
  dir = tempRoot('cc-golden-')
  files.writeFileSync(join(dir, 'vitest.config.ts'), `export default ${JSON.stringify({ resolve: { alias: aliases() }, test: { include: ['file.test.ts'] } })}\n`)
  files.writeFileSync(join(dir, 'file.test.ts'), FILE_TEST)
  files.writeFileSync(join(dir, 'file.golden.txt'), GOLDEN)
  const run = await processes.run(env.execPath, [VITEST, 'run', '-u', '-t', 'one|B16'], { cwd: dir, env: { ...env.all(), CI: '' }, timeoutMs: 30_000 * SLOW })
  expect(run.code).not.toBe(0)
  expect(Buffer.concat([run.stdout, run.stderr]).toString()).toContain('this run left out "two": run the whole file, with -u to rewrite it')
  expect(files.readFileSync(join(dir, 'file.golden.txt'), 'utf8')).toBe(GOLDEN)
}, 30_000 * SLOW)
