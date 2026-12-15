import { afterEach, expect, it } from 'vitest'
import { realOs } from '../os/real.js'
import { removeTree, tempRoot } from '../temp-dir.test-helpers.js'
import { aliases } from '../../../../tooling/aliases.js'
import { SLOW } from '../../../../tooling/test-timing.js'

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

it('a name-filtered run with -u leaves the golden file as it was and says to run the whole file', () => {
  dir = tempRoot('cc-golden-')
  files.writeFileSync(join(dir, 'vitest.config.ts'), `export default ${JSON.stringify({ resolve: { alias: aliases() }, test: { include: ['file.test.ts'] } })}\n`)
  files.writeFileSync(join(dir, 'file.test.ts'), FILE_TEST)
  files.writeFileSync(join(dir, 'file.golden.txt'), GOLDEN)
  const run = processes.runSync(env.execPath, [VITEST, 'run', '-u', '-t', 'one|B16'], { cwd: dir, env: { ...env.all(), CI: '' }, timeoutMs: 30_000 * SLOW })
  expect(run.code).not.toBe(0)
  expect(`${run.stdout}${run.stderr}`).toContain('this run left out "two": run the whole file, with -u to rewrite it')
  expect(files.readFileSync(join(dir, 'file.golden.txt'), 'utf8')).toBe(GOLDEN)
}, 30_000 * SLOW)
