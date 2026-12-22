import { Segmented, TagInput, TextField } from '../../ui/index.ts'
import { type DraftErrors, type JiraDraft, jiraProjectError } from './form.ts'

export function JiraFields({
  jira,
  errors,
  onChange,
}: {
  jira: JiraDraft
  errors: DraftErrors
  onChange: (patch: Partial<JiraDraft>) => void
}) {
  return (
    <fieldset className="flex flex-col gap-3 rounded-xl border border-separator p-3">
      <legend className="px-1 text-sm font-medium">Jira authentication</legend>
      <div className="flex flex-col gap-1">
        <span className="text-xs font-medium">Authentication mode</span>
        <Segmented
          aria-label="Jira authentication mode"
          options={[
            { id: 'bearer', label: 'Token only (Bearer / PAT)' },
            { id: 'basic', label: 'Email + API token' },
          ]}
          value={jira.authKind}
          onChange={(authKind) => onChange({ authKind })}
        />
        <span className="text-xs text-muted">
          Use Token only for Jira Data Center PATs or Atlassian Cloud service-account / scoped
          tokens, or Email + API token for classic Jira Cloud personal tokens. Scoped Cloud tokens
          need read:jira-work, write:jira-work, read:jira-user, read:board-scope:jira-software,
          read:issue:jira-software, and read:project:jira.
        </span>
      </div>

      {jira.authKind === 'basic' ? (
        <TextField
          label="Account email"
          type="email"
          placeholder="jira-bot@example.com"
          value={jira.email}
          onChange={(email) => onChange({ email })}
          error={errors.jiraEmail}
          isRequired
        />
      ) : null}

      <div className="flex flex-col gap-1">
        <span className="text-xs font-medium">API version</span>
        <Segmented
          aria-label="Jira API version"
          options={[
            { id: 'auto', label: 'Auto-detect' },
            { id: 'cloud', label: 'Cloud (REST v3)' },
            { id: 'datacenter', label: 'Data Center (REST v2)' },
          ]}
          value={jira.flavor}
          onChange={(flavor) => onChange({ flavor })}
        />
      </div>

      <TagInput
        label="Allowed project keys"
        values={jira.projects}
        onChange={(projects) => onChange({ projects: projects.map((p) => p.trim().toUpperCase()) })}
        validate={jiraProjectError}
        placeholder="ABC"
        description="Optional. Leave empty to allow every project visible to this account."
      />
      {errors.jiraProjects ? (
        <span className="text-xs text-danger">{errors.jiraProjects}</span>
      ) : null}
    </fieldset>
  )
}
