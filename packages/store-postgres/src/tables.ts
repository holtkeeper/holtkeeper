import type { SQL } from 'bun'

/** Schema-qualified, quoted names of every table (and the search fold function) of one store. */
export interface Tables {
  analyses: SQL.Query<unknown>
  credentials: SQL.Query<unknown>
  settings: SQL.Query<unknown>
  users: SQL.Query<unknown>
  identities: SQL.Query<unknown>
  linkTokens: SQL.Query<unknown>
  jobs: SQL.Query<unknown>
  knowledgeFold: SQL.Query<unknown>
  reviewFiles: SQL.Query<unknown>
  reviewFileHistory: SQL.Query<unknown>
  reviewLinks: SQL.Query<unknown>
  reviewProposals: SQL.Query<unknown>
  reviewClaims: SQL.Query<unknown>
  reviewReactions: SQL.Query<unknown>
  reviewGates: SQL.Query<unknown>
  approvalFiles: SQL.Query<unknown>
  approvalFileHistory: SQL.Query<unknown>
  approvalDecisions: SQL.Query<unknown>
  aiUsage: SQL.Query<unknown>
  configDocuments: SQL.Query<unknown>
  configHistory: SQL.Query<unknown>
  kv: SQL.Query<unknown>
  repoAccess: SQL.Query<unknown>
  auditEvents: SQL.Query<unknown>
  auditState: SQL.Query<unknown>
  libraries: SQL.Query<unknown>
  libraryVersions: SQL.Query<unknown>
  libraryChunks: SQL.Query<unknown>
  libraryChunkVersions: SQL.Query<unknown>
  libraryIssues: SQL.Query<unknown>
  slackMessages: SQL.Query<unknown>
  slackReplies: SQL.Query<unknown>
  forgeActivity: SQL.Query<unknown>
  jiraQaBoards: SQL.Query<unknown>
  jiraQaRounds: SQL.Query<unknown>
  jiraQaDeliveries: SQL.Query<unknown>
  slackOpsChannels: SQL.Query<unknown>
  slackOpsThreads: SQL.Query<unknown>
  slackOpsWatchers: SQL.Query<unknown>
  slackOpsMemories: SQL.Query<unknown>
  slackOpsRuns: SQL.Query<unknown>
  atlassianJiraIssues: SQL.Query<unknown>
  atlassianConfluencePages: SQL.Query<unknown>
  atlassianChunks: SQL.Query<unknown>
  repoRefPointers: SQL.Query<unknown>
  repoSnapshots: SQL.Query<unknown>
  repoSnapshotPackages: SQL.Query<unknown>
  repoCodeBlobs: SQL.Query<unknown>
  repoSnapshotFiles: SQL.Query<unknown>
}

/** Table names of `schema`, qualified so queries never depend on `search_path`. */
export function tables(sql: SQL, schema: string): Tables {
  const name = (table: string) => sql(`${schema}.${table}`)
  return {
    analyses: name('analyses'),
    credentials: name('credentials'),
    settings: name('settings'),
    users: name('users'),
    identities: name('identities'),
    linkTokens: name('link_tokens'),
    jobs: name('jobs'),
    knowledgeFold: name('knowledge_fold'),
    reviewFiles: name('review_files'),
    reviewFileHistory: name('review_file_history'),
    reviewLinks: name('review_links'),
    reviewProposals: name('review_proposals'),
    reviewClaims: name('review_claims'),
    reviewReactions: name('review_reactions'),
    reviewGates: name('review_gates'),
    approvalFiles: name('approval_files'),
    approvalFileHistory: name('approval_file_history'),
    approvalDecisions: name('approval_decisions'),
    aiUsage: name('ai_usage'),
    configDocuments: name('config_documents'),
    configHistory: name('config_history'),
    kv: name('kv'),
    repoAccess: name('repo_access'),
    auditEvents: name('audit_events'),
    auditState: name('audit_state'),
    libraries: name('libraries'),
    libraryVersions: name('library_versions'),
    libraryChunks: name('library_chunks'),
    libraryChunkVersions: name('library_chunk_versions'),
    libraryIssues: name('library_issues'),
    slackMessages: name('slack_messages'),
    slackReplies: name('slack_replies'),
    forgeActivity: name('forge_activity'),
    jiraQaBoards: name('jira_qa_boards'),
    jiraQaRounds: name('jira_qa_rounds'),
    jiraQaDeliveries: name('jira_qa_deliveries'),
    slackOpsChannels: name('slack_ops_channels'),
    slackOpsThreads: name('slack_ops_threads'),
    slackOpsWatchers: name('slack_ops_watchers'),
    slackOpsMemories: name('slack_ops_memories'),
    slackOpsRuns: name('slack_ops_runs'),
    atlassianJiraIssues: name('atlassian_jira_issues'),
    atlassianConfluencePages: name('atlassian_confluence_pages'),
    atlassianChunks: name('atlassian_chunks'),
    repoRefPointers: name('repo_ref_pointers'),
    repoSnapshots: name('repo_snapshots'),
    repoSnapshotPackages: name('repo_snapshot_packages'),
    repoCodeBlobs: name('repo_code_blobs'),
    repoSnapshotFiles: name('repo_snapshot_files'),
  }
}

/** A started store's client and table names, handed to every part of the store. */
export interface Db {
  sql: SQL
  t: Tables
}
