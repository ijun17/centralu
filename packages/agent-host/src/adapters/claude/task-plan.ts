import type { NormalizedEvent } from '@cc/protocol'
import { planUpdate } from '../plan.js'
import { asObj, isObj } from '../../kernel/json-value.js'
import { str, type Json } from './json.js'

export class ClaudeTaskPlan {
  private readonly tasks = new Map<string, { text: string; status: string }>()
  private readonly open = new Map<string, { name: string; input: Json }>()

  constructor(private readonly sessionId: string) {}

  call(callId: string, name: string, input: unknown): void {
    if (name !== 'TaskCreate' && name !== 'TaskUpdate' && name !== 'TaskList') return
    this.open.set(callId, { name, input: asObj(input) })
    if (this.open.size > 64) this.open.delete(this.open.keys().next().value!)
  }

  result(callId: string, ok: boolean, output: string, record: Json | undefined): NormalizedEvent[] {
    const call = this.open.get(callId)
    if (!call) return []
    this.open.delete(callId)
    if (!ok) return []
    if (call.name === 'TaskCreate') {
      const task = (record?.task ?? {}) as Json
      const id = str(task.id) || /^Task #(\S+) created/.exec(output)?.[1] || ''
      if (!id) return []
      this.tasks.set(id, { text: str(call.input.subject) || str(task.subject), status: 'pending' })
    } else if (call.name === 'TaskUpdate') {
      const id = str(call.input.taskId)
      const status = str(call.input.status)
      const known = this.tasks.get(id)
      if (status === 'deleted') this.tasks.delete(id)
      else if (known) this.tasks.set(id, { text: str(call.input.subject) || known.text, status: status || known.status })
      else if (str(call.input.subject)) this.tasks.set(id, { text: str(call.input.subject), status: status || 'pending' })
      else return []
    } else {
      if (!Array.isArray(record?.tasks)) return []
      this.tasks.clear()
      for (const t of record.tasks.filter(isObj)) if (str(t.id)) this.tasks.set(str(t.id), { text: str(t.subject), status: str(t.status) })
    }
    return [planUpdate(this.sessionId, [...this.tasks.values()], 'text')]
  }
}
