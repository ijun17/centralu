# Another project's apps, on demand (#371 part A)

Decision 4 keeps a session to its own project's apps. The owner's decision for #371 (2026-10-05)
lets a session reach further only while it needs to: `app find` lists an app it could use beside its own, and the first
`app find {app}` or `app call` on it attaches it, so another project's tools cost no context when they are not in use.
There is no attach or detach step for the agent: the `app` tool reaches every app the session can use, the same way
([attaching.md](attaching.md#apps-through-one-centralu-tool-2231)). Code: `sessions/app-access.ts`, the hub's
`OnDemandApps` port in `session-apps.ts`, the `app` tool in `tools/app-tool.ts`.

**What can be attached**, decided when the session asks and again every time the hub counts the
session's apps (and so at every call):

| App | When | Asks the person |
|---|---|---|
| A linked machine's shared app (#1938, below) | Its machine lists it for this session: shared there, or its project's root app, of a trusted project | Every time, in the calling session: the project's card naming the machine (Allow once, Deny); nothing is kept. "Once" lasts for that attachment; a denial is not remembered |
| Another project's inner app on this computer | Never, shared or not: it is that project's (`app find` does not list it, and a call to it is refused with the `mail send` that gives the work to one of that project's sessions) | — |
| User-folder app | Not `invalid`, `unconfirmed` or `failed` | Never: the person put it in their own folder to use across projects |
| Another project's root app (#1141) | Its project is trusted (an untrusted project's apps are never attached, under any preset, `auto` included), and it is not `invalid` or `failed`. Found as `<project>/<id>`, and attached by its bare id too when one project's root app has it | Never, as a user-folder app: it took that app's place. It has no share switch: its project's trust decides (owner), and the trust card lists the project's apps ([trust-lifecycle-calls.md](trust-lifecycle-calls.md#trust)) |
| This project's own app | Already attached by decision 4 | — |

A session in an **untrusted** project attaches nothing: its repository's text could be the one
asking, and an untrusted project runs none of its own apps either. A session with no project attaches nothing either,
except the Assistant (#1205, below).

**The Assistant** (#1205) is given the user-folder apps and attaches the root apps of trusted
projects here, the one it needs when it needs it, under the same name book (`<id>`, a name once
seen stays with its app). Nothing else: a project's inner app, shared or not, is that project's
(`app find` does not list it, and a call to it is refused with the `mail send` that gives the work to one of that
project's sessions), and no card is asked, as for any root app. The attachment is kept per session like any other, so it
lasts across restarts; nothing restarts on any CLI (#2231). `apps.reach` answers `reachable` for a root app it could
attach and has not: its agent reaches it with nothing for the person to do; and `untrusted` for one it attached whose
project has lost trust since (so for a project session's too), since trusting the project again is the fix.
An Assistant that had root apps given to it by #1141 reads, once, before its first turn under #1205, that they are
reached on demand and how to find them (`rootAppsNotice`, [tool-cost.md](../tool-cost.md) §12). A user-folder app the
Assistant had seen, when its folder becomes a project in place (#1141), stays attached to it as an attachment of its
own, under the name it called it by (`UserAppAdoptionRecords.carry`).

**Sharing** is the person's choice, per project app: "Share with other projects" in Settings → Apps,
or the Share button in the app's header (`apps.setShared`). It lets the sessions of a hub this computer is linked to
attach the app (a machine lists its shared and root apps, `links/apps-across.ts`); this computer's other projects do not
attach another project's inner app, shared or not. It is kept in the store's settings table
(`app_shared:<project>/<app>`, absent means off) and reported in the app list (`shared: true`).
Turning it off detaches the app from every hub session that attached it.

**Attaching, per agent** (#2231): the same on every CLI, ACP agents included. The `app` tool counts the session's apps
at each call, so an app reached is callable on the next call, the same turn included, and one taken away is refused at
once; the session's tool list does not change and nothing restarts.

**Names.** The app attaches as `<id>`, or `<id>-2` (and so on) when that name is taken in
the session, for instance by its own project's app of the same id, or was ever given to another app
of the session, one gone for the moment included (#1141, the session's book `session_app_names`,
`SessionAppsHub.claimAttachName`). The name is written in that book, so it stays with the app for the
session's life, and reaching it again after it was taken away gives it the same name; an app that later
appears in the session's own project with the same id gets a name of its own (`<id>-<project>`). The book keeps
server names (`app-<id>`), and `app` takes either form.

**Where it runs and what is recorded.** Nothing about the app changes: it runs where it lives, with
its own folder as working directory and its own data folder, one instance per (project, app) shared
with its own project's sessions ([trust-lifecycle-calls.md](trust-lifecycle-calls.md#lifecycle)). Calls go through `ExternalApps.call` with caller `session`
and the calling session's id ([trust-lifecycle-calls.md](trust-lifecycle-calls.md#one-call-path)), so the owner's Runs panel lists them under the calling session's
name, and approval follows the calling session's preset (decision 5).

**How long.** Until the session is deleted. The list is kept per session in
the store's settings table (`session_apps:<session>`), so it survives the host restarting and the
session resuming. It is checked again on every count: sharing turned off, either project untrusted, or the app
becoming unusable takes it away at once, on every CLI. An attachment an earlier build kept under a remembered "always"
for a pair of this computer's projects is not read.

**On another machine** (#1938, [plans/remote-hub.md](../plans/remote-hub.md) §13). On a hub, `app find` also lists
what each connected machine lets this session attach, as `<machine>/<project>/<app>`, and names a machine it could not
ask. `app find {app}` and `app call` take that name (or `<project>/<app>` when the project name is unique), with the
project's card naming the machine; "always" is read as once, as for a session started in another machine's project. The
record keeps the app under the machine's qualified project id. Calls are forwarded to the app's machine and recorded
there under the hub's session; a machine that is away is answered as away, never by a copy here. An agent a hub session
started on a machine is given its parent project's apps on the hub, each under the name its checkout's copy has there,
and none of those copies runs for it: an app the hub does not offer it now answers why
([plans/remote-hub.md](../plans/remote-hub.md) §13.5).
