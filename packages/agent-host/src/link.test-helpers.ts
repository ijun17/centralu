import { mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { symlink } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { it, type TestContext } from 'vitest'

function probe(): boolean {
  if (process.platform !== 'win32') return true
  const dir = mkdtempSync(join(tmpdir(), 'cc-symlink-probe-'))
  try {
    writeFileSync(join(dir, 'f'), '')
    symlinkSync(join(dir, 'f'), join(dir, 'l'), 'file')
    return true
  } catch {
    return false
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
}

export const canSymlink = probe()

export const SYMLINK_SKIP_REASON = 'needs symlink rights on Windows (administrator or Developer Mode)'

function junctionTarget(target: string, path: string): string {
  return resolve(dirname(path), target)
}

export function linkDir(target: string, path: string): void {
  if (!canSymlink) symlinkSync(junctionTarget(target, path), path, 'junction')
  else symlinkSync(target, path, 'dir')
}

export async function linkDirAsync(target: string, path: string): Promise<void> {
  if (!canSymlink) await symlink(junctionTarget(target, path), path, 'junction')
  else await symlink(target, path, 'dir')
}

export function linkFile(target: string, path: string): void {
  symlinkSync(target, path, 'file')
}

type TestFn = (ctx: TestContext) => void | Promise<void>

export function itSymlink(name: string, fn: TestFn, timeout?: number): void {
  it(name, (ctx) => {
    if (!canSymlink) return ctx.skip(SYMLINK_SKIP_REASON)
    return fn(ctx)
  }, timeout)
}

itSymlink.skipIf = (skip: boolean) => (name: string, fn: TestFn, timeout?: number): void => {
  if (skip) it.skip(name, fn, timeout)
  else itSymlink(name, fn, timeout)
}
