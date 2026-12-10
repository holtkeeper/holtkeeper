import { ToolError } from '@holtkeeper/agent-tools'
import { isGoModuleName, sameVersion } from '@holtkeeper/libraries'
import type { LibraryVersionRecord } from '@holtkeeper/store'

import { dependencyPath, isGoFile } from '../dependency-path.ts'

/** A `package_location` argument split into the package, the path below it and a version. */
export interface PackageSpecifier {
  /** npm package name, or a Go package or module import path, as it was written. */
  name: string
  /** The ecosystem `name` belongs to: the `ecosystem` option, else what the input looks like. */
  ecosystem: 'npm' | 'Go'
  /**
   * npm: the path below the package (`button` of `@acme/ui/button`), `''` for the package itself.
   * Go: a file inside the package folder named by a module cache or `vendor/` path, else `''`.
   * A stack trace's `:line:column`, `?query` and `#hash` suffix is never part of it.
   */
  rest: string
  /** The version as written (`1.2.0`, `v1.2.0`, a tag, `latest` or `head`), not normalized. */
  version?: string
}

const PATH = /^[\w.@~+-]+(\/[\w.@~+-]+)*$/
const VERSION = /^[\w.@/+~-]+$/

/** npm names whose first element is dotted like a host (`chart.js/auto`) are not Go paths. */
const looksGo = (path: string) =>
  isGoModuleName(path) && !/\.(js|mjs|cjs|ts|css|json)$/i.test(path.split('/')[0] ?? '')

const conflict = (input: string, inside: string, given: string) =>
  new ToolError(
    `\`${input}\` names version ${inside} but \`version\` is ${given}; pass one of them.`,
  )

const checkedRest = (input: string, rest: string) => {
  const parts = rest.split('/').filter(Boolean)
  if (parts.includes('..') || rest.startsWith('/'))
    throw new ToolError(`\`${input}\`: a path below a package may not start with / or hold ..`)
  return parts.join('/')
}

const withVersion = (spec: PackageSpecifier, input: string, given: string | undefined) => {
  const wanted = given?.trim() || undefined
  if (spec.version && wanted && !sameVersion(spec.version, wanted) && spec.version !== wanted)
    throw conflict(input, spec.version, wanted)
  const version = wanted ?? spec.version
  return { ...spec, ...(version ? { version } : {}) }
}

const plain = (spec: PackageSpecifier, input: string): PackageSpecifier => {
  if (!PATH.test(spec.name) || (spec.rest && !PATH.test(spec.rest)))
    throw new ToolError(
      `\`${input}\` holds characters no package name or import path has; pass letters, digits and . _ - ~ + @ / only.`,
    )
  if (spec.version && !VERSION.test(spec.version))
    throw new ToolError(`\`${spec.version}\` is not a version or tag.`)
  return spec
}

/**
 * What a `package_location` `package` argument names: a package, an import path below it, a Go
 * package path, `name@version`, or a file path under `node_modules`, the Go module cache or
 * `vendor/`, where a stack trace's `:line:column` is dropped. npm names split deterministically
 * (`@scope/name` or `name`, then the rest); a Go path is kept whole, the index finds its module.
 * Throws `ToolError` for paths that name no package (`node_modules/.bin`, globs), a lone
 * `@scope`, `..` segments, absolute and relative paths, URLs, characters no package path has,
 * an `options.ecosystem` the dependency path contradicts and a version in `package` that differs
 * from `options.version`.
 */
export function splitSpecifier(
  input: string,
  options: { version?: string | undefined; ecosystem?: 'npm' | 'Go' | undefined } = {},
): PackageSpecifier {
  return plain(parse(input, options), input)
}

