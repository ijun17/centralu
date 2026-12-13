#!/usr/bin/env node
import { spawnSync } from 'node:child_process'
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { isMain } from './is-main.mjs'

export const PIN_FILE = fileURLToPath(new URL('../packaging/remote-runtime.json', import.meta.url))

export const NODE_ARCHIVES = {
  'linux-arm64': (v) => `node-v${v}-linux-arm64.tar.gz`,
  'linux-x64': (v) => `node-v${v}-linux-x64.tar.gz`,
  'win32-x64': (v) => `node-v${v}-win-x64.zip`,
}

export const NODE_MAJOR = 24

const HEX40 = /^[0-9A-F]{40}$/
const SHA1 = /^[0-9a-f]{40}$/
const SHA256 = /^[0-9a-f]{64}$/

export function readPin(file = PIN_FILE) {
  return checkPinShape(JSON.parse(readFileSync(file, 'utf8')))
}

export function checkPinShape(pin) {
  const n = pin?.node
  const where = 'packaging/remote-runtime.json'
  if (!n || typeof n !== 'object') throw new Error(`${where} has no "node"`)
  if (typeof n.version !== 'string' || !/^\d+\.\d+\.\d+$/.test(n.version)) throw new Error(`${where}: "node.version" is not an exact version: ${JSON.stringify(n.version)}`)
  if (Number(n.version.split('.')[0]) !== NODE_MAJOR) throw new Error(`${where}: Node ${n.version} is not ${NODE_MAJOR}.x, the major the owner chose (remote-hub.md §10.9)`)
  if (!HEX40.test(n.signedBy ?? '')) throw new Error(`${where}: "node.signedBy" is not a key fingerprint (40 uppercase hex digits)`)
  if (!SHA1.test(n.releaseKeys ?? '')) throw new Error(`${where}: "node.releaseKeys" is not a commit of nodejs/release-keys`)
  const ids = Object.keys(n.archives ?? {}).sort()
  const want = Object.keys(NODE_ARCHIVES).sort()
  if (ids.join() !== want.join()) throw new Error(`${where}: archives for ${ids.join(', ') || 'nothing'}; expected ${want.join(', ')}`)
  for (const id of want) {
    const a = n.archives[id]
    if (a.file !== NODE_ARCHIVES[id](n.version)) throw new Error(`${where}: ${id} names ${a.file}, not ${NODE_ARCHIVES[id](n.version)}`)
    if (!SHA256.test(a.sha256 ?? '')) throw new Error(`${where}: ${id} has no SHA-256`)
  }
  return pin
}

export function parseShasums(text) {
  const out = new Map()
  for (const line of String(text).split('\n')) {
    const m = /^([0-9a-f]{64}) {1,2}\*?(\S+)$/.exec(line.trim())
    if (m) out.set(m[2], m[1])
  }
  return out
}

export function pinFrom(version, shasums, { signedBy, releaseKeys }) {
  const sums = parseShasums(shasums)
  const archives = {}
  for (const [id, name] of Object.entries(NODE_ARCHIVES)) {
    const file = name(version)
    const sha256 = sums.get(file)
    if (!sha256) throw new Error(`SHASUMS256.txt of Node ${version} lists no ${file}`)
    archives[id] = { file, sha256 }
  }
  return checkPinShape({ node: { version, signedBy, releaseKeys, archives } })
}

export function pinProblems(pin, shasums) {
  const sums = parseShasums(shasums)
  const problems = []
  for (const [id, a] of Object.entries(pin.node.archives)) {
    const signed = sums.get(a.file)
    if (!signed) problems.push(`${id}: ${a.file} is not in the signed SHASUMS256.txt`)
    else if (signed !== a.sha256) problems.push(`${id}: ${a.file} is pinned as ${a.sha256}, the signed list says ${signed}`)
  }
  return problems
}

export function dearmor(armored) {
  const lines = String(armored).split(/\r?\n/)
  const begin = lines.findIndex((l) => l.startsWith('-----BEGIN PGP PUBLIC KEY BLOCK-----'))
  const end = lines.findIndex((l, i) => i > begin && l.startsWith('-----END PGP PUBLIC KEY BLOCK-----'))
  if (begin === -1 || end === -1) throw new Error('not an armored public key')
  let i = begin + 1
  while (i < end && lines[i].trim() !== '') i++
  const body = lines.slice(i + 1, end).filter((l) => !l.startsWith('='))
  return Buffer.from(body.join(''), 'base64')
}

