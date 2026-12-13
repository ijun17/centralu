const fs = require('node:fs')

const READ_BUDGET_MS = 5_000

const wait = (ms) => Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms)

function writeState(path, text) {
  if (process.platform === 'win32') {
    fs.writeFileSync(path, text)
    return
  }
  const tmp = `${path}.${process.pid}.${Math.random().toString(36).slice(2)}.tmp`
  fs.writeFileSync(tmp, text)
  fs.renameSync(tmp, path)
}

function readState(path, { pause = () => wait(20), now = Date.now } = {}) {
  const end = now() + READ_BUDGET_MS
  for (;;) {
    try {
      return JSON.parse(fs.readFileSync(path, 'utf8'))
    } catch (e) {
      if (e.code === 'ENOENT' || now() > end) throw e
      pause()
    }
  }
}

module.exports = { readState, writeState }
