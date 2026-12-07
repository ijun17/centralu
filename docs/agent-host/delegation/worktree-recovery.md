# Worktree recovery snapshots

Capture ended with #2682, which removed an agent's deletion of its worktree child (#608): `sessions` archive of a
worktree child archives it as any session (`TrashFlow.archive`), its worktree and branch stay where they are, and
nothing is captured. Snapshots an earlier build captured are kept and purged as before.

**Where they are.** `<data>/worktree-recovery/<session id>/<snapshot id>/` (`worktreeRecoveryDir`), under the
archived session's id; an older build also named the snapshot in the archive record's `recovery` field, which no build
reads now. `0.patch` holds the
root's working changes from HEAD, `0.staged.patch` its staged changes, `0.bundle` a self-contained bundle of HEAD
and the stored branch when they had commits the trunk lacked, and `snapshot.json` the tip, repository map and
exported refs; initialized submodules use the following numbers, recursively. No build reads the files back:
restoring is by hand, from the patches and bundles. Archive byte totals include them (`worktreeRecoveryBytes`).

**Purge.** Deleting for good, including delete all archived sessions, removes the entire session recovery directory
only after the rows are gone (#647): the directory is first moved aside, which fails where removal would and
leaves the archive entry retryable, then deleted once the database step succeeds, or moved back when that step
fails. A folder that cannot be moved back is logged and left aside under `<session id>.purging-<random>`; at
startup such folders go back under their session's name while the entry is still in the archive, and are deleted
once it is gone, so a crash at any point of a purge is repaired. Purge waits for that repair; a folder that cannot
be repaired (held open on Windows) is logged and retried at the next start, and the others go on. No automatic
archive expiry is implemented; expiry must use `purgeSession` if added.
