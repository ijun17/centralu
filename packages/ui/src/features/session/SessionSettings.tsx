import { useCallback, useEffect, useEffectEvent, useMemo, useState, type ReactNode } from 'react'
import { Menu } from '../../components/Menu.jsx'
import { ChevronIcon } from '../../components/icons.jsx'
import { NameAndNote } from '../../components/NameAndNote.jsx'
import {
  autoCompactOf,
  listedModel,
  PermissionPreset,
  PRESET_WORDS,
  type AdapterCapabilities,
  type ModelOption,
  type ToolName,
} from '@cc/protocol/client'
import { usePlatform } from '../../app/PlatformProvider.jsx'
import { useLoad } from '../../app/useLoad.js'
import { useStore } from '../../store/store.js'
import { useToolMeta } from '../../store/selectors.js'

const PRESETS = PermissionPreset.options.map((value) => ({ value, ...PRESET_WORDS[value] }))

export function useModels(
  tool: ToolName,
  live: boolean,
  machine: string | null = null,
  agentVersion: string | null = null,
): { models: ModelOption[]; reason?: string; loading: boolean; reload: () => Promise<void> } {
  const platform = usePlatform()

  const read = useLoad(() => platform.agents.models({ tool, machine }), [platform, tool, machine], [live, agentVersion])
  const shown = useMemo(() => {
    if (read.error !== null) return { models: read.data?.models ?? [], reason: read.error }
    if (!read.data) return NO_MODELS
    return { models: read.data.models, reason: read.data.supported ? undefined : read.data.reason }
  }, [read.data, read.error])
  return { ...shown, loading: read.loading, reload: read.reload }
}

const NO_MODELS: { models: ModelOption[]; reason?: string } = { models: [] }

const NO_LEVELS: string[] = []

function useCapabilities(tool: ToolName, machine: string | null): AdapterCapabilities | undefined {
  const platform = usePlatform()
  return useLoad(() => platform.agents.capabilities({ tool, machine }), [platform, tool, machine]).data
}

function MenuRow({
  label,
  hint,
  selected,
  onPick,
  testId,
  title,
  disabled = false,
}: {
  label: string
  hint?: string
  selected: boolean
  onPick: () => void
  testId: string
  title?: string
  disabled?: boolean
}) {
  return (
    <button
      type="button"
      role="menuitemradio"
      aria-checked={selected}
      data-testid={testId}
      title={title}
      disabled={disabled}
      onClick={onPick}
      className={`flex w-full items-baseline gap-2 rounded-lg px-2 py-1.5 text-left transition-colors disabled:cursor-default disabled:opacity-50 ${
        selected
          ? 'text-ink hover:bg-surface-hover/50'
          : 'text-ink-muted hover:bg-surface-hover/50 hover:text-ink'
      }`}
    >
      <span className="w-2 shrink-0 text-2xs leading-none text-ink-muted" aria-hidden>
        {selected ? '✓' : ''}
      </span>
      <NameAndNote note="end">
        <span className="text-sm">{label}</span>
        {hint && <span className="text-2xs text-ink-faint">{hint}</span>}
      </NameAndNote>
    </button>
  )
}

function MenuSection({ label, note, children }: { label: string; note?: string; children: ReactNode }) {
  return (
    <div className="border-t border-line py-1 first:border-t-0">
      <p className="px-2 pb-0.5 pt-1 text-2xs text-ink-faint">{label}</p>
      {note && <p className="px-2 pb-1 text-2xs leading-body text-ink-faint">{note}</p>}
      {children}
    </div>
  )
}

