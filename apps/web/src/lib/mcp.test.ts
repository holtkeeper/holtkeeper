import { expect, test } from 'bun:test'

import { type McpTool, groupTools, mcpSetup, toolParams } from './mcp.ts'

test('mcpSetup', () => {
  const setup = mcpSetup('https://hk.test/mcp', 'hk_mcp_x')
  expect(setup.claudeCode).toBe(
    'claude mcp add --transport http holtkeeper https://hk.test/mcp --header "Authorization: Bearer hk_mcp_x"',
  )
  expect(JSON.parse(setup.json)).toEqual({
    mcpServers: {
      holtkeeper: {
        type: 'http',
        url: 'https://hk.test/mcp',
        headers: { Authorization: 'Bearer hk_mcp_x' },
      },
    },
  })
  expect(JSON.parse(setup.cursor)).toEqual({
    mcpServers: {
      holtkeeper: { url: 'https://hk.test/mcp', headers: { Authorization: 'Bearer hk_mcp_x' } },
    },
  })
  expect(setup.curl).toContain('-H "Authorization: Bearer hk_mcp_x"')
  expect(mcpSetup('https://hk.test/mcp').claudeCode).toContain('Bearer <token>')
})

const tool = (name: string, inputSchema: McpTool['inputSchema'] = {}): McpTool => ({
  name,
  inputSchema,
})

test('toolParams lists required arguments first with readable types', () => {
  expect(
    toolParams(
      tool('package_docs', {
        properties: {
          ecosystem: { type: 'string', enum: ['npm', 'go'] },
          limit: { type: 'integer', minimum: 1, maximum: 30, description: 'Default 10' },
          query: { type: 'string' },
          names: { type: 'array', items: { type: 'string' } },
        },
        required: ['query'],
      }),
    ),
  ).toEqual([
    { name: 'query', type: 'string', required: true },
    { name: 'ecosystem', type: '"npm" | "go"', required: false },
    { name: 'limit', type: 'integer 1–30', required: false, description: 'Default 10' },
    { name: 'names', type: 'string[]', required: false },
  ])
  expect(toolParams(tool('find_packages'))).toEqual([])
})

test('groupTools splits tools by what they are about and drops empty groups', () => {
  expect(
    groupTools([
      tool('package_search'),
      tool('package_inspect'),
      tool('package_changes'),
      tool('commits'),
      tool('code_review'),
      tool('releases'),
      tool('report_secret_exposure'),
      tool('jira_read'),
      tool('jira_write'),
      tool('confluence_read'),
      tool('confluence_write'),
      tool('figma_inspect'),
      tool('figma_export'),
      tool('figma_find'),
      tool('ask'),
    ]).map((group) => [group.id, group.tools.map((t) => t.name)]),
  ).toEqual([
    ['packages', ['package_search', 'package_inspect', 'package_changes']],
    ['repository', ['commits', 'code_review', 'releases', 'report_secret_exposure']],
    ['jira', ['jira_read', 'jira_write']],
    ['confluence', ['confluence_read', 'confluence_write']],
    ['figma', ['figma_inspect', 'figma_export', 'figma_find']],
    ['ask', ['ask']],
  ])
  expect(groupTools([tool('package_search')]).map((group) => group.id)).toEqual(['packages'])
})
