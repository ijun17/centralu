import { useCapability } from './PlatformProvider.jsx'
import { WindowControls } from './WindowControls.jsx'
import type { GivingWay } from '../components/givingWay.js'
import { IconButton } from '../components/IconButton.jsx'
import { GearIcon, TOP_BAR_GEAR } from '../components/icons.jsx'
import type { InstalledUpdate } from '../features/settings/apply-update.js'
import { UpdateLine } from '../features/settings/UpdateLine.jsx'
import { UsageDonuts } from '../features/usage/UsageDonuts.jsx'
import { useStore } from '../store/store.js'

export function TopBarEnd({ installed, away, refs }: { installed: InstalledUpdate } & GivingWay) {
  const windowControls = useCapability('windowControls')
  const offline = useStore((s) => s.connection !== 'connected')
  const donutsAway = away > 0 && !offline
  return (
    <span ref={refs.row} className="pointer-events-none flex min-w-0 flex-auto justify-end self-stretch">
      <span ref={refs.content} data-away={away} className={`pointer-events-auto relative flex w-max shrink-0 items-center ${away > 2 ? 'gap-1' : 'gap-3'}`} data-tauri-drag-region>
        <UpdateLine installed={installed} words={{ ref: refs.second, away: away > 1 }} />
        <usage-button
          ref={offline ? undefined : refs.first}
          className={`flex ${donutsAway ? 'pointer-events-none invisible absolute right-0 opacity-0' : 'transition-opacity duration-150'}`}
          data-testid="usage-slot"
        >
          <UsageDonuts />
        </usage-button>
        <settings-button className="flex">
          <IconButton
            label="Settings"
            onClick={() => useStore.getState().toggleSettings(true)}
            testId="open-settings"
            align="right"
          >
            <span className="-m-px flex">
              <GearIcon size={TOP_BAR_GEAR} />
            </span>
          </IconButton>
        </settings-button>
        {windowControls && <WindowControls />}
      </span>
    </span>
  )
}
