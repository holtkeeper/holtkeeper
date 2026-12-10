import type { ExternalFiles } from '@holtkeeper/agent'

import { dependencyPath } from './dependency-path.ts'
import { type PackageToolsContext, packagesToolset } from './tools/packages.ts'

/** Paths of a published package that hold declarations or build output, not its source. */
const BUILT = /(^|\/)(dist|lib|build|out|types|typings|esm|cjs|umd)\/|\.d\.[cm]?ts$|\.min\.js$/

const NOT_INSTALLED = 'Dependencies are not installed in this checkout'

/**
 * `ExternalFiles` over the package tools: a read of a file inside a dependency the checkout does
 * not hold is answered from the package index at the version the task's repository uses (the
 * API for a package folder, its `package.json`, declarations and build output; the source file
 * otherwise), and a search there gets the calls to make instead. Without the docs of the library
 * index every read is answered with the API.
 */
export function externalFiles(context: PackageToolsContext): ExternalFiles {
  const tools = new Map(packagesToolset(context).tools.map((tool) => [tool.name, tool]))
  const call = async (name: string, input: Record<string, unknown>) => {
    const tool = tools.get(name)
    if (!tool) return undefined
    try {
      return {
        text: await tool.run(input, { dir: process.cwd(), signal: new AbortController().signal }),
      }
    } catch (error) {
      return { error: error instanceof Error ? error.message : String(error) }
    }
  }
  const source = tools.has('package_source')

  return {
    async read(path, lines) {
      const found = dependencyPath(path)
      if (!found?.package) return undefined
      const base = {
        package: found.package,
        ecosystem: found.ecosystem,
        ...(found.version && { version: found.version }),
      }
      const vendored = found.ecosystem === 'Go' && !found.version
      const api =
        !source ||
        vendored ||
        !found.rest ||
        found.rest === 'package.json' ||
        (found.ecosystem === 'npm' && BUILT.test(found.rest))
      const [name, input] = api
        ? (['package_api', base] as const)
        : ([
            'package_source',
            {
              ...base,
              path: found.rest,
              ...(lines?.offset && { start: lines.offset }),
              ...(lines?.offset && lines.limit && { end: lines.offset + lines.limit - 1 }),
            },
          ] as const)
      const answer = await call(name, input)
      if (answer === undefined) return undefined
      if ('error' in answer)
        return `${NOT_INSTALLED}, so \`${path}\` does not exist, and Holtkeeper's package index has nothing for it either: ${answer.error}`
      const { text } = answer
      return [
        `${NOT_INSTALLED}, so \`${path}\` does not exist. This is ${found.package} from Holtkeeper's package index instead (${name} ${JSON.stringify(input)}); call the package tools for more of it.`,
        text,
      ].join('\n\n')
    },
    hint(path) {
      const found = dependencyPath(path)
      if (!found) return undefined
      if (!found.package)
        return `${NOT_INSTALLED}, so there is nothing to find under \`${path}\`. Call find_packages for a package or export by name, then package_api${source ? ', package_source' : ''} for it.`
      const name = JSON.stringify(found.package)
      return `${NOT_INSTALLED}, so there is nothing under \`${path}\`. For ${found.package} call package_api { "package": ${name} } for its API${
        source
          ? `, package_source { "package": ${name}${found.rest && !(found.ecosystem === 'npm' && BUILT.test(found.rest)) ? `, "path": ${JSON.stringify(found.rest)}` : ''} } for its code`
          : ''
      } and package_usage for how repositories use it.`
    },
  }
}
