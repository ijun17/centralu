import { z } from 'zod'
import type { AcpQuestions } from './profile.js'

const OWN_WORDS = ['_other', '_custom']
const Choices = z.array(z.object({ const: z.string(), title: z.string(), description: z.string().default('') })).min(1)
const Field = z.object({ title: z.string(), description: z.string().optional() })
const Form = z.object({
  message: z.string(),
  requestedSchema: z.object({
    properties: z.record(
      z.string(),
      z.discriminatedUnion('type', [
        Field.extend({ type: z.literal('string'), oneOf: Choices.optional(), enum: z.never().optional() }),
        Field.extend({ type: z.literal('array'), items: z.object({ anyOf: Choices }) }),
      ]),
    ),
  }),
})

export function formQuestions(method: string, params: unknown): AcpQuestions | null {
  const form = method === 'elicitation/create' ? Form.safeParse(params).data : null
  if (!form) return null
  const fields = Object.entries(form.requestedSchema.properties).map(([id, f]) => ({ ...f, id, many: f.type === 'array', choices: f.type === 'array' ? f.items.anyOf : f.oneOf }))
  const beside = (f: (typeof fields)[number]) => (f.choices ? fields.find((o) => !o.choices && OWN_WORDS.some((end) => o.id === f.id + end)) : undefined)
  const asked = fields.filter((f) => !fields.some((other) => beside(other) === f)).map((f) => ({ ...f, ownWords: f.choices ? beside(f) : f }))
  if (!asked.length) return null
  const message = asked.some((f) => f.description) ? '' : `${form.message}\n`
  return {
    questions: asked.map((f, i) => ({
      question: `${i ? '' : message}${f.description ?? f.title}`,
      header: f.description ? f.title : '',
      multiSelect: f.many,
      options: (f.choices ?? []).map((c) => ({ label: c.title, description: c.description })),
      ...(f.ownWords ? {} : { choicesOnly: true }),
    })),
    reply(given) {
      if (!given) return { action: 'cancel' }
      const content: Record<string, unknown> = {}
      for (const [i, f] of asked.entries()) {
        const answers = given[i]?.answers ?? []
        const picked = (f.choices ?? []).filter((c) => answers.includes(c.title)).map((c) => c.const)
        const typed = answers.filter((a) => !f.choices?.some((c) => c.title === a)).join('\n')
        if (picked.length) content[f.id] = f.many ? picked : picked[0]
        if (typed && f.ownWords) content[f.ownWords.id] = typed
      }
      return { action: 'accept', content }
    },
  }
}
