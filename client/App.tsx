import { useCallback, useEffect, useState } from 'react'
import { getStatus } from './api'
import { AppShell } from './components/AppShell'
import { ToastProvider } from './components/Toast'
import { AccessScreen } from './screens/AccessScreen'
import { LabelsScreen } from './screens/LabelsScreen'
import { LocationScreen } from './screens/LocationScreen'
import { PatternDetailScreen } from './screens/PatternDetailScreen'
import { PatternsScreen } from './screens/PatternsScreen'
import { ProjectDetailScreen } from './screens/ProjectDetailScreen'
import { ProjectsScreen } from './screens/ProjectsScreen'
import { SearchScreen } from './screens/SearchScreen'
import { SettingsScreen } from './screens/SettingsScreen'
import { StashDetailScreen } from './screens/StashDetailScreen'
import { StashScreen } from './screens/StashScreen'
import { STASH_KINDS } from './fields'
import { navigate, tabNames, useRoute, type TabName } from './router'
import { UnitProvider } from './unitPreference'
import type { AuthStatus } from '../shared/model'

const TITLES: Record<TabName, { title: string; subtitle?: string }> = {
  stash: { title: 'boltbook', subtitle: 'the stash' },
  patterns: { title: 'Patterns' },
  projects: { title: 'Projects' },
  search: { title: 'Search' },
}

export function App() {
  const [status, setStatus] = useState<AuthStatus | null>(null)
  const [unreachable, setUnreachable] = useState(false)
  const [settingsOpen, setSettingsOpen] = useState(false)
  const [labelsOpen, setLabelsOpen] = useState(false)
  const route = useRoute()

  const refresh = useCallback(async () => {
    try {
      setStatus(await getStatus())
      setUnreachable(false)
    } catch {
      setUnreachable(true)
    }
  }, [])

  useEffect(() => {
    void refresh()
  }, [refresh])

  const activeTab: TabName = (tabNames as readonly string[]).includes(route.name) ? (route.name as TabName) : 'stash'
  const locationName = route.name === 'location' ? route.id : null
  const patternDetail = route.name === 'patterns' ? route.id : null
  const projectDetail = route.name === 'projects' ? route.id : null
  const detailKind = STASH_KINDS.find((entry) => entry.key === route.name) ?? null
  const heading = detailKind
    ? { title: detailKind.singular }
    : patternDetail
      ? { title: 'Pattern' }
      : projectDetail
        ? { title: 'Project' }
        : locationName
          ? { title: 'Location', subtitle: locationName }
          : TITLES[activeTab]

  if (unreachable) {
    return (
      <div className="center">
        <p className="error">Cannot reach the server.</p>
      </div>
    )
  }
  if (!status) return <p className="empty">Loading…</p>
  if (!status.claimed || !status.signedIn) return <AccessScreen status={status} onSignedIn={() => void refresh()} />

  return (
    <UnitProvider>
      <ToastProvider>
        <AppShell
          title={heading.title}
          subtitle={heading.subtitle}
          activeTab={activeTab}
          onOpenSettings={() => setSettingsOpen(true)}
        >
          {detailKind && route.id ? (
            <StashDetailScreen key={`${detailKind.key}-${route.id}`} kind={detailKind.key} id={route.id} />
          ) : patternDetail ? (
            <PatternDetailScreen key={patternDetail} id={patternDetail} />
          ) : projectDetail ? (
            <ProjectDetailScreen key={projectDetail} id={projectDetail} />
          ) : locationName ? (
            <LocationScreen key={locationName} name={locationName} />
          ) : (
            <>
              {activeTab === 'stash' && <StashScreen />}
              {activeTab === 'patterns' && <PatternsScreen />}
              {activeTab === 'projects' && <ProjectsScreen />}
              {activeTab === 'search' && <SearchScreen onOpenTab={(tab) => navigate(tab)} />}
            </>
          )}
        </AppShell>

        {settingsOpen && (
          <SettingsScreen
            onClose={() => setSettingsOpen(false)}
            onOpenLabels={() => setLabelsOpen(true)}
            onSignedOut={() => {
              setSettingsOpen(false)
              setLabelsOpen(false)
              void refresh()
            }}
          />
        )}

        {labelsOpen && <LabelsScreen onClose={() => setLabelsOpen(false)} />}
      </ToastProvider>
    </UnitProvider>
  )
}
