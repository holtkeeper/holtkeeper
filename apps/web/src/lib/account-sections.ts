/** The sections of `/account/$section`, in sub-navigation order. */
const accountSectionIds = ['profile', 'teams', 'access', 'agents', 'preferences'] as const

/** One section of the Account page. */
export type AccountSectionId = (typeof accountSectionIds)[number]

/** Title and one-line purpose of each Account section. */
export const accountSections: Readonly<
  Record<AccountSectionId, { label: string; description: string }>
> = {
  profile: { label: 'Profile', description: 'Your name, email and avatar' },
  teams: {
    label: 'My teams',
    description: 'What “My teams” shows on every list page. A default view, not a permission.',
  },
  access: {
    label: 'My access',
    description: 'Your role and the repositories your GitLab roles let you read or manage',
  },
  agents: {
    label: 'Connect agents',
    description:
      'Give AI agents access to your packages and the libraries you use through the MCP server. Tokens read by default and act as you.',
  },
  preferences: { label: 'Preferences', description: 'Theme and where list pages open' },
}

/** A section id from the address; `undefined` for anything else. */
export const parseAccountSection = (value: unknown): AccountSectionId | undefined =>
  accountSectionIds.find((id) => id === value)

/** The sections every provider offers, in order. */
export const visibleAccountSections = (): readonly AccountSectionId[] => accountSectionIds
