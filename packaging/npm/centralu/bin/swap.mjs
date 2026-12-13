import { existsSync, renameSync, rmSync } from 'node:fs'

export function swapInto(target, fill, now = Date.now()) {
  const staging = `${target}.new`
  const aside = `${target}.old-${now}`
  rmSync(staging, { recursive: true, force: true })
  try {
    fill(staging)
  } catch (e) {
    rmSync(staging, { recursive: true, force: true })
    throw e
  }
  const replaced = existsSync(target)
  if (replaced) renameSync(target, aside)
  try {
    renameSync(staging, target)
  } catch (e) {
    if (replaced) renameSync(aside, target)
    rmSync(staging, { recursive: true, force: true })
    throw e
  }
  if (!replaced) return { replaced, leftAt: null }
  try {
    rmSync(aside, { recursive: true, force: true })
    return { replaced, leftAt: null }
  } catch {
    return { replaced, leftAt: aside }
  }
}
