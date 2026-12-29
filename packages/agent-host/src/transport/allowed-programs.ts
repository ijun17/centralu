import { randomBytes } from 'node:crypto'
import type { AllowedProgram } from '@cc/protocol'
import type { Obj } from '../kernel/json-value.js'
import { matchCredential, verifierOf } from '../lifecycle/serve-credentials.js'
import { scriptLabel } from './script-label.js'

export type KeptProgram = Omit<AllowedProgram, 'connected'> & { verifier: string }

type KeptPrograms = { read(): KeptProgram[]; write(programs: readonly KeptProgram[]): void }

export const isKeptProgram = (x: Obj): boolean =>
  typeof x.id === 'string' && typeof x.name === 'string' && typeof x.created === 'number' && typeof x.verifier === 'string'

export class AllowedPrograms {
  constructor(private readonly kept: KeptPrograms) {}

  all(): KeptProgram[] {
    return this.kept.read()
  }

  holding(key: string): KeptProgram | null {
    return matchCredential(this.kept.read(), key)
  }

  allow(name: string): { program: KeptProgram; key: string } {
    const id = randomBytes(4).toString('hex')
    const key = `ccp1:${id}:${randomBytes(32).toString('base64url')}`
    const program = { id, name: scriptLabel(name), created: Date.now(), verifier: verifierOf(key) }
    this.kept.write([...this.kept.read(), program])
    return { program, key }
  }

  revoke(id: string): void {
    this.kept.write(this.kept.read().filter((p) => p.id !== id))
  }
}
