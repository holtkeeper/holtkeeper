import { chmod, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

/** SSH transport for clone and fetch. Key material is written only to a private temp dir per git call. */
export interface SshTransport {
  /** Unencrypted OpenSSH private key. */
  privateKey: string
  /** `known_hosts` contents with the pinned host keys; hosts not in it are refused. */
  knownHosts: string
  /** SSH user. Default `git`. */
  user?: 'git'
}

/**
 * The SSH form of a clone URL: `https://host/path.git` becomes `git@host:path.git`. URLs that
 * already use SSH (`ssh://` or `user@host:path`) are returned unchanged. A port or path prefix of
 * the HTTPS URL is dropped, because SSH endpoints rarely share them; pass the SSH URL directly then.
 */
export function sshCloneUrl(cloneUrl: string, user = 'git'): string {
  if (/^ssh:\/\//i.test(cloneUrl) || /^[\w.-]+@[^:/]+:/.test(cloneUrl)) return cloneUrl
  const url = new URL(cloneUrl)
  if (url.protocol !== 'https:' && url.protocol !== 'http:')
    throw new Error(`cannot derive an SSH URL from ${url.protocol} clone URLs`)
  const path = url.pathname.replace(/^\/+/, '').replace(/\/+$/, '')
  return `${user}@${url.hostname}:${path.endsWith('.git') ? path : `${path}.git`}`
}

const quote = (value: string) => `'${value.replaceAll("'", `'\\''`)}'`

/**
 * The `GIT_SSH_COMMAND` that uses only `keyFile`, trusts only hosts in `knownHostsFile` and gives
 * up on a host that does not connect within 30 s or stops answering keepalives for a minute.
 */
export function gitSshCommand(keyFile: string, knownHostsFile: string): string {
  return [
    'ssh',
    '-i',
    quote(keyFile),
    '-o',
    'IdentitiesOnly=yes',
    '-o',
    `UserKnownHostsFile=${quote(knownHostsFile)}`,
    '-o',
    'StrictHostKeyChecking=yes',
    '-o',
    'BatchMode=yes',
    '-o',
    'ConnectTimeout=30',
    '-o',
    'ServerAliveInterval=15',
    '-o',
    'ServerAliveCountMax=4',
    '-F',
    '/dev/null',
  ].join(' ')
}

const withNewline = (text: string) => (text.endsWith('\n') ? text : `${text}\n`)

/** A directory only the current user can read, holding secrets for one git call. */
async function privateDir<T>(parent: string | undefined, task: (dir: string) => Promise<T>) {
  const dir = await mkdtemp(join(parent ?? tmpdir(), 'holtkeeper-key-'))
  try {
    await chmod(dir, 0o700)
    return await task(dir)
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
}

const writePrivate = async (path: string, content: string) => {
  await writeFile(path, withNewline(content), { mode: 0o600 })
  await chmod(path, 0o600)
}

/**
 * Runs `task` with environment variables that make git use `ssh` for the remote; the key and
 * known hosts files exist only while `task` runs.
 */
export function withSshEnv<T>(
  ssh: SshTransport,
  parent: string | undefined,
  task: (env: Record<string, string>) => Promise<T>,
): Promise<T> {
  return privateDir(parent, async (dir) => {
    const key = join(dir, 'id')
    const knownHosts = join(dir, 'known_hosts')
    await writePrivate(key, ssh.privateKey)
    await writePrivate(knownHosts, ssh.knownHosts)
    return task({ GIT_SSH_COMMAND: gitSshCommand(key, knownHosts), GIT_SSH_VARIANT: 'ssh' })
  })
}
