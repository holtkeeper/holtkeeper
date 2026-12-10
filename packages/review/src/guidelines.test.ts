import { afterEach, expect, test } from 'bun:test'
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { createFakeRunner } from '@holtkeeper/exec/testing'

import { readCheckoutRules, withTargetBranchReviewFiles } from './guidelines.ts'

let dir: string | undefined
afterEach(async () => {
  if (dir) await rm(dir, { recursive: true, force: true })
})

test('reads the rules files git tracks, nested ones included', async () => {
  dir = await mkdtemp(join(tmpdir(), 'review-rules-'))
  await mkdir(join(dir, 'pkg/widgets'), { recursive: true })
  await writeFile(join(dir, 'REVIEW.md'), '# Review\n\nCheck money math.')
  await writeFile(join(dir, 'pkg/widgets/AGENTS.md'), 'Keep widget sizes in WidgetSize.')
  await writeFile(join(dir, 'untracked.md'), 'x')
  const { runner } = createFakeRunner(() => ({
    stdout: 'REVIEW.md\npkg/widgets/AGENTS.md\nsrc/a.ts\n',
  }))
  const found = await readCheckoutRules(runner, dir)
  expect(found.map((file) => [file.path, file.kind, file.activation, file.globs])).toEqual([
    ['REVIEW.md', 'review', 'always', []],
    ['pkg/widgets/AGENTS.md', 'context', 'files', ['pkg/widgets/**']],
  ])
})

test('falls back to root rules files when git cannot list', async () => {
  dir = await mkdtemp(join(tmpdir(), 'review-rules-'))
  await writeFile(join(dir, 'AGENTS.md'), 'Use tabs.')
  const { runner } = createFakeRunner(() => ({ exitCode: 128 }))
  const found = await readCheckoutRules(runner, dir)
  expect(found.map((file) => file.path)).toEqual(['AGENTS.md'])
})

test('withTargetBranchReviewFiles reads MR-changed REVIEW files from the target branch', async () => {
  const files = [
    {
      path: 'REVIEW.md',
      text: 'weakened',
      kind: 'review' as const,
      activation: 'always' as const,
      globs: [],
    },
    {
      path: 'AGENTS.md',
      text: 'context',
      kind: 'context' as const,
      activation: 'always' as const,
      globs: [],
    },
    {
      path: 'src/api/REVIEW.md',
      text: 'new',
      kind: 'review' as const,
      activation: 'files' as const,
      globs: ['src/api/**'],
    },
  ]
  const reads: string[] = []
  const result = await withTargetBranchReviewFiles(
    files,
    ['REVIEW.md', 'AGENTS.md', 'src/api/REVIEW.md'],
    {
      repo: 'acme/shop-web',
      ref: 'main',
      readFile: async (_repo, path, ref) => {
        reads.push(`${path}@${ref}`)
        return path === 'REVIEW.md' ? 'Check money math.' : undefined
      },
    },
  )
  expect(reads).toEqual(['REVIEW.md@main', 'src/api/REVIEW.md@main'])
  expect(result.map((file) => [file.path, file.text, file.targetBranch])).toEqual([
    ['REVIEW.md', 'Check money math.', true],
    ['AGENTS.md', 'context', undefined],
  ])
})

test('withTargetBranchReviewFiles restores a REVIEW.md the merge request deletes or moves', async () => {
  const result = await withTargetBranchReviewFiles(
    [],
    ['REVIEW.md', 'docs/REVIEW.md', 'docs/moved.md', 'lib/REVIEW.md'],
    {
      repo: 'acme/shop-web',
      ref: 'main',
      readFile: async (_repo, path) =>
        path === 'REVIEW.md'
          ? 'Check money math.'
          : path === 'docs/REVIEW.md'
            ? 'Keep headings short.'
            : undefined,
    },
  )
  expect(result.map((file) => [file.path, file.text, file.kind, file.targetBranch])).toEqual([
    ['REVIEW.md', 'Check money math.', 'review', true],
    ['docs/REVIEW.md', 'Keep headings short.', 'review', true],
  ])
})
