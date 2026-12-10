import type { InboxAllowlistItem, InboxItem } from '@holtkeeper/api'
import { RefreshCw } from 'lucide-react'
import { useState } from 'react'

import { formatDate, isoDay } from '../../lib/format.ts'
import { renewalDate } from '../../lib/inbox.ts'
import { Button, KeyValue, Tag, TextField } from '../../ui/index.ts'
import { BudgetWarningBody } from '../ai/BudgetWarning.tsx'
import type { Decide } from './decide.ts'

function AllowlistBody({ item, decide }: { item: InboxAllowlistItem; decide: Decide }) {
  const [today] = useState(() => isoDay(new Date()))
  const [expires, setExpires] = useState(() => renewalDate(item.expires, today))
  const [reason, setReason] = useState(item.entry.reason)
  const valid = /^\d{4}-\d{2}-\d{2}$/.test(expires) && expires >= today
  return (
    <div className="flex flex-col gap-4">
      <KeyValue
        rows={[
          { label: 'Advisory', value: <span className="mono">{item.entry.id}</span> },
          {
            label: 'Package',
            value: item.entry.package ? <span className="mono">{item.entry.package}</span> : null,
          },
          { label: 'Set on', value: item.scope },
          {
            label: 'Last day',
            value: (
              <Tag tone={item.expired ? 'danger' : 'warning'} dot>
                {item.expired ? 'Expired' : 'Expires'} {formatDate(`${item.expires}T00:00:00Z`)}
              </Tag>
            ),
          },
        ]}
      />
      <TextField label="Reason" value={reason} onChange={setReason} />
      <div className="flex items-end gap-2">
        <TextField
          label="New last day"
          type="date"
          value={expires}
          onChange={setExpires}
          className="min-w-0 flex-1"
          {...(valid ? {} : { error: 'Pick a day from today on' })}
        />
        <Button
          variant="primary"
          size="sm"
          isDisabled={!valid}
          onPress={() => decide(item, 'approve', { expires, reason })}
        >
          <RefreshCw className="size-3.5" />
          Renew
        </Button>
      </div>
      <p className="text-xs text-muted">
        Renewing rewrites the allowlist setting and follows the allowlist policy's maximum days and
        reason rule; the last write wins and the change is audited.
      </p>
    </div>
  )
}

/** The body of an Inbox item's sheet: what a person needs to decide it, per kind. */
export function InboxSheetBody({ item, decide }: { item: InboxItem; decide: Decide }) {
  switch (item.kind) {
    case 'budget':
      return <BudgetWarningBody item={item} />
    default:
      return <AllowlistBody item={item} decide={decide} />
  }
}
