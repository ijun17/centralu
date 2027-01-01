import { useEffect, useRef, useState } from 'react'
import { APP_VERSION, applyOffer, installedUpdate, type ApplyOffer, type RelaunchCheck, type UpdateStatus } from '@cc/protocol/client'
import { useStore } from '../../store/store.js'
import { useWhileVisible } from '../../app/useWhileVisible.js'
import { trackTyping, typedWithin, TYPING_QUIET_MS } from '../../app/typing.js'

export type AutoApplyInput = {
  update: UpdateStatus | null
  windowVersion: string
  relaunch: RelaunchCheck | null | undefined
  busy: boolean | null
  typing: boolean
  tried: boolean
}

export function autoApplyDecision(i: AutoApplyInput): { apply: boolean; waitingFor?: string } {
  const u = i.update
  if (!u?.autoApply || u.phase !== 'restart_required' || i.tried) return { apply: false }
  if (applyOffer(u, i.windowVersion, i.relaunch).kind !== 'apply') return { apply: false }
  if (i.relaunch?.restartsHost && !i.relaunch.idleReported) return { apply: false }
  if (i.busy !== false) return { apply: false, waitingFor: 'something is running' }
  if (i.typing) return { apply: false, waitingFor: 'you are typing' }
  return { apply: true }
}

export function applyWords(relaunch: RelaunchCheck | null | undefined): { applying: string; hint: string; more: string } {
  const waits = 'applied once no session is working or waiting for you, no terminal or command is running, and you are not typing.'
  if (!relaunch?.restartsHost) {
    return {
      applying: 'Restarting Centralu applies it.',
      hint: 'Checks for and installs a newer version; restarting Centralu applies it.',
      more: 'A newer version is installed as soon as it is found, and is used once Centralu restarts.',
    }
  }
  const applying = 'Applying it relaunches the window; running turns go on once the agent host is back, and open terminals and commands start again.'
  if (relaunch.idleReported) {
    return {
      applying,
      hint: 'Checks, installs and applies a newer version once nothing is busy.',
      more: `A newer version is installed as soon as it is found, and ${waits} Applying relaunches the window and restarts the agent host; conversations pick up where they were.`,
    }
  }
  return {
    applying,
    hint: 'Checks for and installs a newer version; you apply it with the Update button.',
    more: 'A newer version is installed as soon as it is found. This window cannot tell when nothing is running, so it is applied when you press Update.',
  }
}

export function useRelaunchCheck(): RelaunchCheck | null | undefined {
  const relaunch = useStore((s) => s.platform?.relaunch)
  const phase = useStore((s) => s.update?.phase)
  const [check, setCheck] = useState<RelaunchCheck | null>(null)
  const waits = useStore((s) => installedUpdate(s.update, APP_VERSION, check)?.phase === 'restart_required')
  useEffect(() => {
    if (!relaunch) setCheck(null)
  }, [relaunch])
  const checking = useRef<(() => boolean) | null>(null)
  useWhileVisible(
    async (live) => {
      if (!relaunch || checking.current?.() || document.hidden) return
      checking.current = live
      try {
        const c = await relaunch.check()
        if (live()) setCheck(c)
      } catch (e) {
        if (live()) setCheck({ ready: false, reason: String(e) })
      } finally {
        if (checking.current === live) checking.current = null
      }
    },
    waits ? RECHECK_MS : null,
    { immediate: true, onReturn: 'always', onFocus: true, enabled: !!relaunch },
    [relaunch, phase],
  )
  return relaunch ? check : undefined
}

export function useUpdateCheckWhileOpen(): void {
  const open = useStore((s) => s.settingsOpen)
  useEffect(() => {
    if (!open) return
    const store = useStore.getState()
    const update = store.update
    if (!update?.auto) return
    const phase = update.phase
    if (phase === 'checking' || phase === 'updating' || phase === 'waiting_for_npm' || phase === 'restart_required') return
    void store.checkUpdate(true)
  }, [open])
}

function useUpdateCheckOnFocus(): void {
  const lastAttempt = useRef<number | null>(null)
  useEffect(() => {
    const read = () => {
      const { update, checkUpdate } = useStore.getState()
      if (document.hidden || !update?.auto || (update.phase !== 'idle' && update.phase !== 'failed')) return
      const now = Date.now()
      const last = Math.max(update.checkedAt ?? -Infinity, lastAttempt.current ?? -Infinity)
      if (now - last <= 60 * 60 * 1000) return
      lastAttempt.current = now
      void checkUpdate(true)
    }
    window.addEventListener('focus', read)
    document.addEventListener('visibilitychange', read)
    return () => {
      window.removeEventListener('focus', read)
      document.removeEventListener('visibilitychange', read)
    }
  }, [])
}

const RECHECK_MS = 5_000

export type InstalledUpdate = { update: UpdateStatus | null; relaunch: RelaunchCheck | null | undefined; waiting: string | null }

export function useAutoApplyUpdate(): InstalledUpdate {
  useUpdateCheckOnFocus()
  const reportedUpdate = useStore((s) => s.update)
  const relaunchPort = useStore((s) => s.platform?.relaunch)
  const applyUpdateNow = useStore((s) => s.applyUpdateNow)
  const relaunch = useRelaunchCheck()
  const update = installedUpdate(reportedUpdate, APP_VERSION, relaunch)
  const [busy, setBusy] = useState<boolean | null>(null)
  const [, setTick] = useState(0)
  const [tried, setTried] = useState(false)
  const pending = !!update?.autoApply && update.phase === 'restart_required'

  useEffect(() => trackTyping(), [])
  useEffect(() => {
    if (!relaunchPort || !pending) return
    return relaunchPort.watchBusy(setBusy)
  }, [relaunchPort, pending])
  useEffect(() => {
    if (!pending) return
    const t = setInterval(() => setTick((n) => n + 1), RECHECK_MS)
    return () => clearInterval(t)
  }, [pending])

  const decision = autoApplyDecision({
    update,
    windowVersion: APP_VERSION,
    relaunch,
    busy,
    typing: typedWithin(TYPING_QUIET_MS),
    tried,
  })
  useEffect(() => {
    if (!decision.apply) return
    setTried(true)
    void applyUpdateNow()
  }, [decision.apply, applyUpdateNow])
  return { update, relaunch, waiting: pending ? (decision.waitingFor ?? null) : null }
}

export function updateStateText(u: UpdateStatus | null, offer: ApplyOffer | null): string {
  if (!u) return 'Not checked yet'
  if (u.phase === 'checking') return 'Checking…'
  if (u.phase === 'updating') return `Installing ${u.latest ?? 'the new version'}…${u.error ? ` ${u.error}` : ''}`
  if (u.phase === 'waiting_for_npm') return u.error ?? `Waiting for npm to serve ${u.latest ?? 'the new version'}…`
  if (u.phase === 'restart_required') {
    const notice = u.error ? ` ${u.error}` : ''
    const v = u.latest ?? 'the new version'
    if (offer?.kind === 'current') return `This window runs ${v}. The agent host switches to it from the bar above.${notice}`
    if (offer?.kind === 'apply') return `Installed ${v}. Apply it to relaunch into it.${notice}`
    return `Installed ${v}. Restart Centralu to use it.${notice}`
  }
  if (u.phase === 'failed') return `Update failed: ${u.error ?? 'unknown reason'}`
  if (u.newer && u.latest) return `${u.latest} is available`
  if (u.error) return u.error
  if (u.latest) return 'Up to date'
  return 'Not checked yet'
}
