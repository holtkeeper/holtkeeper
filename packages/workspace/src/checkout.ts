import { mkdir, mkdtemp, readFile, readdir, rm, stat } from 'node:fs/promises'
import { hostname, tmpdir } from 'node:os'
import { join } from 'node:path'

import { type CommandRunner, runChecked } from '@holtkeeper/exec'

import { withMirrorLock } from './lock.ts'
import { sshCloneUrl, type SshTransport, withSshEnv } from './ssh.ts'

/** HTTP credentials for cloning, e.g. a GitLab token as `{ username: 'oauth2', password }`. */
export interface GitCredentials {
  username: string
  password: string
}

export interface CheckoutOptions {
  cloneUrl: string
  /** Branch, tag or commit; the remote's default branch when omitted. */
  ref?: string
  /** Sent only to the git processes that talk to the remote; never written to disk. */
  credentials?: GitCredentials
  /**
   * Clone and fetch over SSH instead (`cloneUrl` is turned into `git@host:path.git`, see
   * `sshCloneUrl`). Takes precedence over `credentials`. The key lives in a private temp file
   * only while each remote git call runs, never in git config.
   */
  ssh?: SshTransport
  /** Holds one bare mirror per repository; created when missing. */
  cacheDir: string
  runner: CommandRunner
  signal?: AbortSignal
  /** Parent of the per-checkout temporary directory. Default: the OS temp directory. */
  workDir?: string
  /**
   * Longest a clone or fetch may take before git is stopped. Default 20 minutes. A stalled
   * connection fails sooner: HTTP transfers slower than 1 KB/s for 2 minutes are aborted, and SSH
   * gives up on a peer that does not answer keepalives for a minute.
   */
  remoteTimeoutMs?: number
  log?: (line: string) => void
}

/** A working tree at one commit, private to its caller until `cleanup`. */
export interface Checkout {
  dir: string
  /** Full commit sha that is checked out. */
  sha: string
  /** The requested ref, or the default branch name when none was requested. */
  ref: string
  /** Removes the working tree; safe to call more than once. */
  cleanup(): Promise<void>
}

const usernameVariable = 'HOLTKEEPER_GIT_USERNAME'
const passwordVariable = 'HOLTKEEPER_GIT_PASSWORD'

// The helper reads the secret from the environment of the one git process, so it never shows up
// in argv, in the mirror's config or in the remote URL.
const credentialHelper = `!f() { test "$1" = get || exit 0; printf 'username=%s\\npassword=%s\\n' "$${usernameVariable}" "$${passwordVariable}"; }; f`

// Repository scripts can write the shared mirror's hooks and config; Holtkeeper's own git runs
// neither hooks nor an fsmonitor command from there. git has no network timeout of its own: without
// the low-speed limit a stalled HTTP connection hangs the fetch, and with it the mirror, for good.
const baseEnv = {
  GIT_TERMINAL_PROMPT: '0',
  GIT_ASKPASS: undefined,
  SSH_ASKPASS: undefined,
  GIT_CONFIG_COUNT: '4',
  GIT_CONFIG_KEY_0: 'core.hooksPath',
  GIT_CONFIG_VALUE_0: '/dev/null',
  GIT_CONFIG_KEY_1: 'core.fsmonitor',
  GIT_CONFIG_VALUE_1: 'false',
  GIT_CONFIG_KEY_2: 'http.lowSpeedLimit',
  GIT_CONFIG_VALUE_2: '1000',
  GIT_CONFIG_KEY_3: 'http.lowSpeedTime',
  GIT_CONFIG_VALUE_3: '120',
}

const REMOTE_TIMEOUT_MS = 20 * 60_000
/** Local git calls (rev-parse, worktree add, prune) on a slow shared volume still finish in this. */
const LOCAL_TIMEOUT_MS = 10 * 60_000

const remoteGit = (args: string[], credentials: GitCredentials | undefined) =>
  credentials
    ? {
        command: [
          'git',
          '-c',
          'credential.helper=',
          '-c',
          `credential.helper=${credentialHelper}`,
          ...args,
        ],
        env: {
          ...baseEnv,
          [usernameVariable]: credentials.username,
          [passwordVariable]: credentials.password,
        },
      }
    : { command: ['git', ...args], env: baseEnv }

/** Stable directory name for a repository's mirror; credentials in the URL do not change it. */
export function mirrorName(cloneUrl: string): string {
  const withoutAuth = cloneUrl.replace(/^([a-z+]+:\/\/)[^@/]*@/i, '$1')
  const hash = new Bun.CryptoHasher('sha256').update(withoutAuth).digest('hex').slice(0, 12)
  const tail =
    withoutAuth
      .replace(/\.git\/?$/, '')
      .split(/[/:]/)
      .filter(Boolean)
      .slice(-2)
      .join('-')
      .replace(/[^\w.-]/g, '_') || 'repo'
  return `${tail}-${hash}.git`
}

const exists = (path: string) =>
  stat(path).then(
    () => true,
    () => false,
  )

const LOCK_REASON = 'holtkeeper'
const ABANDONED_MS = 86_400_000

/**
 * Worktrees are added locked, because on a cache directory shared between hosts `git worktree
 * prune` would drop the metadata of other hosts' live worktrees, whose directories it cannot see.
 * Locks of ours older than a day belong to processes that died; unlocking them lets prune go.
 */
