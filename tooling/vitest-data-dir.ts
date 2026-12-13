import { mkdirSync, mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterAll } from 'vitest'
import { removeTree } from './remove-tree.js'

const own = mkdtempSync(join(process.env.CC_TEST_RUN_TMP ?? tmpdir(), 'ct-'))
process.env.TMPDIR = own
process.env.TMP = own
process.env.TEMP = own
const dir = join(own, 'data')
mkdirSync(dir)
process.env.CC_DATA_DIR = dir
process.env.CLAUDE_CONFIG_DIR = join(dir, 'claude-config')

afterAll(() => removeTree(own))
