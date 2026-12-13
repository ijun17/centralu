import type { Linter } from 'eslint'

export const guards: { rules: Record<string, unknown> }
export const guardConfigs: (Linter.Config & { rules: Record<string, unknown> })[]
