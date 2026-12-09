# Handing apps over: versions

Plan section E, the local half (decision 9): an app outside git keeps versions to go back to.
Centralu no longer imports apps, nor reviews the ones an earlier build imported: an app comes with
its project, or the person puts its folder in place, and a user-folder app is trusted because the
person put it there ([security-boundaries/imported-apps.md](../security-boundaries/imported-apps.md)).
Sharing through a team server is the next plan. Code: `apps/external/handover.ts`, `versions.ts`;
UI `features/app-share/`.

The staging folder an earlier build's import used (`app-staging/` in the data folder) is removed when
the host starts.

## Versions (E-1)

A **project app** is versioned by git: the Versions panel beside its pinned view lists the recent
commits that touched `.centralu/apps/<id>` (read by the host core with `git log -- <folder>`;
`repo: false` outside a repository). It is read-only; going back is done with git.

A **root app** in a repository is versioned by git the same way, over the whole repository (its folder
is the project). Outside a repository it keeps copies like a user-folder app, under
`<data folder>/app-versions/<project id>/<id>/` (#1141). Its folder is the person's whole project,
so a restore writes the version's files back and **deletes nothing** the version lacks, and it is
refused when the copy of the current files it takes first cannot be made (over 64 MiB, a disk error).

A **user-folder app** has no git, so the host keeps copies. Each time the
app starts on code it has not kept yet, its folder is copied to
`<data folder>/app-versions/_user/<id>/`; the five newest stay. The copy covers exactly what the
folder fingerprint covers (one walk, `walkCode`: no dot-names, no `__MACOSX`, no `node_modules`,
16 levels), so a version's
fingerprint is the code stamp the list already carries, and the panel marks the version equal to
the code on disk as **current**. The same code starting again (after idling or a crash) adds
nothing.

"Restore previous version" (the version just before the current one), or Restore on any row,
asks once, then `apps.restoreVersion`: the current files are kept as a version first, so a restore
can be undone; the chosen version is written back (code files it does not hold are removed;
dot-names and `node_modules` are left alone, and so is anything deeper than the version looked: a
version an older build kept walked 8 levels, `Snapshot.depth`; large files get their times back so the
fingerprint matches); the failure count is cleared; and the app restarts on the restored code
through the same path as an edit of its folder, after its calls in progress, so open views reopen on
it ([views.md](views.md#keeping-open-views-current-centralu-extension)). Project apps are refused.