async function unlockAbandonedWorktrees(mirror: string, now = Date.now()): Promise<void> {
  const root = join(mirror, 'worktrees')
  for (const id of await readdir(root).catch(() => [] as string[])) {
    const lock = join(root, id, 'locked')
    const reason = await readFile(lock, 'utf8').catch(() => undefined)
    const at = reason?.startsWith(`${LOCK_REASON} `) ? Date.parse(reason.split(' ')[2] ?? '') : NaN
    if (Number.isFinite(at) && now - at > ABANDONED_MS) await rm(lock, { force: true })
  }
}

/**
 * Checks out `ref` of a remote repository into a fresh temporary directory. A bare mirror per
 * repository in `cacheDir` is cloned once and fetched (`--prune --tags`) on every call, so the
 * checkout has full history, every branch and every tag while only new objects cross the network.
 * The checkout is a git worktree of the mirror; `cleanup` removes it.
 */
export async function checkout(options: CheckoutOptions): Promise<Checkout> {
  const { credentials, cacheDir, runner, signal, ssh } = options
  const cloneUrl = ssh ? sshCloneUrl(options.cloneUrl, ssh.user) : options.cloneUrl
  const log = options.log ?? (() => {})
  const mirror = join(cacheDir, mirrorName(cloneUrl))
  const remoteTimeoutMs = options.remoteTimeoutMs ?? REMOTE_TIMEOUT_MS
  // The mirror lock (in this process too) and every git call honor `signal`, so an aborted job
  // stops its git and leaves the mirror to the next one instead of holding it while git hangs.
  const locked = <T>(task: () => Promise<T>, abortable = true) =>
    withMirrorLock(mirror, task, { log, ...(abortable && signal ? { signal } : {}) })
  const git = (args: string[], cwd: string) =>
    runChecked(runner, ['git', ...args], {
      cwd,
      env: baseEnv,
      timeoutMs: LOCAL_TIMEOUT_MS,
      ...(signal ? { signal } : {}),
    })
  const remote = (args: string[], cwd: string) => {
    const run = (command: string[], env: Record<string, string | undefined>) =>
      runChecked(runner, command, {
        cwd,
        env,
        timeoutMs: remoteTimeoutMs,
        ...(signal ? { signal } : {}),
      })
    if (ssh)
      return withSshEnv(ssh, options.workDir, (env) =>
        run(['git', '-c', 'credential.helper=', ...args], { ...baseEnv, ...env }),
      )
    const call = remoteGit(args, credentials)
    return run(call.command, call.env)
  }

  const { sha, ref, dir, temp } = await locked(async () => {
    await mkdir(cacheDir, { recursive: true })
    if (await exists(join(mirror, 'HEAD'))) {
      log(`fetching ${mirrorName(cloneUrl)}`)
      // Garbage collection must finish inside the lock, not detached after it.
      await remote(
        [
          '-c',
          'gc.autoDetach=false',
          '-c',
          'maintenance.autoDetach=false',
          'fetch',
          '--prune',
          '--tags',
          'origin',
        ],
        mirror,
      )
    } else {
      log(`cloning ${mirrorName(cloneUrl)}`)
      await rm(mirror, { recursive: true, force: true })
      try {
        await remote(['clone', '--mirror', '--quiet', cloneUrl, mirror], cacheDir)
      } catch (error) {
        await rm(mirror, { recursive: true, force: true })
        throw error
      }
    }

    const resolvedRef =
      options.ref ??
      (await git(['symbolic-ref', '--short', 'HEAD'], mirror)).stdout.trim().replace(/^heads\//, '')
    const commit = (
      await git(['rev-parse', '--verify', '--end-of-options', `${resolvedRef}^{commit}`], mirror)
    ).stdout.trim()

    await unlockAbandonedWorktrees(mirror)
    await git(['worktree', 'prune'], mirror)
    const parent = await mkdtemp(join(options.workDir ?? tmpdir(), 'holtkeeper-checkout-'))
    const worktree = join(parent, 'repo')
    const reason = `${LOCK_REASON} ${hostname()} ${new Date().toISOString()}`
    try {
      await git(
        ['worktree', 'add', '--detach', '--quiet', '--lock', '--reason', reason, worktree, commit],
        mirror,
      )
    } catch (error) {
      await rm(parent, { recursive: true, force: true })
      throw error
    }
    log(`checked out ${resolvedRef} at ${commit.slice(0, 12)}`)
    return { sha: commit, ref: resolvedRef, dir: worktree, temp: parent }
  })

  let cleaned: Promise<void> | undefined
  return {
    dir,
    sha,
    ref,
    cleanup() {
      // Cleanup runs after an abort as well, so it ignores `signal`.
      const local = { cwd: mirror, env: baseEnv, timeoutMs: LOCAL_TIMEOUT_MS }
      cleaned ??= locked(async () => {
        await runner
          .run(['git', 'worktree', 'remove', '--force', '--force', dir], local)
          .catch(() => undefined)
        await rm(temp, { recursive: true, force: true })
        await runner.run(['git', 'worktree', 'prune'], local).catch(() => undefined)
      }, false)
      return cleaned
    },
  }
}
