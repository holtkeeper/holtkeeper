import type { McpToolScope } from '@holtkeeper/api'

import { mcpToolScopeOptions } from '../../lib/mcp.ts'
import { Checkbox } from '../../ui/index.ts'

export function ToolScopesChoice({
  disabledScopes,
  onChange,
  isDisabled,
}: {
  disabledScopes: readonly McpToolScope[]
  onChange: (next: McpToolScope[]) => void
  isDisabled?: boolean
}) {
  const disabledSet = new Set(disabledScopes)
  const enabledCount = mcpToolScopeOptions.length - disabledSet.size

  const toggle = (scope: McpToolScope, enabled: boolean) => {
    const next = new Set(disabledSet)
    if (enabled) next.delete(scope)
    else next.add(scope)
    onChange(mcpToolScopeOptions.map((o) => o.id).filter((id) => next.has(id)))
  }

  return (
    <div className="flex flex-col gap-2">
      <div className="flex items-center justify-between gap-2">
        <div className="flex items-baseline gap-2">
          <span className="text-sm">Enabled tool scopes</span>
          <span className="text-xs text-muted">
            {enabledCount} of {mcpToolScopeOptions.length} enabled
          </span>
        </div>
        {disabledSet.size > 0 && !isDisabled ? (
          <button
            type="button"
            className="text-xs text-muted hover:text-foreground hover:underline"
            onClick={() => onChange([])}
          >
            Enable all
          </button>
        ) : null}
      </div>
      <div className="grid gap-2 sm:grid-cols-2">
        {mcpToolScopeOptions.map((option) => (
          <div
            key={option.id}
            className="flex flex-col gap-1 rounded-[7px] border border-line bg-raise px-3 py-2"
          >
            <Checkbox
              label={<span className="text-[13px] font-medium">{option.label}</span>}
              isSelected={!disabledSet.has(option.id)}
              onChange={(checked) => toggle(option.id, checked)}
              isDisabled={isDisabled === true}
            />
            <span className="ps-6 font-mono text-[11px] text-muted">{option.tools}</span>
          </div>
        ))}
      </div>
    </div>
  )
}
