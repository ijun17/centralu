import { useUserApps } from '../../../store/app-catalog.js'
import { NAME_PAD } from '../layout.js'
import { AppRows } from './AppRows.jsx'

export function UserApps() {
  const apps = useUserApps()
  if (apps.length === 0) return null
  return (
    <section className="px-2 py-1.5" data-testid="user-apps">
      <header className={`flex items-center gap-2 ${NAME_PAD} pr-3`}>
        <span className="text-md font-medium tracking-tight text-ink">Other add-ons</span>
      </header>
      <div className="mt-1.5">
        <AppRows apps={apps} testId="user-apps-list" />
      </div>
    </section>
  )
}
