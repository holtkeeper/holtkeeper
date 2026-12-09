import { afterEach, beforeEach, expect, test } from 'bun:test'
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { createFakeRunner } from '@holtkeeper/exec/testing'

import { frozenInstallCommand, installDependencies } from './install.ts'
import type { PackageManager } from './package-manager.ts'

let dir: string

beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), 'usages-install-'))
})

afterEach(() => rm(dir, { recursive: true, force: true }))

test('every package manager installs without lifecycle scripts', () => {
  const managers: PackageManager[] = ['npm', 'bun', 'pnpm', 'yarn-classic']
  for (const manager of managers)
    expect(frozenInstallCommand(manager)).toContain('--ignore-scripts')
  expect(frozenInstallCommand('yarn-berry')).toEqual(['yarn', 'install', '--immutable'])
})

test('installs from the lockfile only when node_modules is missing', async () => {
  const { runner, calls } = createFakeRunner(() => ({ exitCode: 0 }))
  expect(await installDependencies({ dir, runner })).toEqual({
    status: 'skipped',
    reason: 'no package.json',
  })
  await writeFile(join(dir, 'package.json'), '{"packageManager":"pnpm@9.12.0"}')
  expect(await installDependencies({ dir, runner })).toEqual({
    status: 'skipped',
    reason: 'no lockfile',
  })
  await writeFile(join(dir, 'pnpm-lock.yaml'), 'lockfileVersion: 9.0\n')
  expect(await installDependencies({ dir, runner })).toEqual({
    status: 'installed',
    command: ['pnpm', 'install', '--frozen-lockfile', '--ignore-scripts', '--ignore-pnpmfile'],
  })
  expect(calls[0]?.options).toMatchObject({
    cwd: dir,
    env: { npm_config_ignore_scripts: 'true', YARN_ENABLE_SCRIPTS: 'false' },
  })
  await mkdir(join(dir, 'node_modules'))
  expect(await installDependencies({ dir, runner })).toEqual({
    status: 'skipped',
    reason: 'node_modules exists',
  })
  expect(calls).toHaveLength(1)
})

test('Yarn Berry gets scripts turned off through the environment', async () => {
  await writeFile(join(dir, 'package.json'), '{"packageManager":"yarn@4.5.0"}')
  await writeFile(join(dir, 'yarn.lock'), '__metadata:\n  version: 8\n')
  const { runner, calls } = createFakeRunner(() => ({ exitCode: 0 }))
  expect(await installDependencies({ dir, runner })).toEqual({
    status: 'installed',
    command: ['yarn', 'install', '--immutable'],
  })
  expect(calls[0]?.options).toMatchObject({ env: { YARN_ENABLE_SCRIPTS: 'false' } })
})

test('retries an install that failed on the network once', async () => {
  await writeFile(join(dir, 'package.json'), '{}')
  await writeFile(join(dir, 'package-lock.json'), '{}')
  let attempts = 0
  const { runner, calls } = createFakeRunner(() =>
    ++attempts === 1
      ? { exitCode: 1, stderr: 'npm error network socket hang up' }
      : { exitCode: 0 },
  )
  expect(await installDependencies({ dir, runner, retryDelayMs: 0 })).toMatchObject({
    status: 'installed',
  })
  expect(calls).toHaveLength(2)

  const { runner: broken, calls: brokenCalls } = createFakeRunner(() => ({
    exitCode: 1,
    stderr: 'npm error code EINTEGRITY',
  }))
  expect(await installDependencies({ dir, runner: broken, retryDelayMs: 0 })).toMatchObject({
    status: 'failed',
  })
  expect(brokenCalls).toHaveLength(1)
})
