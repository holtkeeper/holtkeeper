import { afterEach, describe, expect, test } from 'bun:test'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { detectPackageManager } from './package-manager.ts'

const dirs: string[] = []
const tempDir = async () => {
  const dir = await mkdtemp(join(tmpdir(), 'hk-package-manager-'))
  dirs.push(dir)
  return dir
}
afterEach(async () => {
  await Promise.all(dirs.splice(0).map((dir) => rm(dir, { recursive: true, force: true })))
})

describe('detectPackageManager', () => {
  test('maps non-yarn lockfiles directly', async () => {
    expect(await detectPackageManager('pnpm', '/nonexistent')).toBe('pnpm')
  })

  test('uses packageManager for yarn', async () => {
    const dir = await tempDir()
    expect(await detectPackageManager('yarn', dir, 'yarn@4.5.0')).toBe('yarn-berry')
    expect(await detectPackageManager('yarn', dir, 'yarn@1.22.22')).toBe('yarn-classic')
  })

  test('falls back to .yarnrc.yml for yarn', async () => {
    const dir = await tempDir()
    expect(await detectPackageManager('yarn', dir)).toBe('yarn-classic')
    await Bun.write(join(dir, '.yarnrc.yml'), 'nodeLinker: node-modules\n')
    expect(await detectPackageManager('yarn', dir)).toBe('yarn-berry')
  })
})
