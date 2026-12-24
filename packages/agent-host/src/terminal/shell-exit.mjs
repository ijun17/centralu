const QUIET_MS = 200
const LONGEST_MS = 2000

export function onShellExit(pty, report) {
  const agent = pty._agent
  if (!agent?._useConpty) return void pty.onExit(report)
  const keepCode = agent._$onProcessExit
  let closed = false
  pty.onExit(() => (closed = true))
  agent._$onProcessExit = async (exitCode) => {
    keepCode.call(agent, exitCode)
    await lastOutput(pty)
    report({ exitCode, left: !closed })
  }
}

function lastOutput(pty) {
  return new Promise((done) => {
    const quiet = setTimeout(done, QUIET_MS)
    setTimeout(done, LONGEST_MS)
    pty.onData(() => quiet.refresh())
    pty.onExit(done)
  })
}