export function validSigner(status) {
  const m = /^\[GNUPG:\] VALIDSIG (\S+)(?: \S+){8} (\S+)$/m.exec(String(status))
  return m ? m[2].toUpperCase() : null
}

export function verifyDetached({ data, sig, keys, gpgv = 'gpgv' }) {
  const dir = mkdtempSync(join(tmpdir(), 'centralu-node-pin-'))
  try {
    writeFileSync(join(dir, 'keyring.gpg'), Buffer.concat(keys.map(dearmor)))
    writeFileSync(join(dir, 'SHASUMS256.txt'), data)
    writeFileSync(join(dir, 'SHASUMS256.txt.sig'), sig)
    const r = spawnSync(gpgv, ['--homedir', '.', '--keyring', './keyring.gpg', '--status-fd', '1', 'SHASUMS256.txt.sig', 'SHASUMS256.txt'], {
      cwd: dir,
      encoding: 'utf8',
    })
    if (r.error) throw new Error(`could not run ${gpgv} (GnuPG's verify tool): ${r.error.message}`)
    const signer = r.status === 0 ? validSigner(r.stdout) : null
    if (!signer) throw new Error(`the signature on SHASUMS256.txt does not verify:\n${r.stderr.trim()}`)
    return signer
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
}

async function fetchOk(url, as = 'text') {
  const res = await fetch(url)
  if (!res.ok) throw new Error(`${url}: HTTP ${res.status}`)
  return as === 'bytes' ? Buffer.from(await res.arrayBuffer()) : await res.text()
}

const keyUrl = (commit, fpr) => `https://raw.githubusercontent.com/nodejs/release-keys/${commit}/keys/${fpr}.asc`

async function signedShasums(version, commit, fingerprints) {
  const base = `https://nodejs.org/dist/v${version}/SHASUMS256.txt`
  const [data, sig, keys] = await Promise.all([
    fetchOk(base),
    fetchOk(`${base}.sig`, 'bytes'),
    Promise.all(fingerprints.map((f) => fetchOk(keyUrl(commit, f)))),
  ])
  const signer = verifyDetached({ data, sig, keys })
  return { data, signer }
}

async function main(argv) {
  const at = argv.indexOf('--set')
  if (at === -1) {
    const pin = readPin()
    const { version, signedBy, releaseKeys } = pin.node
    const { data, signer } = await signedShasums(version, releaseKeys, [signedBy])
    if (signer !== signedBy) throw new Error(`SHASUMS256.txt of Node ${version} is signed by ${signer}, not by the pinned ${signedBy}`)
    const problems = pinProblems(pin, data)
    if (problems.length) throw new Error(`the pinned Node does not match its signed SHASUMS256.txt:\n  ${problems.join('\n  ')}`)
    console.log(`Node ${version}: ${Object.keys(pin.node.archives).length} archives match SHASUMS256.txt, signed by ${signer}`)
    return
  }
  const version = argv[at + 1]
  if (!/^\d+\.\d+\.\d+$/.test(version ?? '')) throw new Error('--set needs an exact version, such as 24.22.0')
  const commit = argv.includes('--release-keys')
    ? argv[argv.indexOf('--release-keys') + 1]
    : JSON.parse(await fetchOk('https://api.github.com/repos/nodejs/release-keys/commits/main')).sha
  const fingerprints = (await fetchOk(`https://raw.githubusercontent.com/nodejs/release-keys/${commit}/keys.list`))
    .split('\n')
    .map((l) => l.trim())
    .filter((l) => HEX40.test(l))
  const { data, signer } = await signedShasums(version, commit, fingerprints)
  const pin = pinFrom(version, data, { signedBy: signer, releaseKeys: commit })
  writeFileSync(PIN_FILE, `${JSON.stringify(pin, null, 2)}\n`)
  console.log(`pinned Node ${version} (signed by ${signer}, release-keys ${commit}) in ${PIN_FILE}`)
}

if (isMain(import.meta.url)) {
  main(process.argv.slice(2)).catch((e) => {
    console.error(`node-pin: ${e.message}`)
    process.exit(1)
  })
}
