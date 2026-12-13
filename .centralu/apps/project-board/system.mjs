import { spawn } from 'node:child_process'
import { basename, join } from 'node:path'
import { pathToFileURL } from 'node:url'

const fakes = process.env.PROJECT_BOARD_FAKE_PROGRAMS ? await import(pathToFileURL(process.env.PROJECT_BOARD_FAKE_PROGRAMS).href) : {}

const fakeFor = (file) => {
  const name = basename(String(file)).replace(/\.exe$/i, '')
  return Object.hasOwn(fakes, name) && typeof fakes[name] === 'function' ? fakes[name] : null
}

export function stopTree(child) {
  if (child.exitCode !== null || child.signalCode !== null) return Promise.resolve()
  return new Promise((resolve) => {
    child.once('exit', () => resolve())
    if (process.platform === 'win32') spawn(join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'taskkill.exe'), ['/PID', String(child.pid), '/T', '/F'], { stdio: 'ignore' }).on('error', () => child.kill('SIGKILL'))
    else {
      try {
        process.kill(-child.pid, 'SIGKILL')
      } catch {
        child.kill('SIGKILL')
      }
    }
  })
}

export function runProgram(file, args, { timeoutMs, input, maxBuffer = 64 * 1024 * 1024, stderrTail, tree = false, signal, ...options } = {}) {
  let child
  const run = new Promise((resolve, reject) => {
    const out = { stdout: '', stderr: '' }
    const bytes = { stdout: 0, stderr: 0 }
    let error = null
    let stoppedBy = null
    let done = false
    let timer, lingering
    const end = (code, sig) => {
      if (done) return
      done = true
      clearTimeout(timer)
      clearTimeout(lingering)
      signal?.removeEventListener('abort', onAbort)
      if (!error && (code || sig || stoppedBy)) error = Object.assign(new Error(`Command failed: ${file} ${args.join(' ')}\n${out.stderr}`), { code, signal: sig })
      if (!error) return resolve(out)
      reject(Object.assign(error, out, { killed: Boolean(stoppedBy || child.killed), ...(stoppedBy && { [stoppedBy]: true }) }))
    }
    const fake = fakeFor(file)
    if (fake) {
      let fed = null
      const stdin = { on: () => stdin, end: (text) => void (fed = text === undefined ? fed : String(text)), write: (text) => void (fed = (fed ?? '') + String(text)) }
      child = { stdin, pid: undefined, kill: () => false, once: () => {} }
      setImmediate(() => {
        let answer
        try {
          answer = fake(args, { input: fed, cwd: options.cwd, env: options.env ?? process.env })
        } catch (e) {
          answer = { code: 1, stderr: String(e?.stack ?? e) }
        }
        Object.assign(out, { stdout: answer?.stdout ?? '', stderr: answer?.stderr ?? '' })
        end(answer?.code ?? 0, null)
      })
    } else {
      child = spawn(file, args, { ...options, detached: tree && process.platform !== 'win32' })
      for (const name of ['stdout', 'stderr']) {
        child[name].setEncoding('utf8')
        child[name].on('data', (text) => {
          out[name] += text
          bytes[name] += Buffer.byteLength(text)
          if (name === 'stderr' && stderrTail) out.stderr = out.stderr.slice(-stderrTail)
          if (error || bytes[name] <= maxBuffer) return
          out[name] = Buffer.from(out[name]).subarray(0, maxBuffer).toString()
          error = Object.assign(new RangeError(`${name} maxBuffer length exceeded`), { code: 'ERR_CHILD_PROCESS_STDIO_MAXBUFFER' })
          child.kill(options.killSignal)
        })
      }
      child.once('error', (e) => {
        error ??= e
        if (child.pid === undefined) end(null, null)
      })
      child.once('close', end)
    }
    const release = () => [child.stdout, child.stderr].forEach((pipe) => pipe?.destroy())
    const stop = (why) => {
      if (stoppedBy) return
      stoppedBy = why
      release()
      if (tree) void stopTree(child)
      else child.kill(options.killSignal)
    }
    const onAbort = () => stop('aborted')
    if (timeoutMs) timer = setTimeout(() => stop('timedOut'), Math.min(2_147_483_647, timeoutMs))
    if (signal?.aborted) onAbort()
    else signal?.addEventListener('abort', onAbort, { once: true })
    if (tree) child.once('exit', () => (lingering = setTimeout(release, 5_000).unref()))
    if (input !== undefined) {
      child.stdin.on('error', () => {})
      child.stdin.end(input)
    }
  })
  const failed = run.catch((e) => { throw Object.assign(e, { stdout: e.stdout ?? '', stderr: e.stderr ?? '' }) })
  return Object.assign(failed, { child })
}

export function execFile(file, args, { timeout, ...options } = {}, callback) {
  const run = runProgram(file, args, { timeoutMs: timeout, ...options })
  run.then(({ stdout, stderr }) => callback(null, stdout, stderr), (e) => callback(e, e.stdout ?? '', e.stderr ?? ''))
  return run.child
}
