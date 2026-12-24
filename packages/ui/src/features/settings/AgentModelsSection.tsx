import { listedModel, type AgentDifficulty, type AgentModelChoice, type AgentModels, type ModelOption, type ToolStatus } from '@cc/protocol/client'
import { useStore } from '../../store/store.js'
import { useTools } from '../../store/selectors.js'
import { useModels } from '../session/SessionSettings.jsx'
import { OtherInput, OtherOption, SettingsSelect, useOtherChoice } from './OtherChoice.jsx'
import { More, SettingsCard } from './SettingsLayout.jsx'

const LEVELS: { id: AgentDifficulty; label: string }[] = [
  { id: 'light', label: 'Light' },
  { id: 'standard', label: 'Standard' },
  { id: 'heavy', label: 'Heavy' },
]

const ROW = 'flex items-center gap-2 px-4 py-2 @max-[28rem]:flex-wrap'
const ROW_NAME = 'flex-auto whitespace-nowrap @max-[28rem]:basis-full'
const MODEL_WIDTH = 'w-40 max-w-full'
const EFFORT_WIDTH = 'w-32 max-w-full'

export function AgentModelsSection() {
  const tools = useTools()
  const models = useStore((s) => s.prefs.agentModels)
  const setPrefs = useStore((s) => s.setPrefs)
  if (tools.length === 0) return null
  const pick = (tool: string, level: AgentDifficulty, choice: AgentModelChoice | null) => {
    const own = { ...models?.[tool] }
    if (choice) own[level] = choice
    else delete own[level]
    const next: AgentModels = { ...models, [tool]: own }
    void setPrefs({ agentModels: next })
  }
  return (
    <div className="@container space-y-3" data-testid="settings-agent-models">
      <div className="px-1">
        <h4 className="text-xs font-medium text-ink-muted">Models for the agents a session starts</h4>
        <div className="mt-0.5 text-xs leading-body text-ink-faint">
          A session starting an agent can say how hard the job is instead of naming a model.
          <More>
            Light: lookups, small fixes, reviews of small changes. Heavy: design, security, risk of losing data, large
            refactors. Default keeps the project&apos;s last choice; a model the session names itself still wins. Efforts
            come from the tool&apos;s model list, which Claude Code gives only while one of its sessions runs.
          </More>
        </div>
      </div>
      {tools.map((t) => (
        <ToolRows key={t.name} tool={t} chosen={models?.[t.name]} onPick={(level, choice) => pick(t.name, level, choice)} />
      ))}
    </div>
  )
}

function ToolRows({
  tool,
  chosen,
  onPick,
}: {
  tool: ToolStatus
  chosen: AgentModels[string] | undefined
  onPick: (level: AgentDifficulty, choice: AgentModelChoice | null) => void
}) {
  const { models } = useModels(tool.name, false)
  return (
    <SettingsCard testId={`settings-agent-models-${tool.name}`}>
      <div className={ROW}>
        <span className={`${ROW_NAME} text-sm font-medium text-ink`}>{tool.label}</span>
        <span className={`${MODEL_WIDTH} text-2xs text-ink-faint @max-[28rem]:hidden`}>Model</span>
        <span className={`${EFFORT_WIDTH} text-2xs text-ink-faint @max-[28rem]:hidden`}>Effort</span>
      </div>
      {LEVELS.map((l) => (
        <LevelRow
          key={l.id}
          testId={`settings-agent-model-${tool.name}-${l.id}`}
          label={l.label}
          models={models}
          value={chosen?.[l.id]}
          onPick={(choice) => onPick(l.id, choice)}
        />
      ))}
    </SettingsCard>
  )
}

function LevelRow({
  testId,
  label,
  models,
  value,
  onPick,
}: {
  testId: string
  label: string
  models: ModelOption[]
  value: AgentModelChoice | undefined
  onPick: (choice: AgentModelChoice | null) => void
}) {
  const entry = listedModel(models, value?.model)
  const listed = !value || !!entry
  const choice = useOtherChoice({ other: false, draft: '' })
  const { other } = choice
  const options = value && !entry ? [...models, { id: value.model, label: value.model, efforts: [] }] : models
  const efforts = entry?.efforts ?? [...new Set(models.flatMap((m) => m.efforts))]
  const effortOptions = value?.effort && !efforts.includes(value.effort) ? [...efforts, value.effort] : efforts
  const commit = () => {
    const model = choice.draft.trim()
    choice.close()
    if (!model) return
    if (model !== value?.model) onPick({ model })
  }
  return (
    <div className={ROW}>
      <span className={`${ROW_NAME} text-sm text-ink-muted`}>{label}</span>
      <SettingsSelect
        tone="compact"
        className={MODEL_WIDTH}
        aria-label={`${label} model`}
        data-testid={testId}
        value={choice.shown(entry?.id ?? value?.model ?? '')}
        onChange={(e) =>
          choice.onSelect(e, listed ? '' : (value?.model ?? ''), (model) =>
            onPick(model ? { model } : null),
          )
        }
      >
        <option value="">Default</option>
        {options.map((m) => (
          <option key={m.id} value={m.id}>
            {m.label}
          </option>
        ))}
        <OtherOption />
      </SettingsSelect>
      <span className={`${EFFORT_WIDTH} flex`}>
        {other && (
          <OtherInput
            draft={choice.draft}
            onDraft={choice.setDraft}
            commit={commit}
            autoFocus={choice.asked}
            placeholder="Model name"
            aria-label={`${label} model name`}
            size="sm"
            text="sm"
            className="w-full"
            data-testid={`${testId}-other`}
          />
        )}
        {value && !other && effortOptions.length > 0 && (
          <SettingsSelect
            tone="compact"
            className="w-full"
            aria-label={`${label} effort`}
            data-testid={`${testId}-effort`}
            value={value.effort ?? ''}
            onChange={(e) => onPick({ model: value.model, ...(e.target.value ? { effort: e.target.value } : {}) })}
          >
            <option value="">Default effort</option>
            {effortOptions.map((lv) => (
              <option key={lv} value={lv}>
                {lv}
              </option>
            ))}
          </SettingsSelect>
        )}
      </span>
    </div>
  )
}