function parse(
  input: string,
  options: { version?: string | undefined; ecosystem?: 'npm' | 'Go' | undefined },
): PackageSpecifier {
  const raw = input.trim().replaceAll('\\', '/')
  if (/^[a-z][a-z0-9+.-]*:\/\//i.test(raw))
    throw new ToolError(`\`${input}\` is a URL; pass a package name or import path.`)
  const value = raw.replace(/[?#].*$/, '').replace(/:\d+(:\d+)?$/, '')
  if (/(^|\/)node_modules\/|(^|\/)pkg\/mod\/|^vendor\//.test(value)) {
    const found = dependencyPath(value)
    if (!found?.package)
      throw new ToolError(
        `\`${input}\` names no package (a tool folder such as .bin, or a glob); pass the package name.`,
      )
    if (options.ecosystem && options.ecosystem !== found.ecosystem)
      throw new ToolError(
        `\`${input}\` is a path into a ${found.ecosystem} dependency, but \`ecosystem\` is ${options.ecosystem}; drop \`ecosystem\`.`,
      )
    let name = found.package
    let rest = checkedRest(input, found.rest)
    if (found.ecosystem === 'Go' && found.version && rest) {
      const parts = rest.split('/')
      const file = isGoFile(parts.at(-1) ?? '') ? parts.pop() : undefined
      name = [name, ...parts].join('/')
      rest = file ?? ''
    }
    return withVersion(
      {
        name,
        ecosystem: found.ecosystem,
        rest,
        ...(found.version ? { version: found.version } : {}),
      },
      input,
      options.version,
    )
  }
  if (value.startsWith('/') || /^[a-z]:\//i.test(value))
    throw new ToolError(`\`${input}\` is an absolute path; pass a package name or import path.`)
  if (value.startsWith('.'))
    throw new ToolError(
      `\`${input}\` is a relative path; pass a package name or import path, not a relative path or URL.`,
    )
  const go = /^((?!@)[^@\s]+)@(v[^/\s]+)(\/.*)?$/.exec(value)
  if (go && options.ecosystem !== 'npm' && (options.ecosystem === 'Go' || looksGo(go[1] ?? ''))) {
    const name = `${go[1] ?? ''}${(go[3] ?? '').replace(/\/+$/, '')}`
    checkedRest(input, name)
    return withVersion(
      { name, ecosystem: 'Go', rest: '', version: go[2] ?? '' },
      input,
      options.version,
    )
  }
  const at = value.lastIndexOf('@')
  const [path, inside] = at > 0 ? [value.slice(0, at), value.slice(at + 1)] : [value, undefined]
  if (inside !== undefined && (!inside || inside.includes('/')))
    throw new ToolError(`\`${input}\`: write the version last, as name@1.2.3 or name/path@1.2.3.`)
  const ecosystem = options.ecosystem ?? (looksGo(path) ? 'Go' : 'npm')
  const versioned = (spec: PackageSpecifier) =>
    withVersion(inside ? { ...spec, version: inside } : spec, input, options.version)
  if (ecosystem === 'Go') {
    const name = path.replace(/\/+$/, '')
    checkedRest(input, name)
    return versioned({ name, ecosystem, rest: '' })
  }
  const parts = path.split('/')
  const scoped = path.startsWith('@')
  if (scoped && (parts.length < 2 || !parts[1]))
    throw new ToolError(`\`${input}\` is a scope, not a package; pass @scope/name.`)
  const name = scoped ? `${parts[0]}/${parts[1]}` : (parts[0] ?? '')
  if (!name || name.includes('..')) throw new ToolError(`\`${input}\` is not a package name.`)
  const rest = checkedRest(input, parts.slice(scoped ? 2 : 1).join('/'))
  return versioned({ name, ecosystem, rest })
}

/** The package name of a `package_location` argument for usage statistics; the input on bad input. */
export function specifierSubject(input: string): string {
  try {
    return splitSpecifier(input).name
  } catch {
    return input
  }
}

/** Why `libraryVersion` chose its version. */
export type LibraryVersionSource = 'requested' | 'used' | 'latest' | 'newest'

/**
 * The indexed version of a third-party library `package_location` shows: the requested one,
 * else the one `consumer` (`forge:path`) resolves, else the registry's latest, else the highest
 * indexed. `undefined` when nothing is indexed or the requested version is not.
 */
export function libraryVersion(
  records: LibraryVersionRecord[],
  query: { requested?: string | undefined; consumer?: string | undefined },
): { record: LibraryVersionRecord; source: LibraryVersionSource } | undefined {
  const wanted = query.requested?.trim()
  if (wanted && wanted !== 'latest' && wanted !== 'head') {
    const record = records.find((item) => sameVersion(item.version, wanted))
    return record ? { record, source: 'requested' } : undefined
  }
  const { consumer } = query
  const used =
    consumer && !wanted ? records.find((item) => item.usedBy.includes(consumer)) : undefined
  if (used) return { record: used, source: 'used' }
  const latest = records.find((item) => item.roles.includes('latest'))
  if (latest) return { record: latest, source: 'latest' }
  const newest = records[0]
  return newest ? { record: newest, source: 'newest' } : undefined
}

/** The labels a `package_location` answer uses, in the order they are printed. */
export type LocationLabel =
  | 'Version'
  | 'Repository'
  | 'Folder'
  | 'Ref'
  | 'Manifest'
  | 'Entry point'
  | 'Path'
  | 'Published file'
  | 'Symbol'
  | 'Import'
  | 'Docs'

/** One piece of a field: text, a bare URL printed as `<url>`, and text after it. */
export interface LocationItem {
  /** Printed first. */
  text?: string
  /** Printed bare between `<` and `>`; the caller passes only URLs safe to print that way. */
  url?: string
  /** Printed after the URL. */
  after?: string
}

/** Where a package lives, as `package_location` found it, before it is rendered. */
export interface PackageLocation {
  /** Name shown in the heading: the package, or the Go package import path. */
  name: string
  /** The version shown in the heading: an indexed version or `head`; absent when none is known. */
  version?: string
  /** Whether the package is published by the organization's repositories or a third party. */
  owner: 'organization' | 'third-party'
  /** The package's ecosystem. */
  ecosystem: 'npm' | 'Go'
  /** The fields to print; a fact that is not known is an `unknown` item, never left out. */
  fields: { label: LocationLabel; items: LocationItem[] }[]
  /** Whole lines printed after the fields, in order. */
  notes: string[]
}

/** A field value for a fact Holtkeeper does not know, with the reason. */
export const unknown = (reason: string): LocationItem => ({ text: `unknown (${reason})` })

const item = (value: LocationItem) =>
  [value.text, value.url ? `<${value.url}>` : undefined, value.after].filter(Boolean).join(' ')

/**
 * `location` as Markdown: a heading, one `Label: value` line per field in `LocationLabel`
 * order (several items joined with ` · `, URLs bare between `<` and `>`), then the notes. A field
 * with no items is left out: it is how a caller says the label does not apply to this package.
 */
export function renderLocation(location: PackageLocation): string {
  const order: LocationLabel[] = [
    'Version',
    'Repository',
    'Folder',
    'Ref',
    'Manifest',
    'Entry point',
    'Path',
    'Published file',
    'Symbol',
    'Import',
    'Docs',
  ]
  const fields = location.fields
    .filter((field) => field.items.length)
    .toSorted((a, b) => order.indexOf(a.label) - order.indexOf(b.label))
  return [
    `# ${location.name}${location.version ? ` ${location.version}` : ''} (${location.owner}, ${location.ecosystem})`,
    ...fields.map((field) => `${field.label}: ${field.items.map(item).join(' · ')}`),
    ...location.notes,
  ].join('\n')
}
