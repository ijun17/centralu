import { useRef } from 'react'
import { parseAppKey } from '@cc/protocol/client'
import { usePlatform } from '../../app/PlatformProvider.jsx'
import { useLoad } from '../../app/useLoad.js'
import { Button } from '../../components/Button.jsx'
import { Fold } from '../../components/Fold.jsx'
import { useKeptFocus } from '../../components/keptFocus.js'
import { LoadFailedFold } from '../../components/LoadFailed.jsx'
import { PickField } from './PickField.jsx'
import { pickedTool, type PickedTool } from './scheduleDraft.js'

export function ToolField({ app, appName, tool, had, choosing, onPick }: { app: string; appName: string; tool: PickedTool | null; had: PickedTool | null; choosing: boolean; onPick: (tool: PickedTool | null) => void }) {
  const platform = usePlatform()
  const place = useRef<HTMLDivElement>(null)
  useKeptFocus(place)
  const ask = () => {
    const ref = choosing ? parseAppKey(app) : null
    return ref && platform.miniapps.tools(ref)
  }
  const { data, error, loading, reload } = useLoad(ask, [platform, app, choosing])
  const listed = (data?.tools ?? []).map((t) => pickedTool(appName, t))
  const kept = [had, tool?.name === had?.name ? null : tool].filter((k) => k !== null).filter((k) => !listed.some((t) => t.name === k.name))
  const offered = [...kept, ...listed]
  const some = offered.length > 0
  const reading = choosing && loading
  const none = data?.tools.length === 0
  const choose = () => {
    onPick(tool)
    place.current?.querySelector('select')?.focus()
  }
  return (
    <div ref={place} className="outline-none">
      <PickField label="Tool" hint={some && reading ? 'reading the others…' : undefined} value={tool?.name ?? ''} onPick={(name) => onPick(offered.find((t) => t.name === name) ?? tool)} testId="schedule-tool">
        {!tool && <option value="">{some ? 'Choose a tool' : reading ? 'Reading the tools…' : none ? 'None' : 'Choose a tool'}</option>}
        {offered.map((t) => (
          <option key={t.name} value={t.name}>
            {t.label}
          </option>
        ))}
      </PickField>
      <LoadFailedFold what="the tools" error={error} onRetry={() => void reload()} className="pt-1.5" testId="schedule-tools-trouble" />
      <Fold open={none} className="pt-1.5">
        <p className="break-words text-xs leading-body text-ink-muted" role="status" data-testid="schedule-tools-empty">
          {appName} has no {had ? 'other ' : ''}tool you can schedule here
        </p>
      </Fold>
      <Fold open={!choosing} className="pt-1.5">
        <Button variant="ghost" size="sm" className="-ml-2" onClick={choose} data-testid="schedule-tool-change">
          Choose another tool
        </Button>
      </Fold>
    </div>
  )
}
