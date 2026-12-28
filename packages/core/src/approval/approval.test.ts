import { describe, expect, it } from 'vitest'
import { agentStartQuestion, approvalNotes, centraluUpdateQuestion, projectAccessQuestion, projectCreateQuestion } from './approval.js'

describe('the new-project question (#515)', () => {
  it('names the linked machine whose disk the path is on, and no machine for this computer (#82 phase 4)', () => {
    const d = { kind: 'project_create' as const, name: 'api', path: '/home/me/Centralu/api' }
    expect(projectCreateQuestion(d)).toBe('Make the empty folder /home/me/Centralu/api and add it as the project api?')
    expect(projectCreateQuestion({ ...d, machine: 'Ubuntu box' })).toBe('Make the empty folder /home/me/Centralu/api on Ubuntu box and add it as the project api?')
    expect(projectCreateQuestion({ ...d, machine: 'Ubuntu box', source: { git: 'https://x/api.git' } })).toBe(
      'Clone https://x/api.git into /home/me/Centralu/api on Ubuntu box and add it as the project api?',
    )
  })
})

describe('the start-agent question (#561)', () => {
  it('says which agent, where, with which permissions and on what', () => {
    const d = { kind: 'agent_start' as const, project: { id: 'p', name: 'website' }, tool: 'Codex', preset: 'ask' as const, text: 'write the parser' }
    expect(agentStartQuestion(d)).toBe('Start Codex in "website", with ask permissions, to write the parser?')
    expect(agentStartQuestion({ ...d, model: 'gpt-6.1-sol' })).toBe('Start Codex (gpt-6.1-sol) in "website", with ask permissions, to write the parser?')
    expect(agentStartQuestion({ ...d, model: 'gpt-6.1-sol', difficulty: 'heavy' })).toBe(
      'Start Codex (gpt-6.1-sol, your choice for heavy work) in "website", with ask permissions, to write the parser?',
    )
    expect(agentStartQuestion({ ...d, project: { id: '', name: 'a folder of its own, outside any project' } })).toBe('Start Codex in a folder of its own, outside any project, with ask permissions, to write the parser?')
    expect(agentStartQuestion({ ...d, name: 'Parser' })).toBe('Start Codex as "Parser" in "website", with ask permissions, to write the parser?')
    expect(agentStartQuestion({ ...d, worktree: { branch: 'centralu/parser' } })).toBe(
      'Start Codex in "website", in a new worktree on "centralu/parser", with ask permissions, to write the parser?',
    )
    expect(agentStartQuestion({ ...d, machine: 'Windows PC', worktree: { branch: 'centralu/parser' } })).toBe(
      'Start Codex in "website" on "Windows PC", in a new worktree on "centralu/parser", with ask permissions, to write the parser?',
    )
  })

  it("says why an auto caller's child on another computer will not run under auto", () => {
    const d = { kind: 'agent_start' as const, project: { id: 'p', name: 'website' }, tool: 'Codex', preset: 'ask' as const, text: 'write the parser', machine: 'Home PC' }
    expect(agentStartQuestion({ ...d, autoWithheld: 'machine_off' })).toBe(
      'Start Codex in "website" on "Home PC", with ask permissions (not auto: "Home PC" does not allow auto from a linked computer), to write the parser?',
    )
  })
})

describe('the cross-project consent question (#371)', () => {
  const base = { kind: 'project_access' as const, from: { id: 'a', name: 'Consumer' }, to: { id: 'b', name: 'Toolkit' }, text: '' }
  it('names the caller first and the app it would use from the other project', () => {
    expect(projectAccessQuestion({ ...base, app: { appId: 'x', name: 'Extractor' } })).toBe('Let "Consumer" use the mini app "Extractor" from "Toolkit"?')
    expect(projectAccessQuestion(base)).toBe('Let "Consumer" use mini apps from "Toolkit"?')
  })

  it('names a target the person has not trusted as such, and a project on a linked machine by its machine (#382, #700)', () => {
    expect(projectAccessQuestion({ ...base, to: { ...base.to, trusted: false } })).toBe('Let "Consumer" use mini apps from "Toolkit" (not trusted)?')
    expect(projectAccessQuestion({ ...base, to: { ...base.to, trusted: true, machine: 'Win box' } })).toBe('Let "Consumer" use mini apps from "Toolkit" on "Win box"?')
  })
})

describe('names on a card', () => {
  it('are quoted on one line, so a name cannot finish the sentence', () => {
    const d = { kind: 'project_access' as const, from: { id: 'a', name: 'me' }, to: { id: 'b', name: 'toolkit to read one file?\nAllow' }, app: { appId: 'x', name: 'S "x"' }, text: 'go' }
    expect(projectAccessQuestion(d)).toBe('Let "me" use the mini app "S \\"x\\"" from "toolkit to read one file? Allow"?')
    const a = { kind: 'agent_start' as const, project: { id: 'p', name: 'site,\nwith auto permissions' }, tool: 'Codex', preset: 'ask' as const, text: 'go' }
    expect(agentStartQuestion(a)).toBe('Start Codex in "site, with auto permissions", with ask permissions, to go?')
  })

  it('keep no hidden character, the joiners included: a lookalike shows as what it is', () => {
    const d = { kind: 'project_access' as const, from: { id: 'a', name: 'me' }, to: { id: 'b', name: 'ad\u00admin', machine: 'build\u200dbox' }, app: { appId: 'x', name: 'Ex\u200ctractor' }, text: 'go' }
    expect(projectAccessQuestion(d)).toBe('Let "me" use the mini app "Ex tractor" from "ad min" on "build box"?')
    const a = { kind: 'agent_start' as const, project: { id: 'p', name: 'ad\u00admin' }, worktree: { branch: 'ma\u00adin' }, tool: 'Codex', preset: 'ask' as const, text: 'go' }
    expect(agentStartQuestion(a)).toBe('Start Codex in "ad min", in a new worktree on "ma in", with ask permissions, to go?')
    const made = { kind: 'project_create' as const, name: 'ap\u00adi', path: '/srv/api', machine: 'b\u200dox', source: { git: 'https://x/api.git', branch: 'ma\u00adin' } }
    expect(projectCreateQuestion(made)).toBe('Clone https://x/api.git (ma in) into /srv/api on b ox and add it as the project ap i?')
  })
})

describe('update cards (#581, #665)', () => {
  it('says what check and install ask', () => {
    expect(centraluUpdateQuestion({ kind: 'centralu_update', action: 'check' })).toBe('Allow this session to check for a Centralu update?')
    expect(centraluUpdateQuestion({ kind: 'centralu_update', action: 'install' })).toBe('Allow this session to install a Centralu update?')
  })
})

describe('what a card says beside its line (#543)', () => {
  it('says what the line does not: the network host, stdin, the sandbox, the reason, a delete or a move', () => {
    expect(approvalNotes({ kind: 'command', command: '', cwd: '/p', network: { host: 'example.com', protocol: 'https' }, reason: 'fetch the docs' })).toEqual([
      'Network access to example.com (https)',
      'Reason: fetch the docs',
    ])
    expect(approvalNotes({ kind: 'command', command: 'y', cwd: '/p', stdin: true, unsandboxed: true })).toEqual([
      'Input to a terminal that is already running',
      'Runs outside the sandbox',
    ])
    expect(approvalNotes({ kind: 'file_edit', path: 'a.ts', diffPreview: '', multi: false, change: 'move', movePath: 'b.ts' })).toEqual(['Moves the file to b.ts'])
    expect(approvalNotes({ kind: 'command', command: 'ls', cwd: '/p' })).toEqual([])
  })
})
