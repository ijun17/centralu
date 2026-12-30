import { describe, expect, it, vi } from 'vitest'

const cli = vi.hoisted(() => ({
  run: (_args: string[]): { stdout: string } => ({ stdout: '' }),
}))

vi.mock('../../os/exec.js', () => ({
  execText: async (_file: string, args: string[]) => ({ ...cli.run(args), stderr: '' }),
}))

vi.mock('../../env-path.js', () => ({ whichTool: () => '/usr/local/bin/claude' }))

const { ClaudeAdapter } = await import('./index.js')

function failWithStdout(stdout: string): never {
  throw Object.assign(new Error('Command failed'), { stdout })
}

describe('login determination in claude detect()', () => {
  it('reports not logged in when auth status says loggedIn:false (the core of #11)', async () => {
    cli.run = (args) =>
      args[0] === '--version'
        ? { stdout: '2.1.223 (Claude Code)\n' }
        : { stdout: JSON.stringify({ loggedIn: false, authMethod: 'none' }) }

    const d = await new ClaudeAdapter().detect()

    expect(d).toMatchObject({ tool: 'claude', installed: true, loggedIn: false })
    expect(d.detail).toContain('login required')
  })

  it('reads the JSON on stdout even though auth status dies with exit code 1 when not logged in', async () => {
    cli.run = (args) =>
      args[0] === '--version'
        ? { stdout: '2.1.223 (Claude Code)\n' }
        : failWithStdout(JSON.stringify({ loggedIn: false }))

    expect(await new ClaudeAdapter().detect()).toMatchObject({ installed: true, loggedIn: false })
  })

  it('passes through when logged in, without extra clutter attached to detail', async () => {
    cli.run = (args) =>
      args[0] === '--version'
        ? { stdout: '2.1.223 (Claude Code)\n' }
        : { stdout: JSON.stringify({ loggedIn: true, authMethod: 'claude.ai' }) }

    const d = await new ClaudeAdapter().detect()

    expect(d).toMatchObject({ installed: true, loggedIn: true })
    expect(d.detail).not.toContain('login required')
  })

  it('tells one sign-in from the next by when it ends, for auth status says logged in past that time too (#3484)', async () => {
    cli.run = (args) => ({ stdout: args[0] === '--version' ? '2.1.358' : JSON.stringify({ loggedIn: true, loginExpiresAt: '2026-12-01T00:00:00.000Z' }) })
    expect(await new ClaudeAdapter().detect()).toMatchObject({ loggedIn: true, signInStamp: '2026-12-01T00:00:00.000Z' })
  })

  it('an old CLI that does not know the auth subcommand means "unknown", not "not logged in" — passes it through', async () => {
    cli.run = (args) => {
      if (args[0] === '--version') return { stdout: '1.0.0 (Claude Code)\n' }
      failWithStdout("error: unknown command 'auth'")
    }

    expect(await new ClaudeAdapter().detect()).toMatchObject({ installed: true, loggedIn: true })
  })

  it('does not fire an inference call (-p) just to check authentication — the app should not be billed every time it starts', async () => {
    const calls: string[][] = []
    cli.run = (args) => {
      calls.push(args)
      return args[0] === '--version' ? { stdout: '2.1.223\n' } : { stdout: '{"loggedIn":true}' }
    }

    await new ClaudeAdapter().detect()

    expect(calls).toEqual([['--version'], ['auth', 'status', '--json']])
    expect(calls.flat()).not.toContain('-p')
  })

  it('reports not installed, as before, when the CLI is missing entirely', async () => {
    cli.run = () => {
      throw new Error('ENOENT')
    }

    expect(await new ClaudeAdapter().detect()).toMatchObject({ installed: false, loggedIn: false })
  })
})
