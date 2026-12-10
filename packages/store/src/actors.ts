import type { AuditActor } from './types.ts'

/** The audit actor of what a policy settles without a person; older audit events name it. */
export const AUTO_ACCEPT_ACTOR: AuditActor = {
  id: 'auto-accept',
  name: 'Auto-accept',
  provider: 'system',
}
