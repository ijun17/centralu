import { useEffect, useRef } from 'react'
import type { ToolStatus } from '@cc/protocol/client'
import { useStore } from '../../store/store.js'
import { usePlatform } from '../../app/PlatformProvider.jsx'
import { useLoad } from '../../app/useLoad.js'
import { LoadFailed } from '../../components/LoadFailed.jsx'
import { Surface } from '../../components/Surface.jsx'
import { ToolSetupLine } from '../tools/ToolSetupLine.jsx'
import { offersMore, setsUpHere, setupStates } from '../tools/setupLine.js'
import { useLiveTools, useReloadOnReconnect } from '../tools/useToolSetup.js'
import { Button } from '../../components/Button.jsx'

export function Intro() {
  const platform = usePlatform()
  const completeIntro = useStore((s) => s.completeIntro)
  const detected = useLoad<ToolStatus[]>(() => platform.agents.detect(), [platform])
  const tools = useLiveTools(detected.data ?? null)
  useReloadOnReconnect(detected.reload)
  const detect = detected.reload
  const states = useStore((s) => setupStates(s.toolSetups))
  const read = useRef(states)
  useEffect(() => {
    if (read.current === states) return
    read.current = states
    void detect()
  }, [states, detect])

  const ready = (t: ToolStatus) => t.installed && t.loggedIn
  const anyReady = (tools ?? []).some(ready)
  const cards = tools ?? []

  return (
    <div className="flex flex-1 items-center justify-center px-8" data-testid="intro">
      <div className="w-full max-w-xl">
        <h1 className="text-display font-medium tracking-tight text-ink" data-testid="intro-role">
          Meet your <span className="text-ink">Assistant</span>.
        </h1>
        <p className="mt-2 text-md leading-body text-ink-muted">
          It watches every session and answers whatever you ask about Centralu.
        </p>
        <p className="mt-5 text-sm text-ink-faint">Run it on:</p>

        <div className="mt-2 grid grid-cols-2 gap-3">
          {cards.map((t) => {
            const ok = ready(t)
            const managed = setsUpHere(t.setup, false)
            const pick = () => void completeIntro(t.name)
            const setupLine = (shown: boolean, className: string, more = false) => (
              <ToolSetupLine
                status={t}
                label={t.label}
                login={t.login}
                shown={shown}
                more={more}
                terminal={{ login: (label, command) => `${label}: run ${command} in a terminal`, missing: (label) => `${label} is not installed` }}
                redetect={() => void detect()}
                testId={`intro-card-${t.name}-setup`}
                className={`${className} text-xs leading-body text-ink-muted`}
              />
            )
            if (ok && offersMore(t.setup, false)) {
              return (
                <Surface key={t.name} data-testid={`intro-card-${t.name}`} className="transition-colors hover:border-line-strong">
                  <button type="button" className="block w-full px-4 pt-4 text-left" onClick={pick} data-testid={`intro-card-${t.name}-run`}>
                    <span className="block text-md font-medium text-ink">{t.label}</span>
                    <span className="readout mt-1 block text-xs text-ink-faint">{t.detail}</span>
                  </button>
                  {setupLine(true, 'px-4 pt-1.5 pb-4', true)}
                </Surface>
              )
            }
            return (
              <Surface
                as={managed ? 'div' : 'button'}
                key={t.name}
                data-testid={`intro-card-${t.name}`}
                {...(managed
                  ? ok
                    ? { role: 'button', tabIndex: 0, onClick: pick, onKeyDown: (e: React.KeyboardEvent) => {
                        if (e.target !== e.currentTarget) return
                        if (e.key === ' ') e.preventDefault()
                        if (e.key === 'Enter') pick()
                      },
                      onKeyUp: (e: React.KeyboardEvent) => e.target === e.currentTarget && e.key === ' ' && pick() }
                    : {}
                  : { disabled: !ok, onClick: pick })}
                dim={!ok && !(managed && t.installed)}
                className={`px-4 py-4 text-left transition-colors ${
                  ok ? 'hover:border-line-strong' : managed ? 'cursor-default' : 'cursor-not-allowed opacity-40'
                }`}
              >
                <span className={`block text-md font-medium text-ink ${managed ? `transition-opacity duration-150 ${t.installed ? '' : 'opacity-40'}` : ''}`}>{t.label}</span>
                {managed ? (
                  <>
                    {ok && <span className="readout cc-setup-swap mt-1 block text-xs text-ink-faint">{t.detail}</span>}
                    {setupLine(!ok, 'mt-1.5')}
                  </>
                ) : ok ? (
                  <span className="readout mt-1 block text-xs text-ink-faint">{t.detail}</span>
                ) : (
                  <>
                    <span className="mt-1 block text-sm text-ink-muted" data-testid={`intro-card-${t.name}-status`}>
                      Not connected
                    </span>
                    <code className="mt-1.5 block truncate rounded-md bg-surface-side px-1.5 py-1 font-mono text-2xs text-ink-faint">
                      {t.installed ? t.login : t.install}
                    </code>
                  </>
                )}
              </Surface>
            )
          })}
        </div>

        <p className="mt-2 text-xs text-ink-faint">You can change this later in Settings.</p>

        {tools === null && detected.error === null ? (
          <p className="mt-4 text-xs text-ink-faint">Looking for Claude Code, Codex and other coding agents…</p>
        ) : (
          <>
            {detected.error !== null && (
              <LoadFailed what="which tools are installed" error={detected.error} className="mt-4" testId="intro-detect-failed" />
            )}
            {tools !== null && !anyReady && (
              <p className="mt-4 text-xs leading-body text-ink-muted" data-testid="intro-blocked">
                No tool is ready yet — run a command above in your terminal, then check again.
              </p>
            )}
            <Button variant="ghost" size="sm" className="mt-1.5 -ml-2" onClick={() => void detect()} data-testid="redetect">
              Check again
            </Button>
          </>
        )}
      </div>
    </div>
  )
}
