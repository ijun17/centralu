import { describe, expect, it } from 'vitest'
import type { CentraluTools } from '../contract.js'
import { COMMANDS_INSTRUCTION, readerInstructions, SCOPED_INSTRUCTIONS } from '../../sessions/centralu-tools.js'
import { ClaudeAdapter } from './index.js'
import { CLAUDE_SUBAGENT_TOOL, type centraluMcp } from './centralu-mcp.js'
import { ClaudeServers } from './session-servers.js'

/**
 * What the in-process server registers — read from the SDK's own server, the list `tools/list`
 * answers from. `_meta['anthropic/alwaysLoad']` is how the SDK marks a tool loaded rather than
 * deferred behind tool search (sdk.d.ts, `alwaysLoad`).
 */
function registered(profile: Parameters<typeof centraluMcp>[1]) {
  const servers = new ClaudeServers({ sessionId: 'probe', opts: { sessionId: 'probe', cwd: '/tmp', permissionPreset: 'normal', centraluTools: {} as CentraluTools, toolProfile: profile } })
  servers.load()
  const server = servers.centraluToolsServer as unknown as {
    instance: { _registeredTools: Record<string, { _meta?: Record<string, unknown> }>; server: { _instructions?: string } }
  }
  const tools = Object.fromEntries(
    Object.entries(server.instance._registeredTools).map(([name, t]) => [name, t._meta?.['anthropic/alwaysLoad'] === true ? 'loaded' : 'deferred']),
  )
  return { tools, instructions: server.instance.server._instructions }
}

describe('the Claude in-process server', () => {
  /*
   * The Assistant measured that deferral made it never find send_to_session; the reader set
   * measured that it made recall go unused. The rarely needed app_guide and update_centralu wait (#320, #581).
   */
  it('defers the guide and update tool, loads reading, delegation and app discovery, and sends instructions', () => {
    expect(registered('reader')).toEqual({
      tools: {
        update_centralu: 'deferred',
        read_session: 'loaded',
        recall: 'loaded',
        app_guide: 'deferred',
        ask_project: 'loaded',
        // Other agents here (#561): starting one is asked for in words, so loaded; its answer names agent_session
        start_agent: 'loaded',
        agent_session: 'deferred',
        // Another project's apps (#371 part A): find_apps loaded, since deferred it lost to ask_project (#522); its result names the next
        find_apps: 'loaded',
        attach_app: 'deferred',
        detach_app: 'deferred',
        // Every app through one tool (#2231): deferred, its name and the first-tools line are what the model needs to look for it
        app: 'deferred',
        // The mailbox (#1347): the wake that delivers mail names the exact call
        mail: 'deferred',
        // Compacting at a break (#1451): loaded, its words are the instruction on when to use it
        compact_self: 'loaded',
      },
      instructions: readerInstructions(CLAUDE_SUBAGENT_TOOL),
    })
  })

  // #1587: the line names Claude's own subagent tool, and the adapter declares the same one for what the host counts and hashes
  it("names Claude's own subagent tool in the reader instructions", () => {
    expect(registered('reader').instructions).toContain('start_agent, not your Agent tool, for long work')
    // The Assistant's line about light work names the same tool
    expect(registered('assistant').instructions).toContain('with the start_agent command, not your Agent tool.')
    expect(new ClaudeAdapter().capabilities.subagentTool).toBe('Agent')
    expect(CLAUDE_SUBAGENT_TOOL).toBe('Agent')
  })

  it('still loads every tool of the directing profiles but the app tool, with their instructions', () => {
    for (const profile of ['assistant', 'scoped', 'builder'] as const) {
      const { tools } = registered(profile)
      expect(Object.values(tools).length, profile).toBeGreaterThan(0)
      // The app tool waits behind tool search in every profile, so a session with no app pays its name only (#2231, tool-cost.md §16)
      expect(tools.app, profile).toBe('deferred')
      expect(Object.entries(tools).every(([name, t]) => name === 'app' || t === 'loaded'), profile).toBe(true)
    }
    expect(registered('scoped').instructions).toBe(SCOPED_INSTRUCTIONS)
  })

  it('serves the three fixed tools in the commands tier (#512)', () => {
    const commands = registered('assistant')
    expect(Object.keys(commands.tools)).toEqual(expect.arrayContaining(['centralu_commands', 'centralu_help', 'centralu_run']))
    expect(Object.keys(commands.tools)).not.toContain('create_app')
    expect(Object.entries(commands.tools).every(([name, t]) => name === 'app' || t === 'loaded')).toBe(true)
    expect(commands.instructions).toContain(COMMANDS_INSTRUCTION)
  })
})
