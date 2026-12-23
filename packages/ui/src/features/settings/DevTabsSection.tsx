import type { DevTab } from '@cc/protocol/client'
import { usePlatform } from '../../app/PlatformProvider.jsx'
import { useLoad } from '../../app/useLoad.js'
import { GrantList } from './GrantList.jsx'
import { SettingsGroup } from './SettingsLayout.jsx'

export function DevTabsSection() {
  const platform = usePlatform()
  const read = useLoad(() => platform.host.devTabs(), [platform])
  if (!read.error && !read.data?.length) return null
  return (
    <SettingsGroup testId="dev-tabs" title="Trusted browser tabs" hint="Messages from these dev preview tabs read as yours. Closing a tab ends it; each is listed until a day after you allowed it.">
      <GrantList
        load={read}
        keyOf={(t: DevTab) => t.id}
        row={(t) => <span className="min-w-0 truncate font-mono text-sm text-ink">{t.origin}</span>}
        dateOf={(t) => t.grantedAt}
        action={{ label: 'Revoke', failed: 'Could not revoke it', testId: (t) => `revoke-dev-tab-${t.id}`, run: (t) => platform.host.revokeDevTab({ id: t.id }) }}
        what="the trusted tabs"
        empty="No trusted browser tabs"
        testIds={{ list: 'dev-tabs-list', empty: 'dev-tabs-empty', failed: 'dev-tabs-failed', error: 'dev-tabs-error' }}
      />
    </SettingsGroup>
  )
}
