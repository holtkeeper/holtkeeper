import { z } from 'zod'

/** Setting key of the release flow of a repository. */
export const releaseSettingsKey = 'releases'

const bump = z.enum(['major', 'minor', 'patch', 'none'])

const environment = z.object({
  name: z.string().trim().min(1).describe('Environment name, e.g. preprod'),
  job: z
    .string()
    .trim()
    .min(1)
    .optional()
    .describe('Pipeline job that deploys it (glob); the environment name when empty'),
})

/**
 * How one repository releases, as Holtkeeper reads it: where changes come from, how versions are
 * named and where versions are deployed. Every field has a default, so `{}` is a valid value (off,
 * merge request flow, semver, `v{version}` tags). Everything else (bump rules, changelog layout)
 * is fixed; see the package docs.
 */
export const releaseSettingsSchema = z.object({
  enabled: z.boolean().default(false).describe('Show and refresh the repository under Releases'),
  flow: z
    .object({
      mode: z
        .enum(['merge-request', 'trunk', 'external'])
        .default('merge-request')
        .describe(
          '`merge-request`: a merge request brings `source` into `target`, versions are tagged on `target`; `trunk`: work lands on `target` directly; `external`: only versions and deploys are shown',
        ),
      source: z.string().trim().min(1).default('development').describe('Branch changes come from'),
      target: z
        .string()
        .trim()
        .min(1)
        .optional()
        .describe('Branch versions are tagged on; the default branch when empty'),
    })
    .prefault({}),
  version: z
    .object({
      scheme: z
        .enum(['semver', 'calver'])
        .default('semver')
        .describe('Semantic versions, or calendar versions YYYY.MM.N'),
      tagFormat: z
        .string()
        .includes('{version}', { message: 'must contain {version}' })
        .default('v{version}')
        .describe('Tag name around the version, e.g. v{version} or release-{version}'),
      prerelease: z
        .boolean()
        .default(false)
        .describe('Release candidates first: versions become 1.2.0-rc.1, rc.2, ...'),
    })
    .prefault({}),
  changelog: z
    .object({
      excludeTypes: z.array(z.string()).default([]).describe('Commit types left out, e.g. ci'),
      ticketUrl: z
        .string()
        .optional()
        .describe('Tracker URL with {id}, e.g. https://tracker.example.com/browse/{id}'),
    })
    .prefault({}),
  deploy: z.object({ environments: z.array(environment).default([]) }).prefault({}),
})

/** Release settings with every default applied. */
export type ReleaseSettings = z.output<typeof releaseSettingsSchema>

/** What may be stored: any subset of the fields. */
export type ReleaseSettingsInput = z.input<typeof releaseSettingsSchema>

/** A bump of a semantic version; `none` releases nothing. */
export type Bump = z.output<typeof bump>

/** One environment a version is deployed to. */
export type ReleaseEnvironment = z.output<typeof environment>

type Path = readonly PropertyKey[]

const isRecord = (value: unknown): value is Record<PropertyKey, unknown> =>
  typeof value === 'object' && value !== null

const without = (value: unknown, path: Path): unknown => {
  const [head, ...rest] = path
  if (head === undefined || !isRecord(value)) return value
  if (Array.isArray(value)) {
    const index = Number(head)
    if (!rest.length) return value.filter((_, at) => at !== index)
    return value.map((item, at) => (at === index ? without(item, rest) : item))
  }
  if (!rest.length) {
    const { [head]: _dropped, ...kept } = value
    return kept
  }
  return { ...value, [head]: without(value[head], rest) }
}

/**
 * Settings with defaults, from a stored value that may be missing, partial or written for an
 * older shape. Fields that no longer fit are dropped one by one (then their parents) until the
 * value parses, so a stale row never breaks the release flow; unknown fields are ignored.
 */
export const releaseSettings = (value?: unknown): ReleaseSettings => {
  let current: unknown = isRecord(value) ? value : {}
  for (let attempt = 0; attempt < 200; attempt++) {
    const parsed = releaseSettingsSchema.safeParse(current)
    if (parsed.success) return parsed.data
    let path: Path = parsed.error.issues[0]!.path
    const before = JSON.stringify(current)
    let next = without(current, path)
    while (path.length > 1 && JSON.stringify(next) === before) {
      path = path.slice(0, -1)
      next = without(current, path)
    }
    if (JSON.stringify(next) === before) break
    current = next
  }
  return releaseSettingsSchema.parse({})
}

const help = `How a repository releases, so Holtkeeper can show its versions, what waits for the next one and where each version runs. Holtkeeper never creates merge requests, tags or releases and never starts jobs. Off until turned on per repository or folder.

- **Flow**: \`merge-request\` (a candidate merge request from \`source\` to \`target\`), \`trunk\` (versions straight from \`target\`) or \`external\` (only versions and deploys are shown).
- **Version**: semantic or calendar versions; the suggested next semantic version follows the commit conventions (breaking → major, feat → minor, else patch).
- **Deploy**: the jobs of the tag pipeline that deploy each environment.

The release notes style is a Guide rule (section Releases), not a setting.`

/** The `releases` setting for the settings registry. */
export const releaseSettingsDefinition = {
  key: releaseSettingsKey,
  label: 'Release flow',
  description: 'How a repository releases, so its versions and deploys can be shown.',
  section: 'Releases',
  default: releaseSettingsSchema.parse({}),
  schema: releaseSettingsSchema,
  help,
}
