import { z } from 'zod'
import { RelaunchCheck, SessionId } from '../../entities.js'
import { HostHandover } from '../../host-logon.js'
import { MachineId, RemoteShell } from '../../machines.js'
import { HostMailParams, HubOffer, LinkedAppCallParams, LinkedAppCancelParams, LinkedAppNoticeParams, LinkedAppsParams, LinkedApproveParams, MailMoveParams, MailRowsParams } from '../../machines-hub.js'

/** Params of the `host` methods, parsed by the host (docs/protocol.md §3). Results: ./host.results.ts */
export const hostParams = {
  /**
   * `force`: look now (Check now) rather than answer what is known (no network). Never rejects for a network failure: a
   * check that can break the screen it decorates is worse than none, so the failure comes back in `error`.
   */
  'updates.status': z.object({ force: z.boolean().default(false) }),
  /** Held by the host, which owns the timer it governs */
  'updates.setAuto': z.object({ enabled: z.boolean() }),
  /**
   * Held by the host, which installs. On with a newer version known starts the install at once; the window applies it
   * once nothing is busy (docs/agent-host/lifecycle/updates.md).
   */
  'updates.setAutoApply': z.object({ enabled: z.boolean() }),
  /**
   * Asked only by the person or by `autoApply`. Answers once the install has started: `npm i -g` routinely outruns the
   * 30 s RPC deadline. Progress comes as `update_status`.
   */
  'updates.apply': z.object({}),
  /** The first ready window gets a ticket, judged from `relaunch` (null: it cannot) when sent (`applyVerdict`); null otherwise */
  'updates.answerApply': z.object({
    requestId: z.string(),
    ready: z.boolean(),
    reason: z.string().optional(),
    version: z.string().optional(),
    relaunch: RelaunchCheck.nullable().optional(),
    windowVersion: z.string().optional(),
  }),
  /**
   * `started` right before the relaunch, then `error`, or neither once the shell accepted it. The window may close before
   * that last report: the host reads its connection ending as the relaunch only after `started`.
   */
  'updates.reportApply': z.object({
    requestId: z.string(),
    ticket: z.string(),
    started: z.boolean().optional(),
    error: z.string().optional(),
  }),
  /**
   * Written to the host's log (stderr), since the window's console is lost on a reload. Fields are cut and lines limited,
   * so a crash that repeats does not flood the log.
   */
  'ui.reportCrash': z.object({
    message: z.string().max(20_000),
    stack: z.string().max(20_000).default(''),
    componentStack: z.string().max(20_000).default(''),
    /** The build the window runs, to tell windows of a mixed host swap apart */
    version: z.string().max(100).optional(),
  }),
  /**
   * The window's counts for the memory probe (#2792, docs/agent-host/host-process.md "Memory probe"), written to a file
   * outside the data folder while the probe is on. Named whole numbers only, so no line can carry text, an id or a path.
   * Without `counts` the window only asks whether the probe is on.
   */
  'ui.reportMemory': z.object({
    counts: z
      .record(z.string().regex(/^[a-zA-Z][a-zA-Z0-9.]{0,39}$/), z.number().int().nonnegative().max(1e12))
      .refine((c) => Object.keys(c).length <= 80, 'at most 80 counts')
      .optional(),
  }),
  /** Read on every (re)connect: a missed `host_request` event is not sent again */
  'requests.list': z.object({}),
  /**
   * Only from a window holding the token; the limited credential is refused. `ok: false`: no longer waiting (answered in
   * another window, withdrawn by its program, or past its time).
   */
  'requests.answer': z.object({ requestId: z.string().min(1).max(100), decision: z.enum(['allow', 'deny']) }),
  /**
   * The hub's own, never forwarded (docs/protocol.md §6). Adding a machine is the consent to reach it: the person can
   * already ssh there. The link uses their `ssh` and keys (`BatchMode`) and expects `centralu serve` there.
   */
  'machines.list': z.object({}),
  'machines.add': z.object({
    name: z.string().min(1).max(64),
    sshTarget: z.string().min(1).max(255),
    shell: RemoteShell.default('posix'),
    wslDistro: z.string().max(64).nullable().optional(),
    command: z.string().max(1024).nullable().optional(),
    /** Used there in place of `~/.centralu`: a temporary one, for trying updates */
    dataDir: z.string().max(255).nullable().optional(),
  }),
  /**
   * `~/.ssh/config` and its `Include`s, read by the host (never the window), each alias resolved by `ssh -G`; pattern-only
   * entries and `Match` blocks are left out. Nothing is connected to and no key file is opened.
   */
  'machines.sshHosts': z.object({}),
  /**
   * One BatchMode ssh, never a password or host-key prompt: a Unix shell, or Windows with its shell and WSL distros. An
   * unreachable target answers `reachable: false` with ssh's reason. Nothing there is changed.
   */
  'machines.probe': z.object({ sshTarget: z.string().min(1).max(255) }),
  /** Nothing on the machine changes */
  'machines.remove': z.object({ machineId: MachineId }),
  /**
   * Tries now instead of after the backoff; the machine then stays connected until `machines.disconnect` or the hub
   * stops. With Auto reconnect off, the only way to try again after a drop.
   */
  'machines.reconnect': z.object({ machineId: MachineId }),
  /** Tries none until the person connects or the hub restarts. Stays linked; its sessions keep running there */
  'machines.disconnect': z.object({ machineId: MachineId }),
  /** Runs `centralu serve --revoke <id>` there over ssh. Never the hub's own, which is made again at each link */
  'machines.revokeCredential': z.object({ machineId: MachineId, credentialId: z.string().regex(/^[0-9a-f]{8}$/) }),
  /** Off while connected leaves the link up; on while the link is away tries now */
  'machines.setAutoReconnect': z.object({ machineId: MachineId, autoReconnect: z.boolean() }),
  /** Connects across two versions the person declined to align (docs/plans/remote-hub.md §4), for that pair; refused when the protocols differ */
  'machines.acceptVersions': z.object({ machineId: MachineId }),
  /**
   * docs/plans/remote-hub.md §10.2, §10.3. A host running there is not touched; its next start runs the new version.
   * Refused by a development hub (not on npm) and for a machine with a command of its own. Answers when done or refused
   */
  'machines.install': z.object({ machineId: MachineId }),
  /**
   * docs/plans/remote-hub.md §10.5: no keeper there loses a turn in progress; no hello from the new version in 30 s puts the old one
   * back, failing with its log. Progress: `machine_status` `operation`; `when`: docs/rpc/machines.md. Refused like `machines.install`
   */
  'machines.update': z.object({ machineId: MachineId, when: z.enum(['idle', 'now']).optional() }),
  /** The update fails saying so; nothing was switched */
  'machines.cancelUpdate': z.object({ machineId: MachineId }),
  /** One step only: `previous` is cleared, since a store migrated twice may not read on the older build */
  'machines.rollback': z.object({ machineId: MachineId }),
  /** Removes `<data>/remote/`; the machine's data and its own npm install stay, and it stays linked */
  'machines.uninstall': z.object({ machineId: MachineId }),
  /**
   * Without `on`, reads (docs/plans/remote-hub.md §10.4: per machine, off by default). The Centralu there writes the entry: a systemd
   * user unit with lingering on Linux, a scheduled task at sign-in on Windows and WSL; a running host is left as it is. Refused where
   * it predates this or offers none (macOS)
   */
  'machines.autostart': z.object({ machineId: MachineId, on: z.boolean().optional() }),
  /** For the "Update <machine>" prompt. Null when the machine cannot say (unreachable, other protocol, older) */
  'machines.activity': z.object({ machineId: MachineId }),
  /** The person's say, read by the machine at each start; no boundary against the hub (docs/rpc/machines.md) */
  'machines.hubAuto': z.object({ machineId: MachineId, allowed: z.boolean().optional() }),
  /** What would stop if this host stopped now (the `hostBusy` rule); for a hub's `machines.activity` */
  'host.activity': z.object({}),
  /**
   * What a hub's Assistant reads (docs/plans/remote-hub.md §12), asked by the hub directly, never routed: not this host's
   * Assistant. A read is capped at 200 lines, a search at 50 hits
   */
  'host.sessions': z.object({}),
  'host.readSession': z.object({
    sessionId: SessionId,
    limit: z.number().int().positive().optional(),
    /** A `seq` `host.recall` gave: reads around it rather than the end */
    around: z.number().int().optional(),
    /** Tool calls: left out, one line each, or in full */
    toolLines: z.enum(['none', 'titles', 'full']).optional(),
    /** The lines' total; 12,000 by default */
    maxChars: z.number().int().min(2000).max(40_000).optional(),
    /** A budget note's read: the lines older than this seq, back from it */
    before: z.number().int().optional(),
    /** A budget note's read: the lines from this seq on */
    from: z.number().int().optional(),
  }),
  'host.recall': z.object({ query: z.string(), limit: z.number().int().positive().optional() }),
  /**
   * docs/rpc/machines.md: read by the hub before its start_agent card; `fromHub` reads the switch again
   */
  'host.hubAuto': z.object({}),
  /** Restricts what the person allows; no boundary against the hub, which holds this host's token and could ask `auto` outright */
  'host.setHubAuto': z.object({ allowed: z.boolean() }),
  /** docs/rpc/window.md; never the values */
  // `nonce`: each entry then carries a `check` of it, so the hub tells its own credential from one that reuses its id
  'host.credentials': z.object({ nonce: z.string().min(8).max(64).optional() }),
  /**
   * Stops as a signal would, for `centralu serve --stop`: on Windows a launcher can only be killed, which skips the
   * shutdown. Answers first. Refused under the app's keeper, which would only start it again. `ifIdle` and `forUpdate`:
   * docs/rpc/window.md, docs/agent-host/lifecycle/continue-after-update.md
   */
  'host.stop': z.object({ ifIdle: z.boolean().optional(), forUpdate: z.boolean().optional() }),
  /** What a `serve` in the person's Windows sign-in says about taking over; said in hellos and `host_handover`. Null clears it */
  'host.handover': z.object({ handover: HostHandover.nullable() }),
  /**
   * Told by the window where the host cannot hear the system end: on Windows the desktop window runs `centralu serve
   * --window` and cannot write to a host it did not start. `cancelled`: the announced end was called off
   */
  'host.systemEnding': z.object({ cancelled: z.boolean().optional() }),
  /**
   * A local dev browser tab's pairing (docs/security-boundaries/dev-browser-tabs.md): `host.devTabCode` gives this socket a
   * code the host chose, `host.trustDevTab` raises the person's card showing it and answers with the tab's key
   */
  'host.devTabCode': z.object({}),
  'host.trustDevTab': z.object({ code: z.string().regex(/^[A-Z0-9]{3}-[A-Z0-9]{3}$/) }),
  /** The window's list of trusted dev browser tabs, and taking one back */
  'host.devTabs': z.object({}),
  'host.revokeDevTab': z.object({ id: z.string().regex(/^[0-9a-f]{8}$/) }),
  /**
   * docs/plans/remote-hub.md §12.7: sent at every connect and when its switch changes. This host calls that hub back only
   * on the connection the offer came in on, and shows it "not reachable" once that is gone.
   */
  'host.hubOffer': HubOffer,
  /** docs/plans/linked-mail.md §6: only on a connection a hub offered on, from that hub's addresses; never routed */
  'host.mail': HostMailParams,
  'host.mailRows': MailRowsParams,
  /** A handoff on the hub moved the tasks its session gave here to another of its sessions */
  'host.mailMove': MailMoveParams,
  /** docs/plans/remote-hub.md §13. Only on a connection a hub offered apps on; never routed */
  'host.apps': LinkedAppsParams,
  'host.appCall': LinkedAppCallParams,
  'host.appCancel': LinkedAppCancelParams,
  'host.appNotice': LinkedAppNoticeParams,
  'host.approveAppCall': LinkedApproveParams,
} as const
