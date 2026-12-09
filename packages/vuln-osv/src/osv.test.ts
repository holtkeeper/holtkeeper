import { afterEach, beforeEach, describe, expect, test } from 'bun:test'
import { cp, mkdtemp, realpath, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { localRunner } from '@holtkeeper/exec'
import { createFakeRunner } from '@holtkeeper/exec/testing'
import { runAudit } from '@holtkeeper/vuln'

import { osvScanner } from './scanner.ts'

const npmFixture = join(import.meta.dir, '../../../fixtures/npm')
const hasOsv = Bun.which('osv-scanner') !== null

let dir: string
beforeEach(async () => {
  dir = await realpath(await mkdtemp(join(tmpdir(), 'holtkeeper-osv-')))
})
afterEach(async () => {
  await rm(dir, { recursive: true, force: true })
})

describe('osvScanner', () => {
  test('runs a recursive JSON scan and accepts exit code 1', async () => {
    const output = {
      results: [
        { source: { path: join(dir, 'web/package-lock.json'), type: 'lockfile' }, packages: [] },
      ],
    }
    const { runner, calls } = createFakeRunner(() => ({
      exitCode: 1,
      stdout: JSON.stringify(output),
    }))
    expect(await osvScanner({ runner, args: ['--offline'] }).scan(dir)).toEqual([])
    expect(calls[0]?.command).toEqual([
      'osv-scanner',
      'scan',
      'source',
      '--recursive',
      '--allow-no-lockfiles',
      '--format',
      'json',
      '--offline',
      dir,
    ])
  })

  test('fails on other exit codes', async () => {
    const { runner } = createFakeRunner(() => ({ exitCode: 127, stderr: 'broken' }))
    expect(osvScanner({ runner }).scan(dir)).rejects.toThrow('exited with 127')
  })
})

describe.skipIf(!hasOsv)('osv-scanner integration', () => {
  test('finds vulnerabilities in the npm fixture without changing it', async () => {
    await cp(npmFixture, dir, { recursive: true })
    const before = await Bun.file(join(dir, 'package-lock.json')).text()

    const report = await runAudit({ dir, scanner: osvScanner({ runner: localRunner }) })

    expect(report.findings.some((f) => f.package.name === 'lodash')).toBe(true)
    expect(await Bun.file(join(dir, 'package-lock.json')).text()).toBe(before)
  }, 120_000)

  test('finds vulnerabilities in a lockfile without resolved URLs and leaves it unchanged', async () => {
    const lock = JSON.stringify({
      name: 'app',
      lockfileVersion: 3,
      requires: true,
      packages: {
        '': { name: 'app', dependencies: { lodash: '4.17.15' } },
        'node_modules/lodash': { version: '4.17.15' },
      },
    })
    await writeFile(join(dir, 'package-lock.json'), lock)

    const findings = await osvScanner({ runner: localRunner }).scan(dir)

    expect(findings.some((f) => f.package.name === 'lodash')).toBe(true)
    expect(await Bun.file(join(dir, 'package-lock.json')).text()).toBe(lock)
  }, 120_000)
})
