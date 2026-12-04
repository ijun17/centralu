/**
 * The e2e lock (#1632, #1642): one run of `pnpm e2e`, `pnpm ux`, `pnpm perf` or `pnpm perf:memory` per machine at a time.
 * Two runs share ports and browsers and fail each other in ways that look like flakes.
 *
 * The lock is a listening socket on 127.0.0.1 at one port (`lockPort`): the OS lets one process listen there, and frees it when
 * the last process holding the socket is gone, however it ended. No file and no process id is judged alive or dead. The
 * holder answers each connection with who it is (`Holder`), so a waiting run says what it waits for. On POSIX the command the
 * runner starts is handed the socket (`Held.inherit`), so a runner that is killed leaves the lock held until its command ends;
 * on Windows Node's job object ends the command with the runner.
 */
import { createConnection, createServer, type Server } from 'node:net'
import { constants } from 'node:os'

/** What a holder says it is, so that another program on the port is not taken for one */
export const LOCK_ID = 'centralu-e2e'
/**
 * Below every OS's ephemeral range (Linux from 32768, macOS and Windows from 49152), so no outgoing connection is given it,
 * and outside the ranges Windows reserves for Hyper-V, which fall in the ephemeral range
 */
export const DEFAULT_PORT = 29173
const HOST = '127.0.0.1'
/** How long a holder has to answer; a run whose event loop is busy answers within this on a loaded machine */
const ANSWER_MS = 3000

/**
 * The port of the lock: `E2E_LOCK_PORT` when set (the tests, or a machine where the default is taken or reserved). WSL takes the
 * next one: in its default networking Windows relays a port WSL listens on (`wslrelay`), so on one port a Windows run would
 * wait for a WSL run but not the other way round. WSL and native Windows are two machines to the lock
 */
export function lockPort(env: NodeJS.ProcessEnv = process.env): number {
  const raw = env.E2E_LOCK_PORT
  if (raw === undefined || raw === '') return env.WSL_DISTRO_NAME ? DEFAULT_PORT + 1 : DEFAULT_PORT
  const port = Number(raw)
  if (!Number.isInteger(port) || port < 1 || port > 65_535) throw new Error(`E2E_LOCK_PORT must be a port number, not ${JSON.stringify(raw)}`)
  return port
}

/** What a holder answers: its runner, what it runs and the command's pid once it started */
export type Holder = { pid: number; command: string; cwd: string; at: number; child?: number }
/** Who holds the port: a holder; one that does not answer (a runner killed while its command runs on); or another program */
export type Occupant = { holder: Holder } | { silent: true } | { other: string }

export type Held = {
  /** The file descriptors to hand the command (stdio from index 3), so that it holds the lock while it runs on */
  readonly inherit: number[]
  setChild: (pid: number) => void
  /** Stops listening at once; an answer still being read ends on its own */
  release: () => void
}

/** What a shell reports for a process a signal ended: 128 plus the signal's number (137 for SIGKILL, 143 for SIGTERM, 130 for SIGINT) */
export const signalExit = (signal: string | null): number => 128 + (Object.entries(constants.signals).find(([name]) => name === signal)?.[1] ?? 1)

/**
 * Is a SIGINT or SIGTERM that reaches the runner passed on to its command? Not on Windows: a console's Ctrl-C reaches every
 * process on the console, the command included, which then tears down and writes its report; `child.kill` there is
 * `TerminateProcess`, which would end it outright, skipping that. (Windows has no other signal to pass on.)
 */
export const passesSignalOn = (platform: NodeJS.Platform = process.platform): boolean => platform !== 'win32'

/**
 * The arguments for the command, without the first bare `--`: `pnpm e2e -- tool-setup` hands the `--` on, and Playwright then
 * read what followed as no filter and ran every spec (#1692).
 */
export const withoutSeparator = (args: string[]): string[] => {
  const at = args.indexOf('--')
  return at < 0 ? args : args.filter((_, i) => i !== at)
}

