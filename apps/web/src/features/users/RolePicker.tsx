import { agentPresets } from '../../lib/roles.ts'

/** The agent presets as a radio list; `adminLocked` keeps Admin for super admins. */
export function RolePicker({
  value,
  current,
  onChange,
  label,
  isDisabled,
  adminLocked,
}: {
  value: 'viewer' | 'admin'
  current?: 'viewer' | 'admin'
  onChange: (preset: 'viewer' | 'admin') => void
  label: string
  isDisabled?: boolean
  adminLocked?: boolean
}) {
  return (
    <div role="radiogroup" aria-label={label} className="flex flex-col gap-1.5">
      {agentPresets.map((preset) => {
        const selected = value === preset.id
        const locked = isDisabled || (adminLocked && preset.id === 'admin')
        const note =
          current === preset.id ? 'Current' : selected && current !== undefined ? 'New' : ''
        return (
          <label
            key={preset.id}
            aria-label={preset.label}
            className={`flex cursor-pointer items-start gap-2.5 rounded-lg border px-3 py-2 text-[12.5px] transition-colors has-[:focus-visible]:outline-2 has-[:focus-visible]:outline-focus ${
              selected ? 'border-line-strong bg-raise' : 'border-line hover:bg-raise'
            } ${locked ? 'pointer-events-none opacity-60' : ''}`}
          >
            <input
              type="radio"
              name={label}
              className="mt-0.5 accent-[var(--brand)]"
              checked={selected}
              disabled={locked}
              onChange={() => onChange(preset.id)}
            />
            <span className="flex min-w-0 flex-1 flex-col gap-0.5">
              <span className="flex items-center gap-1.5">
                <b className="font-medium">{preset.label}</b>
                {note ? <span className="text-[11.5px] text-dim">{note}</span> : null}
              </span>
              <span className="text-xs text-muted">{preset.summary}</span>
            </span>
          </label>
        )
      })}
    </div>
  )
}
