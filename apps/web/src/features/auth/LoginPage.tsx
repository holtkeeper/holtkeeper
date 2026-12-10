import type { AuthInfo } from '@holtkeeper/api'
import { useState } from 'react'

import { signInUrl, takeSignInProblem } from '../../lib/signin-errors.ts'
import { Notice, buttonClass } from '../../ui/index.ts'
import { AuthCard } from './AuthCard.tsx'
import { GitLabMark } from './GitLabMark.tsx'

function readProblem() {
  const { problem, cleanUrl } = takeSignInProblem(window.location.href)
  if (problem) window.history.replaceState(window.history.state, '', cleanUrl)
  return problem
}

/**
 * Sign-in page: one button per sign-in method (GitLab), coming back to the page that was open,
 * and the reason the last sign-in failed when the server sent one in `?signin=`.
 */
export function LoginPage({ auth }: { auth: AuthInfo }) {
  const [problem] = useState(readProblem)
  const returnTo = `${window.location.pathname}${window.location.search}${window.location.hash}`

  return (
    <AuthCard title="Sign in to Holtkeeper" subtitle="Keeps every repository in shape">
      <div className="flex flex-col gap-4">
        {problem ? (
          <Notice tone="danger" title={problem.title}>
            {problem.body}
          </Notice>
        ) : null}

        {auth.methods.map((method) => (
          <a
            key={method.id}
            href={signInUrl(method.url, returnTo)}
            className={buttonClass('primary', 'lg', 'w-full')}
          >
            <GitLabMark className="size-4" />
            Continue with {method.label}
          </a>
        ))}

        {auth.methods.length === 0 ? (
          <Notice title="No sign-in methods">
            This server signs people in outside Holtkeeper. Ask your administrator how to get
            access.
          </Notice>
        ) : (
          <p className="text-center text-xs text-muted">
            Your repositories and what you may do in them follow your GitLab roles.
          </p>
        )}
      </div>
    </AuthCard>
  )
}
