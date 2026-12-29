import type { AllowedProgram } from '@cc/protocol/client'
import type { HostCalls } from '../ports/index.js'
import type { Emit } from './event-bus.js'

export class ProgramsMock {
  allowed: AllowedProgram[] = []

  constructor(private readonly emit: Emit) {}

  readonly programs: HostCalls['programs'] = {
    list: async () => this.allowed.map((p) => ({ ...p })),
    allow: async ({ name }) => {
      const id = String(this.allowed.length + 1).padStart(8, '0')
      const program = { id, name, created: Date.now(), connected: false }
      this.keep([...this.allowed, program])
      return { program, key: `ccp1:${id}:${'k'.repeat(43)}` }
    },
    revoke: async ({ programId }) => this.keep(this.allowed.filter((p) => p.id !== programId)),
  }

  keep(allowed: AllowedProgram[]): void {
    this.allowed = allowed
    this.emit({ type: 'programs_changed' })
  }
}
