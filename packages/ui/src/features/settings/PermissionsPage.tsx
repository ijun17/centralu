import { useStore } from '../../store/store.js'
import { usePlatform } from '../../app/PlatformProvider.jsx'
import { useLoad } from '../../app/useLoad.js'
import { Kbd } from '../../components/primitives.jsx'
import { SettingsGroup, SettingsPage } from './SettingsLayout.jsx'
import { GrantList } from './GrantList.jsx'
import { DevTabsSection } from './DevTabsSection.jsx'

type Rule = {
  id: number
  scope: string
  matcher: string
  decision: string
  createdAt: number
  projectId?: string | null
  sessionId?: string | null
}

function RuleOwner({ rule }: { rule: Rule }) {
  const name = useStore((s) =>
    rule.scope === 'project'
      ? rule.projectId
        ? (s.projects[rule.projectId]?.name ?? null)
        : null
      : rule.sessionId
        ? (s.sessions[rule.sessionId]?.name ?? null)
        : null,
  )
  const known = rule.scope === 'project' ? rule.projectId : rule.sessionId
  if (!known) return null
  return (
    <span className="min-w-0 truncate text-2xs text-ink-muted" data-testid={`rule-owner-${rule.id}`}>
      {name ?? (rule.scope === 'project' ? 'removed project' : 'removed session')}
    </span>
  )
}

export function PermissionsPage() {
  const platform = usePlatform()
  const rules = useLoad(() => platform.approvals.rules(), [platform])
  return (
    <SettingsPage title="Permissions" lead="Answers you gave once and can take back here.">
      <SettingsGroup
        title="Always-allow rules"
        hint={
          <>
            Pressing <Kbd>a</Kbd> on an approval adds a rule here. Delete any of them anytime.
          </>
        }
      >
        <GrantList
          load={rules}
          keyOf={(r) => String(r.id)}
          row={(r) => (
            <>
              <code className="truncate font-mono text-sm text-ink">{r.matcher}</code>
              <span className="shrink-0 text-2xs text-ink-faint">
                {r.scope === 'project' ? 'Project' : 'Session'}
              </span>
              <RuleOwner rule={r} />
            </>
          )}
          dateOf={(r) => r.createdAt}
          action={{ label: 'Delete', failed: 'Could not delete it', testId: (r) => `delete-rule-${r.id}`, run: (r) => platform.approvals.deleteRule({ id: r.id }) }}
          what="the rules"
          empty="No saved rules"
          testIds={{ list: 'rules-list', empty: 'rules-empty', failed: 'rules-failed', error: 'rules-error' }}
        />
      </SettingsGroup>
      <DevTabsSection />
    </SettingsPage>
  )
}
