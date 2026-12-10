import { readFileSync } from 'node:fs'
import { repositoryFiles } from './e2e-affected.ts'
import { startsTests, tsStarts } from './ts-starts.ts'
const files = repositoryFiles(); const rd = (p: string) => { try { return readFileSync(p, 'utf8') } catch { return '' } }
let res = 0, un = 0
for (const f of files.filter(startsTests)) for (const s of tsStarts(f, files, rd)) { if (s.files.length) { res++; console.log('OK', `${f}:${s.line}`, s.files.join(' ')) } else { un++; console.log('UNRESOLVED', `${f}:${s.line}`, s.text.replace(/\s+/g, ' ').slice(0, 110)) } }
console.log('resolved', res, 'unresolved', un)
