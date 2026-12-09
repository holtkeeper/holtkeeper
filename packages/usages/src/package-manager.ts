import { join } from 'node:path'

/** JavaScript package managers installs know how to drive. */
export type PackageManager = 'npm' | 'bun' | 'pnpm' | 'yarn-classic' | 'yarn-berry'

/** Lockfile family, before telling yarn classic and berry apart. */
export type LockfileKind = 'npm' | 'bun' | 'pnpm' | 'yarn'

/**
 * Tells yarn berry (2+) from classic: berry when `.yarnrc.yml` sits in the project directory or
 * `packageManager` names `yarn@2` or later. Only the project directory itself is inspected.
 */
async function isYarnBerry(projectDir: string, packageManagerField: unknown) {
  if (typeof packageManagerField === 'string') {
    const match = /^yarn@(\d+)/.exec(packageManagerField)
    if (match) return Number(match[1]) >= 2
  }
  return Bun.file(join(projectDir, '.yarnrc.yml')).exists()
}

/** Resolves the package manager for a lockfile of the given kind in `projectDir`. */
export async function detectPackageManager(
  kind: LockfileKind,
  projectDir: string,
  packageManagerField?: unknown,
): Promise<PackageManager> {
  if (kind !== 'yarn') return kind
  return (await isYarnBerry(projectDir, packageManagerField)) ? 'yarn-berry' : 'yarn-classic'
}

/**
 * Environment that turns lifecycle scripts off for every package manager, nested npm calls (git
 * dependencies) and Yarn Berry, which has no flag for it. Yarn ignores a `yarnPath` release
 * checked into the repository and npm a `git` binary its `.npmrc` names, so no repository file
 * runs as the package manager. Corepack downloads the pinned manager without asking.
 */
export const noScriptsEnv: Readonly<Record<string, string>> = {
  COREPACK_ENABLE_DOWNLOAD_PROMPT: '0',
  YARN_ENABLE_SCRIPTS: 'false',
  YARN_IGNORE_PATH: '1',
  npm_config_ignore_scripts: 'true',
  npm_config_git: 'git',
}
