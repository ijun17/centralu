import type { z } from 'zod'
import { RESERVED_NAME_PREFIX } from '@cc/protocol'

/*
 * The host's tool contract (#97): what a session's tools are and who called one. It sits with the adapters' contract, under the
 * Centralu tools and the app runtime that all stand on it, so no caller of it owns the definition.
 */

/** A session's role in the role table (tools/roles.ts): the Assistant's, or every other session's */
export type RoleName = 'assistant' | 'session'

/**
 * Where a session stands, which its sessions tool's description tells it (docs/agent-host/tool-profiles.md "Levels"): its
 * level (null when it cannot be read), how many levels the person allows, and whether an app started it
 */
export type Standing = { level: number | null; levels: number; byApp: boolean }

/**
 * What a Centralu tool answers. `content` and `structuredContent` carry an app's own result through the `app` tool (#2231),
 * as the app gave it, so the agent reads it as it read an app tool's result before; `text` is its text blocks joined
 */
export type ToolOutput = { text: string; isError?: boolean; content?: unknown[]; structuredContent?: Record<string, unknown> }

/** One tool as a path serves it: the zod shape for Claude's in-process server, the JSON schema for the bridge */
export type ServedTool = { name: string; description: string; shape: z.ZodRawShape; inputSchema: Record<string, unknown> }

/**
 * The name of the Assistant MCP server: both the name shown on screen and the key trust is checked against (a tool call card
 * shows `mcp__centralu__sessions`; the claude adapter's approval exception and codex's elicitation acceptance judge trust
 * by this same name). It lives once, in the adapters' contract that no SDK comes with, which the adapters, the sessions module and the
 * app runtime all read: a fix to one of two copies of the key would be an accident waiting to happen (#93). The value and its
 * validation are in `app-id.ts` in `@cc/protocol` (M4 C-1), where the "new app" dialog can reach them; apps/contract.ts adds the
 * reason text an agent or a log reads.
 */
export const CENTRALU_MCP_NAME = RESERVED_NAME_PREFIX
