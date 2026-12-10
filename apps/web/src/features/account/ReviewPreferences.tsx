import { messageOf } from '../../api/client.ts'
import { usePreferences, useSetPreferences } from '../../api/queries.ts'
import { Notice, Panel, Switch, notify } from '../../ui/index.ts'

/**
 * Account › Reviews: whether Holtkeeper reviews the person's merge requests on its own. The forge
 * account it matches them by comes from their sign-in; without one the preference cannot apply.
 */
export function ReviewPreferences() {
  const preferences = usePreferences()
  const save = useSetPreferences()
  const reviews = preferences.data?.reviews
  return (
    <Panel description="Repository settings and a merge request's own No auto-review button come first; anyone can still ask for a review by mentioning the bot.">
      <div className="flex flex-col gap-3">
        <Switch
          label="Review my merge requests automatically"
          description="Off: Holtkeeper leaves one note on your new merge requests with a Start review button instead of reviewing every push."
          isSelected={reviews?.automatic ?? true}
          isDisabled={!reviews || save.isPending}
          onChange={(automatic) =>
            save.mutate(
              { reviews: { automatic } },
              {
                onSuccess: () => notify.success('Saved'),
                onError: (error) => notify.error('Not saved', messageOf(error)),
              },
            )
          }
        />
        {reviews && !reviews.gitlab ? (
          <Notice tone="warning" title="No GitLab account linked">
            Sign in with GitLab once so Holtkeeper can tell which merge requests are yours.
          </Notice>
        ) : reviews?.gitlab ? (
          <p className="text-xs text-muted">
            Applies to merge requests opened by{' '}
            <span className="mono">@{reviews.gitlab.username}</span>.
          </p>
        ) : null}
      </div>
    </Panel>
  )
}