/** The command that shows which process listens on `port`, for a waiting run to print */
export function findHolderCommand(port: number, platform: NodeJS.Platform = process.platform): string {
  if (platform === 'win32') return `netstat -ano | findstr :${port}`
  if (platform === 'linux') return `ss -ltnp 'sport = :${port}'`
  return `lsof -nP -iTCP:${port} -sTCP:LISTEN`
}

/** The error code (`EADDRINUSE`, `EACCES`) of what was thrown, when it has one */
const code = (err: unknown): string | undefined => (err instanceof Error && 'code' in err && typeof err.code === 'string' ? err.code : undefined)

/** The holder a line names, or null when the line is not one a holder writes */
export function parseHolder(line: string): Holder | null {
  try {
    const v: unknown = JSON.parse(line)
    if (typeof v !== 'object' || v === null || Reflect.get(v, 'lock') !== LOCK_ID) return null
    const pid: unknown = Reflect.get(v, 'pid')
    const command: unknown = Reflect.get(v, 'command')
    const cwd: unknown = Reflect.get(v, 'cwd')
    const at: unknown = Reflect.get(v, 'at')
    const child: unknown = Reflect.get(v, 'child')
    if (typeof pid !== 'number' || typeof command !== 'string' || typeof cwd !== 'string' || typeof at !== 'number') return null
    return { pid, command, cwd, at, ...(typeof child === 'number' ? { child } : {}) }
  } catch {
    return null
  }
}

/**
 * Who holds `port`: connects and reads one line. The asker closes first, so the connection's TIME_WAIT is on the asker's
 * port and never on the lock's. `free` when nothing listens (the holder let go between the bind and this question).
 */
export function askHolder(port: number, answerMs = ANSWER_MS): Promise<Occupant | 'free'> {
  return new Promise((resolve) => {
    const socket = createConnection({ host: HOST, port })
    let text = ''
    const done = (r: Occupant | 'free') => {
      clearTimeout(timer)
      socket.destroy()
      resolve(r)
    }
    const timer = setTimeout(() => done(text ? { other: text } : { silent: true }), answerMs)
    socket.setEncoding('utf8')
    socket.on('data', (d: string) => {
      text += d
      const nl = text.indexOf('\n')
      if (nl < 0 && text.length < 4096) return
      const line = nl < 0 ? text : text.slice(0, nl)
      const holder = parseHolder(line)
      done(holder ? { holder } : { other: line })
    })
    socket.on('end', () => done(text ? { other: text } : { silent: true }))
    socket.on('error', (err) => done(code(err) === 'ECONNREFUSED' ? 'free' : { silent: true }))
  })
}

/** Listens on 127.0.0.1:`port`; null when another process listens there */
function listen(port: number): Promise<Server | null> {
  return new Promise((resolve, reject) => {
    const server = createServer()
    server.once('error', (err) => {
      if (code(err) === 'EADDRINUSE') return resolve(null)
      if (code(err) === 'EACCES') return reject(new Error(`port ${port} on ${HOST} cannot be used on this machine (EACCES: below 1024, or in a range the OS reserves); set E2E_LOCK_PORT to another port`))
      reject(err)
    })
    server.listen({ host: HOST, port }, () => resolve(server))
  })
}

/** The socket's file descriptor on POSIX, to hand a child; none on Windows, where a handle is not a descriptor */
function descriptorOf(server: Server): number[] {
  if (process.platform === 'win32') return []
  const handle: unknown = Reflect.get(server, '_handle')
  const fd: unknown = typeof handle === 'object' && handle !== null ? Reflect.get(handle, 'fd') : undefined
  return typeof fd === 'number' && fd >= 0 ? [fd] : []
}

function held(server: Server, self: Holder): Held {
  let holder = self
  server.on('connection', (socket) => {
    socket.on('error', () => {})
    // Written, not ended: the asker closes first (askHolder) and this end follows it (allowHalfOpen is off), so a connection's
    // TIME_WAIT is on the asker's port and never on the lock's
    socket.write(`${JSON.stringify({ lock: LOCK_ID, ...holder })}\n`)
    socket.setTimeout(ANSWER_MS, () => socket.destroy())
  })
  return {
    inherit: descriptorOf(server),
    setChild(child) {
      holder = { ...holder, child }
    },
    release: () => void server.close(),
  }
}

