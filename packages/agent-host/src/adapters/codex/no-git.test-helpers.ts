import type { SandboxGit } from './sandbox.js'

/** The git a test's Codex is handed where no repository matters: it finds none, so no git folder is made writable */
export const NO_GIT: SandboxGit = async () => {
  throw new Error('not a git repository')
}
