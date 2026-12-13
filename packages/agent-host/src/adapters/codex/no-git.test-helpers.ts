import type { SandboxGit } from './sandbox.js'

export const NO_GIT: SandboxGit = async () => {
  throw new Error('not a git repository')
}
