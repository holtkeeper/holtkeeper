import type { ThemePreference } from '../../lib/theme.ts'
import { KeyValue, Panel, RepoFilterSwitch, Segmented, useTheme } from '../../ui/index.ts'
import { useRepoFilter } from '../shell/repo-filter.ts'

const themes: readonly { id: ThemePreference; label: string }[] = [
  { id: 'dark', label: 'Dark' },
  { id: 'light', label: 'Light' },
  { id: 'system', label: 'System' },
]

/**
 * Account › Preferences: the theme, kept in this browser, and the repository filter list pages
 * open with (*All* or *My activity* over a period), kept with the account.
 */
export function Preferences() {
  const { preference, setPreference } = useTheme()
  const repoFilter = useRepoFilter()
  return (
    <Panel description="The theme is kept in this browser, the repository filter with your account.">
      <KeyValue
        labelWidth={140}
        rows={[
          {
            label: 'Theme',
            value: (
              <Segmented
                aria-label="Theme"
                options={themes}
                value={preference}
                onChange={setPreference}
              />
            ),
          },
          {
            label: 'Lists open on',
            value: (
              <RepoFilterSwitch
                value={repoFilter.filter}
                onChange={repoFilter.setFilter}
                linked={repoFilter.linked}
              />
            ),
          },
        ]}
      />
    </Panel>
  )
}
