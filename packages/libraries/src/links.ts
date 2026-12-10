import type { LibraryRepository } from '@holtkeeper/store'

import { encodeRef } from './tags.ts'

/**
 * `value` normalized (`URL.href`: lower-case host, `/` for an empty path) when it is a public
 * https URL that is safe to print between `<` and `>`: no credentials, whitespace, control
 * characters or angle brackets, and a dotted host name that is no IP address and no local name
 * (`localhost`, `.local`, `.internal`, ...); `undefined` for anything else.
 */
export function safeWebUrl(value: string | undefined): string | undefined {
  if (
    !value ||
    /[\s<>"\\]/.test(value) ||
    Array.from({ length: value.length }, (_, index) => value.charCodeAt(index)).some(
      (code) => code < 32 || code === 127,
    )
  )
    return undefined
  try {
    const url = new URL(value)
    const host = url.hostname
    if (
      url.protocol !== 'https:' ||
      url.username ||
      url.password ||
      !host.includes('.') ||
      host.startsWith('[') ||
      /^[\d.]+$/.test(host) ||
      /\.(localhost|local|internal|lan|home\.arpa)$/.test(host)
    )
      return undefined
    return url.href
  } catch {
    return undefined
  }
}

/** What `repositoryWebUrl` links: a folder (`tree`) or a file (`blob`, at `line` when given). */
export interface RepositoryLinkTarget {
  kind: 'tree' | 'blob'
  /** Tag or commit; without one only the repository root (`tree` with no `path`) is linked. */
  ref?: string
  /** Path relative to the repository root; `''` or `.` for the root. */
  path?: string
  line?: number
}

const SEGMENT = /^[\w.-]+$/

const hosts: Record<
  string,
  {
    owners: 'one' | 'nested'
    link: (
      t: Required<Pick<RepositoryLinkTarget, 'kind' | 'ref'>> & { path: string; line?: number },
    ) => string
  }
> = {
  'github.com': {
    owners: 'one',
    link: (t) =>
      `/${t.kind}/${encodeRef(t.ref)}${t.path ? `/${t.path}` : ''}${t.line && t.kind === 'blob' ? `#L${t.line}` : ''}`,
  },
  'gitlab.com': {
    owners: 'nested',
    link: (t) =>
      `/-/${t.kind}/${encodeRef(t.ref)}${t.path ? `/${t.path}` : ''}${t.line && t.kind === 'blob' ? `#L${t.line}` : ''}`,
  },
  'bitbucket.org': {
    owners: 'one',
    link: (t) =>
      `/src/${encodeRef(t.ref)}${t.path ? `/${t.path}` : ''}${t.line && t.kind === 'blob' ? `#lines-${t.line}` : ''}`,
  },
}

/**
 * Web link to a folder or file of a third-party repository on github.com, gitlab.com or
 * bitbucket.org at a tag or commit, built without a request; `undefined` for other hosts, owner
 * or name segments outside `[\w.-]`, a path with `..`, or a path without a `ref`.
 */
export function repositoryWebUrl(
  repository: Pick<LibraryRepository, 'host' | 'path'>,
  target: RepositoryLinkTarget,
): string | undefined {
  const host = hosts[repository.host.toLowerCase()]
  if (!host) return undefined
  const segments = repository.path.split('/')
  if (
    segments.length < 2 ||
    (host.owners === 'one' && segments.length !== 2) ||
    !segments.every((part) => SEGMENT.test(part) && part !== '.' && part !== '..')
  )
    return undefined
  const parts = (target.path ?? '').split('/').filter((part) => part && part !== '.')
  if (parts.includes('..')) return undefined
  const base = `https://${repository.host.toLowerCase()}/${repository.path}`
  if (!target.ref) return parts.length || target.kind === 'blob' ? undefined : base
  return `${base}${host.link({
    kind: target.kind,
    ref: target.ref,
    path: parts.map(encodeURIComponent).join('/'),
    ...(target.line ? { line: target.line } : {}),
  })}`
}
