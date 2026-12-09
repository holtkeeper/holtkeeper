import { afterAll, beforeAll, describe, expect, test } from 'bun:test'
import { chmod, mkdir, mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { type CommandRunner, localRunner, runChecked } from '@holtkeeper/exec'
import { generateKeyPair } from '@holtkeeper/ssh-keys'

import { checkout } from '../src/index.ts'

const isolated = {
  GIT_CONFIG_GLOBAL: '/dev/null',
  GIT_CONFIG_NOSYSTEM: '1',
  GIT_AUTHOR_NAME: 'Test',
  GIT_AUTHOR_EMAIL: 'test@example.com',
  GIT_COMMITTER_NAME: 'Test',
  GIT_COMMITTER_EMAIL: 'test@example.com',
}

const git = (cwd: string, ...args: string[]) =>
  runChecked(localRunner, ['git', ...args], { cwd, env: isolated })

// Stands in for OpenSSH: checks the arguments and key files git passes, then runs the requested
// git-upload-pack against a local directory instead of a remote host.
const fakeSsh = `#!/bin/sh
printf '%s\\n' "$*" >> "$FAKE_SSH_LOG"
key=""; known=""; strict=""; only=""
while [ $# -gt 0 ]; do
  case "$1" in
    -i) key="$2"; shift 2 ;;
    -o)
      case "$2" in
        UserKnownHostsFile=*) known="\${2#UserKnownHostsFile=}" ;;
        StrictHostKeyChecking=yes) strict=1 ;;
        IdentitiesOnly=yes) only=1 ;;
      esac
      shift 2 ;;
    -F|-p) shift 2 ;;
    -*) shift ;;
    *) break ;;
  esac
done
[ "$1" = "git@example.test" ] || { echo "unexpected host $1" >&2; exit 2; }
[ -n "$strict" ] && [ -n "$only" ] || { echo "missing options" >&2; exit 3; }
mode=$(stat -c %a "$key" 2>/dev/null || stat -f %Lp "$key")
[ "$mode" = "600" ] || { echo "key mode $mode" >&2; exit 4; }
grep -q 'BEGIN OPENSSH PRIVATE KEY' "$key" || { echo "no key" >&2; exit 5; }
grep -q '^example.test ' "$known" || { echo "no pinned host" >&2; exit 6; }
eval "set -- $2"
exec "$1" "$FAKE_SSH_ROOT/$2"
`

const tools = Boolean(Bun.which('git'))

describe.skipIf(!tools)('checkout over SSH with real git', () => {
  let root: string
  let runner: CommandRunner
  const log = () => join(root, 'ssh.log')
  const hostKey = generateKeyPair({ type: 'ed25519' })
  const ssh = {
    privateKey: generateKeyPair({ type: 'ed25519' }).privateKey,
    knownHosts: `example.test ${hostKey.publicKey}\n`,
  }

  beforeAll(async () => {
    root = await mkdtemp(join(tmpdir(), 'holtkeeper-ws-ssh-'))
    const bin = join(root, 'bin')
    await mkdir(bin)
    await Bun.write(join(bin, 'ssh'), fakeSsh)
    await chmod(join(bin, 'ssh'), 0o755)
    const work = join(root, 'work')
    await Bun.write(join(work, 'a.txt'), 'one\n')
    await git(work, 'init', '-q', '-b', 'main')
    await git(work, 'add', '.')
    await git(work, 'commit', '-q', '-m', 'init')
    await mkdir(join(root, 'srv', 'games'), { recursive: true })
    await git(root, 'clone', '-q', '--bare', work, join(root, 'srv', 'games', 'a.git'))
    const env = {
      ...isolated,
      PATH: `${bin}:${process.env['PATH'] ?? ''}`,
      FAKE_SSH_LOG: log(),
      FAKE_SSH_ROOT: join(root, 'srv'),
    }
    runner = {
      run: (command, options) =>
        localRunner.run(command, { ...options, env: { ...env, ...options.env } }),
    }
  })

  afterAll(async () => {
    await rm(root, { recursive: true, force: true })
  })

  test('clones and fetches over the SSH command', async () => {
    const options = {
      cloneUrl: 'https://example.test/games/a.git',
      ssh,
      cacheDir: join(root, 'cache'),
      workDir: root,
      runner,
    }
    const tree = await checkout(options)
    try {
      expect(tree.ref).toBe('main')
      expect(await Bun.file(join(tree.dir, 'a.txt')).text()).toBe('one\n')
    } finally {
      await tree.cleanup()
    }
    const again = await checkout(options)
    await again.cleanup()
    const calls = (await Bun.file(log()).text()).trim().split('\n')
    expect(calls).toHaveLength(2)
    for (const call of calls) {
      expect(call).toContain('git@example.test')
      expect(call).toContain("git-upload-pack 'games/a.git'")
    }
    const leftovers = await Array.fromAsync(
      new Bun.Glob('holtkeeper-key-*').scan({ cwd: root, onlyFiles: false }),
    )
    expect(leftovers).toEqual([])
  })
})
