import type { ReviewRulesPageView } from '@holtkeeper/api'
import { useQueryClient } from '@tanstack/react-query'
import { useState } from 'react'

import { messageOf } from '../../api/client.ts'
import { useSettingMutations } from '../../api/queries.ts'
import { type AssetsForm, assetsFormOf, assetsValueOf } from '../../lib/review-rules.ts'
import { Button, SideSheet, Switch, Tag, TagInput, TextField, notify } from '../../ui/index.ts'

function NumberField({
  label,
  value,
  onChange,
  error,
  isDisabled,
}: {
  label: string
  value: string
  onChange: (value: string) => void
  error: string | undefined
  isDisabled: boolean
}) {
  return (
    <TextField
      label={label}
      value={value}
      onChange={onChange}
      mono
      className="w-36"
      isDisabled={isDisabled}
      {...(error ? { error } : {})}
    />
  )
}

/**
 * The Image checks panel: the repository's `review.assets` limits for added or changed images,
 * saved for this repository or reset to the organization default. Read-only without `canManage`.
 */
export function ImageChecksPanel({
  view,
  onClose,
}: {
  view: ReviewRulesPageView
  onClose: () => void
}) {
  const [form, setForm] = useState<AssetsForm>(() => assetsFormOf(view.assets))
  const settings = useSettingMutations()
  const client = useQueryClient()
  const refresh = (message: string) => {
    notify.success(message)
    void client.invalidateQueries({ queryKey: ['review-rules'] })
  }
  const result = assetsValueOf(form)
  const problems = 'problems' in result ? result.problems : {}
  const locked = !view.canManage
  const patch = <K extends keyof AssetsForm>(key: K, value: AssetsForm[K]) =>
    setForm((current) => ({ ...current, [key]: value }))
  const save = () =>
    'value' in result &&
    settings.put.mutate(
      {
        ...(view.assetsSettingId ? { id: view.assetsSettingId } : {}),
        key: 'review.assets',
        scope: { repos: [view.repo] },
        value: result.value,
      },
      {
        onSuccess: () => refresh('Image checks saved'),
        onError: (error) => notify.error('Not saved', messageOf(error)),
      },
    )
  return (
    <SideSheet
      open
      onClose={onClose}
      title="Image checks"
      actions={
        view.assetsInherited ? (
          <Tag>Organization default</Tag>
        ) : (
          <Tag tone="info">Set for this repository</Tag>
        )
      }
      {...(view.canManage
        ? {
            footer: (
              <div className="flex flex-wrap gap-2">
                <Button
                  size="sm"
                  variant="primary"
                  isDisabled={!('value' in result)}
                  isPending={settings.put.isPending}
                  onPress={save}
                >
                  Save for this repository
                </Button>
                {view.assetsSettingId ? (
                  <Button
                    size="sm"
                    variant="ghost"
                    isPending={settings.remove.isPending}
                    onPress={() =>
                      view.assetsSettingId &&
                      settings.remove.mutate(view.assetsSettingId, {
                        onSuccess: () => refresh('Back to the organization default'),
                        onError: (error) => notify.error('Not reset', messageOf(error)),
                      })
                    }
                  >
                    Reset to default
                  </Button>
                ) : null}
              </div>
            ),
          }
        : {})}
    >
      <div className="flex flex-col gap-4">
        <p className="text-xs text-muted">
          Checks of added or changed images in merge request reviews. Where the block sits on the
          page decides which rules win over its findings.
        </p>
        <Switch
          label="Check images"
          isSelected={form.enabled}
          onChange={(on) => patch('enabled', on)}
          isDisabled={locked}
        />
        <div className="flex flex-wrap items-end gap-3">
          <Switch
            label="Oversized files"
            isSelected={form.oversized.enabled}
            onChange={(on) => patch('oversized', { ...form.oversized, enabled: on })}
            isDisabled={locked}
          />
          <NumberField
            label="Warn above KB"
            value={form.oversized.warnKb}
            onChange={(warnKb) => patch('oversized', { ...form.oversized, warnKb })}
            error={problems['oversized.warnKb']}
            isDisabled={locked}
          />
          <NumberField
            label="Error above KB"
            value={form.oversized.errorKb}
            onChange={(errorKb) => patch('oversized', { ...form.oversized, errorKb })}
            error={problems['oversized.errorKb']}
            isDisabled={locked}
          />
        </div>
        <div className="flex flex-wrap items-end gap-3">
          <Switch
            label="Large dimensions"
            isSelected={form.dimensions.enabled}
            onChange={(on) => patch('dimensions', { ...form.dimensions, enabled: on })}
            isDisabled={locked}
          />
          <NumberField
            label="Max pixels"
            value={form.dimensions.maxPx}
            onChange={(maxPx) => patch('dimensions', { ...form.dimensions, maxPx })}
            error={problems['dimensions.maxPx']}
            isDisabled={locked}
          />
        </div>
        <div className="flex flex-wrap items-end gap-3">
          <Switch
            label="Legacy formats"
            isSelected={form.legacyFormat.enabled}
            onChange={(on) => patch('legacyFormat', { ...form.legacyFormat, enabled: on })}
            isDisabled={locked}
          />
          <NumberField
            label="Min saving %"
            value={form.legacyFormat.minSavingPct}
            onChange={(minSavingPct) =>
              patch('legacyFormat', { ...form.legacyFormat, minSavingPct })
            }
            error={problems['legacyFormat.minSavingPct']}
            isDisabled={locked}
          />
          <NumberField
            label="Min bytes"
            value={form.legacyFormat.minBytes}
            onChange={(minBytes) => patch('legacyFormat', { ...form.legacyFormat, minBytes })}
            error={problems['legacyFormat.minBytes']}
            isDisabled={locked}
          />
        </div>
        <Switch
          label="Could be SVG"
          isSelected={form.couldBeSvg.enabled}
          onChange={(on) => patch('couldBeSvg', { enabled: on })}
          isDisabled={locked}
        />
        <TagInput
          label="Never check"
          values={form.ignore}
          onChange={(ignore) => patch('ignore', ignore)}
          placeholder="fixtures/**"
          isDisabled={locked}
        />
      </div>
    </SideSheet>
  )
}
