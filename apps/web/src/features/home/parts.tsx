import { Link, useNavigate } from '@tanstack/react-router'
import type { MouseEvent, ReactNode } from 'react'

import { messageOf } from '../../api/client.ts'
import { parseRepoKey, repoSplat, splitRepoPath } from '../../lib/repo.ts'
import { Count, notify } from '../../ui/index.ts'

export const repoPath = (key: string) => key.slice(key.indexOf(':') + 1)

export const percent = (share: number) => `${Math.round(share * 100)}%`

export const onError = (title: string) => (error: Error) => notify.error(title, messageOf(error))

export const dateLine = new Intl.DateTimeFormat('en', {
  weekday: 'long',
  month: 'long',
  day: 'numeric',
})

/** A link to a server-built panel path (query string included) that the router follows. */
export function HrefLink({
  href,
  className,
  children,
  ...rest
}: {
  href: string
  className?: string
  children: ReactNode
  'aria-label'?: string
  title?: string
}) {
  const navigate = useNavigate()
  const onClick = (event: MouseEvent<HTMLAnchorElement>) => {
    if (event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey)
      return
    event.preventDefault()
    void navigate({ href })
  }
  return (
    <a href={href} onClick={onClick} className={className} {...rest}>
      {children}
    </a>
  )
}

export function Section({
  title,
  count,
  caption,
  actions,
  className = '',
  children,
}: {
  title: string
  count?: number
  caption?: ReactNode
  actions?: ReactNode
  className?: string
  children: ReactNode
}) {
  return (
    <section
      aria-label={title}
      className={`flex min-w-0 flex-col rounded-[10px] border border-line bg-sunk ${className}`}
    >
      <header className="flex min-h-[46px] flex-wrap items-center gap-2 border-b border-line px-3.5 py-2.5">
        <h2 className="text-[13px] font-semibold">{title}</h2>
        {count === undefined ? null : <Count>{count}</Count>}
        {caption ? <span className="text-xs text-muted">{caption}</span> : null}
        {actions ? <div className="ms-auto flex items-center gap-2">{actions}</div> : null}
      </header>
      {children}
    </section>
  )
}

/** A repository key as its path, namespace muted, linking to its hub. */
export function RepoName({ repo, tab }: { repo: string; tab?: 'rules' }) {
  const ref = parseRepoKey(repo)
  if (!ref) return <span className="mono truncate">{repoPath(repo)}</span>
  const { namespace, name } = splitRepoPath(ref.path)
  return (
    <Link
      to="/repos/$"
      params={{ _splat: repoSplat(ref) }}
      {...(tab ? { search: { tab } } : {})}
      className="mono min-w-0 truncate hover:underline"
      title={repo}
    >
      <span className="text-muted">{namespace}</span>
      <span className="font-medium">{name}</span>
    </Link>
  )
}
