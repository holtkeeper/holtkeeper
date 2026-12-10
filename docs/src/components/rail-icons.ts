/** Stroke paths (24×24) of the panel's rail and settings icons, keyed by the workspace they mark. */
export const railIcons = {
  home: ['M4 10.5L12 4l8 6.5V20h-5v-6h-6v6H4z'],
  repos: [
    'M3 6.5A1.5 1.5 0 0 1 4.5 5H9l2 2h8.5A1.5 1.5 0 0 1 21 8.5v9a1.5 1.5 0 0 1-1.5 1.5h-15A1.5 1.5 0 0 1 3 17.5z',
  ],
  chat: ['M4 5h16v11H9l-5 4z'],
  reviews: [
    'M21 15a2 2 0 0 1-2 2H7l-4 4V5a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2z',
    'M10 7l-3 3 3 3M14 13l3-3-3-3',
  ],
  security: ['M12 3l8 3v6c0 5-3.5 8-8 9-4.5-1-8-4-8-9V6z', 'M9 12l2 2 4-4'],
  libraries: ['M4 4v16M8 8v12M12 6v14M16 6l4 14'],
  releases: [
    'M6 3a2 2 0 1 0 0 4a2 2 0 1 0 0-4zM6 17a2 2 0 1 0 0 4a2 2 0 1 0 0-4zM18 7a2 2 0 1 0 0 4a2 2 0 1 0 0-4z',
    'M6 7v10M18 11c0 4-4 5-10 6.5',
  ],
  ops: [
    'M6 8h12a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2H6a2 2 0 0 1-2-2v-8a2 2 0 0 1 2-2z',
    'M12 4v4M9 13v1M15 13v1',
  ],
  settings: [
    'M4 7h9M17 7h3M4 17h3M11 17h9',
    'M15 5a2 2 0 1 0 0 4a2 2 0 1 0 0-4zM9 15a2 2 0 1 0 0 4a2 2 0 1 0 0-4z',
  ],
  account: ['M12 4a4 4 0 1 0 0 8a4 4 0 1 0 0-8z', 'M4 21c1.5-4 4.5-6 8-6s6.5 2 8 6'],
  start: ['M5 12h14M13 6l6 6-6 6'],
  agents: ['M8 7l-5 5 5 5M16 7l5 5-5 5'],
  server: [
    'M5 4h14a2 2 0 0 1 2 2v3a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V6a2 2 0 0 1 2-2zM5 13h14a2 2 0 0 1 2 2v3a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-3a2 2 0 0 1 2-2z',
    'M7 7.5h.01M7 16.5h.01',
  ],
  book: ['M5 4h14v16H5zM9 8h6M9 12h6M9 16h3'],
} as const

export type RailIconName = keyof typeof railIcons

/** The rail icon of a sidebar group, by its label. */
export const groupRailIcon: Record<string, RailIconName> = {
  Home: 'home',
  Repos: 'repos',
  Chat: 'chat',
  Reviews: 'reviews',
  Security: 'security',
  Libraries: 'libraries',
  Releases: 'releases',
  Ops: 'ops',
  Settings: 'settings',
  Account: 'account',
  Concepts: 'book',
  'First steps': 'start',
  'Connect an agent': 'agents',
  'Get running': 'server',
  Configure: 'settings',
  Operate: 'ops',
}
