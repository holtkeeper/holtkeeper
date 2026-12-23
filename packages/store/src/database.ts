/** What the store's tables hold, grouped for size reports. */
export const databaseDomains = [
  'jobs',
  'analyses',
  'audit',
  'ai',
  'knowledge',
  'libraries',
  'slack',
  'config',
  'accounts',
  'other',
] as const

export type DatabaseDomain = (typeof databaseDomains)[number]

const domainOf: Record<string, DatabaseDomain> = {
  jobs: 'jobs',
  analyses: 'analyses',
  audit_events: 'audit',
  audit_state: 'audit',
  audit_chain: 'audit',
  ai_usage: 'ai',
  review_files: 'knowledge',
  review_file_history: 'knowledge',
  review_links: 'knowledge',
  review_proposals: 'knowledge',
  review_claims: 'knowledge',
  review_reactions: 'knowledge',
  review_gates: 'knowledge',
  approval_files: 'knowledge',
  approval_file_history: 'knowledge',
  approval_decisions: 'knowledge',
  slack_messages: 'slack',
  slack_replies: 'slack',
  config_documents: 'config',
  config_history: 'config',
  settings: 'config',
  credentials: 'config',
  kv: 'config',
  users: 'accounts',
  identities: 'accounts',
  link_tokens: 'accounts',
  repo_access: 'accounts',
  forge_activity: 'accounts',
  jira_qa_boards: 'config',
  jira_qa_rounds: 'analyses',
  jira_qa_deliveries: 'jobs',
  slack_ops_channels: 'slack',
  slack_ops_threads: 'slack',
  slack_ops_watchers: 'slack',
  slack_ops_memories: 'slack',
  slack_ops_runs: 'slack',
}

/**
 * The domain of a table of the SQLite or Postgres store. Search side tables
 * (`library_chunks_fts_data`, …) belong to the table they index; unknown tables are `other`.
 */
export function tableDomain(table: string): DatabaseDomain {
  if (table.startsWith('librar')) return 'libraries'
  if (table === 'repo_access') return 'accounts'
  if (table.startsWith('repo_')) return 'libraries'
  if (table.startsWith('atlassian_')) return 'knowledge'
  return domainOf[table] ?? 'other'
}
