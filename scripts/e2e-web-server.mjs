#!/usr/bin/env node
import { spawn } from 'node:child_process'
import { appendFileSync } from 'node:fs'
import { stripVTControlCharacters } from 'node:util'

const USAGE = 'usage: node scripts/e2e-web-server.mjs --url <url> [--restarts <n>] -- <command...>'

function parse(argv) {
  const at = argv.indexOf('--')
  if (at < 0 || at === argv.length - 1) throw new Error(USAGE)
  const opts = argv.slice(0, at)
  const command = argv.slice(at + 1).join(' ')
  let url
  let restarts = 3
  for (let i = 0; i < opts.length; i += 2) {
    if (opts[i] === '--url') url = opts[i + 1]
    else if (opts[i] === '--restarts') restarts = Number(opts[i + 1])
    else throw new Error(`${USAGE}\nunknown option ${opts[i]}`)
  }
  if (!url || !Number.isInteger(restarts) || restarts < 0) throw new Error(USAGE)
  return { url, restarts, command }
}

const say = (line) => process.stderr.write(`[e2e-web-server] ${line}\n`)

function record(url, how, restarted) {
  const file = process.env.E2E_WEB_SERVER_EVENTS
  if (!file) return
  try {
    appendFileSync(file, `${JSON.stringify({ url, how, restarted })}\n`)
  } catch (e) {
    say(`could not record the death in ${file}: ${e.message}`)
  }
}

function main() {
  let opts
  try {
    opts = parse(process.argv.slice(2))
  } catch (e) {
    say(e.message)
    process.exit(2)
  }
  const { url, restarts, command } = opts
  let child
  let stopping = false
  let deaths = 0

  const start = () => {
    let ready = false
    let said = ''
    child = spawn(command, { shell: true, stdio: ['inherit', 'pipe', 'inherit'] })
    child.stdout.on('data', (chunk) => {
      process.stdout.write(chunk)
      if (ready) return
      said += chunk
      ready = stripVTControlCharacters(said).includes(`${url}/`)
    })
    child.on('exit', (code, signal) => {
      if (stopping) return process.exit(code ?? 1)
      const how = signal ? `signal ${signal}` : `exit code ${code}`
      if (!ready) {
        say(`${command} ended (${how}) before it said it serves ${url}; not starting it again`)
        return process.exit(code || 1)
      }
      deaths += 1
      record(url, how, deaths <= restarts)
      if (deaths > restarts) {
        say(`${command} died again (${how}), ${deaths} times in this run; giving up, so every later test against ${url} fails`)
        return process.exit(code || 1)
      }
      say(`${command} died mid-run (${how}); its last output is above. Starting it again (${deaths} of ${restarts}) so the tests after this one can reach ${url}`)
      start()
    })
  }

  const stop = (signal) => {
    stopping = true
    if (child && child.exitCode === null && child.signalCode === null) child.kill(signal)
    else process.exit(0)
  }
  process.on('SIGTERM', () => stop('SIGTERM'))
  process.on('SIGINT', () => stop('SIGINT'))
  start()
}

main()