export function SessionSettings({
  sessionId,
  tool,
  model,
  effort,
  verbosity,
  serviceTier,
  preset,
  live,
  onOpenChange,
}: {
  sessionId: string
  tool: ToolName
  model: string | null
  effort: string | null
  verbosity: string | null
  serviceTier: string | null
  preset: PermissionPreset
  live: boolean
  onOpenChange?: (open: boolean) => void
}) {
  const update = useStore((s) => s.updateSessionSettings)
  const compactSetting = useStore((s) => autoCompactOf(s.prefs))
  const compactPlatform = usePlatform()
  const machine = useStore((s) => s.sessions[sessionId]?.machine ?? null)
  const agentVersion = useStore((s) => s.sessions[sessionId]?.agentVersion ?? null)
  const { models, reason, loading, reload } = useModels(tool, live, machine, agentVersion)
  const caps = useCapabilities(tool, machine)
  const verbosities = caps?.verbosities ?? NO_LEVELS
  const toolLabel = useToolMeta(tool).label
  const [open, setOpen] = useState(false)
  const compact = useLoad(
    () => (open ? compactPlatform.agents.autoCompact({ sessionId }) : null),
    [compactPlatform, sessionId, open],
    [compactSetting.controlled, compactSetting.share, model],
  )
  useEffect(() => {
    onOpenChange?.(open)
  }, [open, onOpenChange])
  const readMissingModels = useEffectEvent(() => {
    if (!loading && (reason !== undefined || models.length === 0)) void reload()
  })
  useEffect(() => {
    if (open) readMissingModels()
  }, [open])
  const close = useCallback(() => setOpen(false), [])
  const [trigger, setTrigger] = useState<HTMLButtonElement | null>(null)

  const listed = listedModel(models, model)
  const says = models.some((m) => m.resolved)
  const unlisted: ModelOption | null =
    model && !listed
      ? {
          id: model,
          label: says ? `${model} (not in list)` : model,
          description: says ? `${toolLabel}'s list of models does not hold this one` : undefined,
          efforts: [...new Set(models.flatMap((m) => m.efforts))],
          defaultEffort: null,
          tiers: [],
        }
      : null
  const current = listed ?? unlisted ?? undefined
  const options = unlisted ? [...models, unlisted] : models

  const menuRequest = useStore((s) => s.settingsMenuRequest)
  useEffect(() => {
    if (menuRequest?.sessionId !== sessionId) return
    setOpen(true)
  }, [menuRequest, sessionId])

  const choose = (patch: Parameters<typeof update>[1]) => void update(sessionId, patch)

  const modelLabel = listed?.label ?? model ?? 'Default'
  const summary = [
    modelLabel,
    effort,
    verbosity && `${verbosity} verbosity`,
    serviceTier && (current?.tiers.find((t) => t.id === serviceTier)?.name ?? serviceTier),
    PRESETS.find((p) => p.value === preset)?.label,
  ]
    .filter(Boolean)
    .join(' · ')

  return (
    <span className="relative flex min-w-0 items-center">
      <button
        ref={setTrigger}
        type="button"
        aria-haspopup="menu"
        aria-expanded={open}
        onClick={() => (open ? close() : setOpen(true))}
        data-testid="settings-open"
        title={
          reason
            ? `Could not load models: ${reason}`
            : 'Model, effort, permissions — applies from the next turn'
        }
        className="flex h-6.5 min-w-0 cursor-pointer items-center gap-1 rounded-full border border-line px-2.5 text-xs text-ink-muted transition-colors hover:bg-surface-hover/50 hover:text-ink"
      >
        <span className="min-w-0 truncate">{summary}</span>
        <ChevronIcon open={open} size={10} />
      </button>

      <Menu
        open={open}
        onClose={close}
        anchor={trigger}
        trigger={trigger}
        side="above"
        className="w-60 overflow-x-hidden"
        testId="settings-menu"
      >
        <div className="max-h-80 overflow-y-auto">
          <MenuSection label="Model">
            {!models.some((m) => m.id === 'default') && (
              <MenuRow
                testId="settings-model-default"
                label="Default"
                selected={!model}
                onPick={() => choose({ model: null, effort: null })}
              />
            )}
            {options.map((m) => (
              <MenuRow
                key={m.id}
                testId={`settings-model-${m.id}`}
                label={m.label}
                title={m.id === listed?.id && model !== m.id ? `${m.label} · pinned ${model}` : m.description}
                selected={m.id === current?.id}
                onPick={() => choose({ model: m.id, effort: null, serviceTier: null })}
              />
            ))}
          </MenuSection>

          {current && current.efforts.length > 0 && (
            <MenuSection label="Effort">
              <MenuRow
                testId="settings-effort-default"
                label="Default"
                selected={!effort}
                onPick={() => choose({ effort: null })}
              />
              {current.efforts.map((lv) => (
                <MenuRow
                  key={lv}
                  testId={`settings-effort-${lv}`}
                  label={lv}
                  selected={lv === effort}
                  onPick={() => choose({ effort: lv })}
                />
              ))}
            </MenuSection>
          )}

          {verbosities.length > 0 && (
            <MenuSection label="Verbosity" note="How long answers run — shorter arrives sooner.">
              <MenuRow
                testId="settings-verbosity-default"
                label="Default"
                selected={!verbosity}
                onPick={() => choose({ verbosity: null })}
              />
              {verbosities.map((lv) => (
                <MenuRow
                  key={lv}
                  testId={`settings-verbosity-${lv}`}
                  label={lv}
                  selected={lv === verbosity}
                  onPick={() => choose({ verbosity: lv })}
                />
              ))}
            </MenuSection>
          )}

          {current && current.tiers.length > 0 && (
            <MenuSection label="Speed" note="Faster answers spend more of your usage.">
              <MenuRow
                testId="settings-tier-default"
                label="Default"
                selected={!serviceTier}
                onPick={() => choose({ serviceTier: null })}
              />
              {current.tiers.map((t) => (
                <MenuRow
                  key={t.id}
                  testId={`settings-tier-${t.id}`}
                  label={t.name}
                  title={t.description}
                  selected={t.id === serviceTier}
                  onPick={() => choose({ serviceTier: t.id })}
                />
              ))}
            </MenuSection>
          )}

          {compactSetting.controlled && !compact.loading && (
            <MenuSection label="Auto compact">
              <p
                data-testid="settings-auto-compact-note"
                className="px-2 pb-1 text-2xs leading-body text-ink-faint"
              >
                {compact.error !== null
                  ? `Could not read where this session compacts (${compact.error}).`
                  : compact.data?.taken === false
                    ? `${toolLabel} decides this by itself.`
                    : !compact.data?.controlled
                      ? "Centralu does not set this on the computer that runs it; the agent's own setting decides."
                      : compact.data.tokens === null
                        ? "Centralu has not read this model's window yet. It sets this when the session next starts after its first turn."
                        : `Compacts at ${Math.round(compact.data.share * 100)}% of the model's window (about ${compact.data.tokens.toLocaleString('en-US')} tokens) from the next start, set in Settings.`}
              </p>
            </MenuSection>
          )}

          <MenuSection label="Permissions">
            {PRESETS.map((p) => (
              <MenuRow
                key={p.value}
                testId={`settings-preset-${p.value}`}
                label={p.label}
                hint={p.hint}
                selected={p.value === preset}
                onPick={() => choose({ permissionPreset: p.value })}
              />
            ))}
          </MenuSection>

        </div>
      </Menu>
    </span>
  )
}