/** The holder a runner answers with */
export function describeSelf(command: string, now: () => number = Date.now): Holder {
  // One line, and short enough to print: a `node -e` script can be long
  const line = command.replace(/\s+/g, ' ').trim()
  return { pid: process.pid, at: now(), command: line.length > 160 ? `${line.slice(0, 157)}...` : line, cwd: process.cwd() }
}

/**
 * One try at the lock: taken, or who holds it. A port that is in use but refuses a connection twice (a socket bound and not
 * yet listening, or a holder letting go each time) counts as one that does not answer, so the wait's pace and lines apply
 */
export async function tryAcquire(port: number, self: Holder): Promise<{ held: Held } | Occupant> {
  for (let attempt = 0; attempt < 2; attempt++) {
    const server = await listen(port)
    if (server) return { held: held(server, self) }
    const occupant = await askHolder(port)
    if (occupant !== 'free') return occupant
  }
  return { silent: true }
}

const minutes = (ms: number) => (ms < 90_000 ? `${Math.max(0, Math.round(ms / 1000))} s` : `${Math.round(ms / 60_000)} min`)

/** What a waiting run says about who holds the lock */
export function waitingLine(occupant: { holder: Holder } | { silent: true }, port: number, now: number = Date.now(), platform: NodeJS.Platform = process.platform): string {
  if ('silent' in occupant) {
    return `waiting for the e2e lock: port ${port} on ${HOST} is held, and its holder does not answer: a run whose runner was killed while its command runs on, or another program. See which process it is with: ${findHolderCommand(port, platform)}`
  }
  const h = occupant.holder
  const since = h.at > 0 ? ` since ${new Date(h.at).toTimeString().slice(0, 8)} (${minutes(now - h.at)} ago)` : ''
  const child = h.child !== undefined ? `, running as pid ${h.child}` : ''
  return `waiting for the e2e lock: held by pid ${h.pid}${child}${h.command ? ` (${h.command})` : ''}${h.cwd ? ` in ${h.cwd}` : ''}${since}`
}

export type AcquireOptions = {
  command: string
  port?: number
  /** How often a waiting run tries again */
  pollMs?: number
  /** Where lines for the person go */
  say?: (line: string) => void
  now?: () => number
  /** Stops the wait: the promise rejects */
  signal?: AbortSignal
}

/**
 * Waits for the lock, saying who holds it when it first waits, when that changes, and every minute. Another program on the
 * port is not waited for: it rejects, naming the port and `E2E_LOCK_PORT`.
 */
export async function acquireLock(opts: AcquireOptions): Promise<Held> {
  const port = opts.port ?? lockPort()
  const now = opts.now ?? Date.now
  const say = opts.say ?? ((line: string) => console.error(`e2e lock: ${line}`))
  const self = describeSelf(opts.command, now)
  let shown = ''
  let shownAt = 0
  for (;;) {
    if (opts.signal?.aborted) throw new Error('stopped while waiting for the e2e lock')
    const r = await tryAcquire(port, self)
    if ('held' in r) {
      // A stop that came while the try was asking: nothing runs under a lock taken after it
      if (!opts.signal?.aborted) return r.held
      r.held.release()
      throw new Error('stopped while waiting for the e2e lock')
    }
    if ('other' in r) throw new Error(`port ${port} on ${HOST} is used by another program (it answered ${JSON.stringify(r.other.slice(0, 80))}); set E2E_LOCK_PORT to a free port`)
    const line = waitingLine(r, port, now())
    const stable = line.replace(/ \(\d+ (s|min) ago\)/, '')
    if (stable !== shown || now() - shownAt >= 60_000) {
      say(line)
      shown = stable
      shownAt = now()
    }
    await new Promise<void>((resolve, reject) => {
      if (opts.signal?.aborted) return reject(new Error('stopped while waiting for the e2e lock'))
      const timer = setTimeout(resolve, opts.pollMs ?? 1000)
      opts.signal?.addEventListener(
        'abort',
        () => {
          clearTimeout(timer)
          reject(new Error('stopped while waiting for the e2e lock'))
        },
        { once: true },
      )
    })
  }
}
