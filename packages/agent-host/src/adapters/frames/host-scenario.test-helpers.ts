export type ModelScript = { calls: readonly { tool: string; args: object }[]; says: string }

export type HostScenario = {
  name: string
  helpers: readonly string[]
  turns: readonly string[]
  cards?: readonly string[]
  trusted?: boolean
  otherProject?: boolean
  otherSession?: string
  cutText?: number
  then?: readonly { type: string; label: string }[]
  after?: string
  script?: ModelScript
}
