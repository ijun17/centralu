import type { z } from 'zod'
import { RESERVED_NAME_PREFIX } from '@cc/protocol'
import { trimmed, type Obj } from '../../kernel/json-value.js'

export type RoleName = 'assistant' | 'session'

export type Standing = { level: number | null; levels: number; byApp: boolean }

export type ToolOutput = { text: string; isError?: boolean; content?: unknown[]; structuredContent?: Record<string, unknown> }

export type ServedTool = { name: string; description: string; shape: z.ZodRawShape; inputSchema: Record<string, unknown> }

export const CENTRALU_MCP_NAME = RESERVED_NAME_PREFIX

export const ADDON_TOOL = 'addon'
export const OLD_ADDON_TOOL = 'app'
export const addonCommandName = (name: string): string => name.replace(/(^|_)app(?=_|$)/, '$1addon')
export const addonNamed = (args: Obj): string | undefined => trimmed(args.addon) ?? trimmed(args.app)
