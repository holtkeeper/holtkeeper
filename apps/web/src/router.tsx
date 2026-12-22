import {
  createRootRoute,
  createRoute,
  createRouter,
  lazyRouteComponent,
  Outlet,
  redirect,
} from '@tanstack/react-router'

import { parseCompareSearch } from './features/releases/compare-range.ts'
import { AuthGate } from './features/shell/AuthGate.tsx'
import { NotFound } from './features/shell/NotFound.tsx'
import { parseAnalysisSearch } from './lib/analyses.ts'
import { parseLibrariesSearch, parseLibrarySearch } from './lib/dependencies.ts'
import { parseJobsSearch } from './lib/jobs.ts'
import { parseLicensesSearch } from './lib/licenses.ts'
import { parseAddReposSearch } from './lib/onboarding.ts'
import { parsePublicApiSearch } from './lib/public-api.ts'
import { parseRepoHubSearch } from './lib/repo.ts'
import { parseReposSearch } from './lib/repos.ts'
import { parseReviewStatsSearch, parseReviewsSearch } from './lib/reviews.ts'
import { parseSecretReportsSearch } from './lib/secret-reports.ts'
import { parseSecuritySearch } from './lib/security.ts'
import { parseSettingsSearch } from './lib/settings-sections.ts'
import { parseSigningInSearch } from './lib/signing-in.ts'
import { parseStackSearch } from './lib/stack.ts'
import { ToastHost } from './ui/index.ts'

const rootRoute = createRootRoute({
  component: () => (
    <>
      <Outlet />
      <ToastHost />
    </>
  ),
  notFoundComponent: NotFound,
})

const appRoute = createRoute({
  getParentRoute: () => rootRoute,
  id: 'app',
  component: AuthGate,
  notFoundComponent: NotFound,
})

const signingInRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: 'signing-in',
  component: lazyRouteComponent(() => import('./features/auth/SigningInPage.tsx'), 'SigningInPage'),
  validateSearch: parseSigningInSearch,
})

const page = <P extends string>(path: P, component: ReturnType<typeof lazyRouteComponent>) =>
  createRoute({ getParentRoute: () => appRoute, path, component })

const ReleasesPage = lazyRouteComponent(
  () => import('./features/releases/ReleasesPage.tsx'),
  'ReleasesPage',
)
const ComparePage = lazyRouteComponent(
  () => import('./features/releases/ComparePage.tsx'),
  'ComparePage',
)
const QaTasksPage = lazyRouteComponent(() => import('./features/qa/QaTasksPage.tsx'), 'QaTasksPage')
const QaTaskPage = lazyRouteComponent(() => import('./features/qa/QaTaskPage.tsx'), 'QaTaskPage')
const JiraBoardsPage = lazyRouteComponent(
  () => import('./features/jira/JiraBoardsPage.tsx'),
  'JiraBoardsPage',
)
const JiraActivityPage = lazyRouteComponent(
  () => import('./features/jira/JiraActivityPage.tsx'),
  'JiraActivityPage',
)
const JiraKnowledgePage = lazyRouteComponent(
  () => import('./features/jira/JiraKnowledgePage.tsx'),
  'JiraKnowledgePage',
)
const SlackChannelsPage = lazyRouteComponent(
  () => import('./features/slack/SlackChannelsPage.tsx'),
  'SlackChannelsPage',
)
const SlackMemoryPage = lazyRouteComponent(
  () => import('./features/slack/SlackMemoryPage.tsx'),
  'SlackMemoryPage',
)
const SlackActivityPage = lazyRouteComponent(
  () => import('./features/slack/SlackActivityPage.tsx'),
  'SlackActivityPage',
)
const HomePage = lazyRouteComponent(() => import('./features/home/HomePage.tsx'), 'HomePage')
const ReposPage = lazyRouteComponent(() => import('./features/repos/ReposPage.tsx'), 'ReposPage')
const AddReposPage = lazyRouteComponent(
  () => import('./features/repos/AddReposPage.tsx'),
  'AddReposPage',
)
const SecurityPage = lazyRouteComponent(
  () => import('./features/security/SecurityPage.tsx'),
  'SecurityPage',
)
const SettingsPage = lazyRouteComponent(
  () => import('./features/settings/SettingsPage.tsx'),
  'SettingsPage',
)
const SettingsHome = lazyRouteComponent(
  () => import('./features/settings/SettingsPage.tsx'),
  'SettingsHome',
)
const AccountPage = lazyRouteComponent(
  () => import('./features/account/AccountPage.tsx'),
  'AccountPage',
)
const LibrariesPage = lazyRouteComponent(
  () => import('./features/libraries/LibrariesPage.tsx'),
  'LibrariesPage',
)
const ReviewsPage = lazyRouteComponent(
  () => import('./features/reviews/ReviewsPage.tsx'),
  'ReviewsPage',
)
const PublicApiPage = lazyRouteComponent(
  () => import('./features/public-api/PublicApiPage.tsx'),
  'PublicApiPage',
)
const LibraryPage = lazyRouteComponent(
  () => import('./features/libraries/LibraryPage.tsx'),
  'LibraryPage',
)
const LicensesPage = lazyRouteComponent(
  () => import('./features/licenses/LicensesPage.tsx'),
  'LicensesPage',
)
const StackPage = lazyRouteComponent(() => import('./features/stack/StackPage.tsx'), 'StackPage')
const AnalysisPage = lazyRouteComponent(
  () => import('./features/analyses/AnalysisPage.tsx'),
  'AnalysisPage',
)
const RepoPage = lazyRouteComponent(() => import('./features/repos/RepoPage.tsx'), 'RepoPage')
const AiSpendPage = lazyRouteComponent(() => import('./features/ai/AiSpendPage.tsx'), 'AiSpendPage')
const ReviewStatsPage = lazyRouteComponent(
  () => import('./features/reviews/ReviewStatsPage.tsx'),
  'ReviewStatsPage',
)

const JobsPage = lazyRouteComponent(() => import('./features/jobs/JobsPage.tsx'), 'JobsPage')
const JobPage = lazyRouteComponent(() => import('./features/jobs/JobPage.tsx'), 'JobPage')

const securityRoute = createRoute({
  getParentRoute: () => appRoute,
  path: 'security',
  component: SecurityPage,
  validateSearch: parseSecuritySearch,
})

const SecretReportsPage = lazyRouteComponent(
  () => import('./features/secret-reports/SecretReportsPage.tsx'),
  'SecretReportsPage',
)

const secretReportsRoute = createRoute({
  getParentRoute: () => appRoute,
  path: 'security/secret-reports',
  component: SecretReportsPage,
  validateSearch: parseSecretReportsSearch,
})

const licensesRoute = createRoute({
  getParentRoute: () => appRoute,
  path: 'security/licenses',
  component: LicensesPage,
  validateSearch: parseLicensesSearch,
})

const accountRoute = createRoute({
  getParentRoute: () => appRoute,
  path: 'account',
  beforeLoad: () => {
    throw redirect({ to: '/account/$section', params: { section: 'profile' }, replace: true })
  },
})

const reposLayout = createRoute({ getParentRoute: () => appRoute, path: 'repos' })

const reposRoute = createRoute({
  getParentRoute: () => reposLayout,
  path: '/',
  component: ReposPage,
  validateSearch: parseReposSearch,
})

const addReposRoute = createRoute({
  getParentRoute: () => reposLayout,
  path: 'add',
  component: AddReposPage,
  validateSearch: parseAddReposSearch,
})

const oldTeamsRoute = createRoute({
  getParentRoute: () => reposLayout,
  path: 'teams',
  beforeLoad: () => {
    throw redirect({ to: '/repos', replace: true })
  },
})

const repoRoute = createRoute({
  getParentRoute: () => reposLayout,
  path: '$',
  component: RepoPage,
  validateSearch: parseRepoHubSearch,
})

const runsRoute = createRoute({
  getParentRoute: () => appRoute,
  path: 'ops/runs',
  component: JobsPage,
  validateSearch: parseJobsSearch,
})

const releasesRoute = createRoute({
  getParentRoute: () => appRoute,
  path: 'releases',
  component: ReleasesPage,
  validateSearch: (search: Record<string, unknown>): { repo?: string } =>
    typeof search.repo === 'string' && search.repo ? { repo: search.repo } : {},
})

const releaseCompareRoute = createRoute({
  getParentRoute: () => appRoute,
  path: 'releases/compare',
  component: ComparePage,
  validateSearch: parseCompareSearch,
})

const jiraRoute = createRoute({
  getParentRoute: () => appRoute,
  path: 'jira',
  component: JiraBoardsPage,
  validateSearch: (search: Record<string, unknown>): { board?: number } => {
    const num = Number(search.board)
    return Number.isInteger(num) && num !== 0 ? { board: num } : {}
  },
})

const slackRoute = createRoute({
  getParentRoute: () => appRoute,
  path: 'slack',
  component: SlackChannelsPage,
  validateSearch: (search: Record<string, unknown>): { channel?: string } =>
    typeof search.channel === 'string' && search.channel ? { channel: search.channel } : {},
})

const reviewsRoute = createRoute({
  getParentRoute: () => appRoute,
  path: 'reviews',
  component: ReviewsPage,
  validateSearch: parseReviewsSearch,
})

const reviewStatsRoute = createRoute({
  getParentRoute: () => appRoute,
  path: 'reviews/stats',
  component: ReviewStatsPage,
  validateSearch: parseReviewStatsSearch,
})

const publicApiRoute = createRoute({
  getParentRoute: () => appRoute,
  path: 'libraries/public-api',
  component: PublicApiPage,
  validateSearch: parsePublicApiSearch,
})

const librariesRoute = createRoute({
  getParentRoute: () => appRoute,
  path: 'libraries',
  component: LibrariesPage,
  validateSearch: parseLibrariesSearch,
})

const stackRoute = createRoute({
  getParentRoute: () => appRoute,
  path: 'libraries/stack',
  component: StackPage,
  validateSearch: parseStackSearch,
})

const libraryRoute = createRoute({
  getParentRoute: () => appRoute,
  path: 'libraries/$ecosystem/$',
  component: LibraryPage,
  validateSearch: parseLibrarySearch,
})

const settingsSectionRoute = createRoute({
  getParentRoute: () => appRoute,
  path: 'settings/$section',
  component: SettingsPage,
  validateSearch: parseSettingsSearch,
})

const analysisRoute = createRoute({
  getParentRoute: () => appRoute,
  path: 'analyses/$id',
  component: AnalysisPage,
  validateSearch: parseAnalysisSearch,
})

const routeTree = rootRoute.addChildren([
  signingInRoute,
  appRoute.addChildren([
    page('/', HomePage),
    reposLayout.addChildren([reposRoute, addReposRoute, oldTeamsRoute, repoRoute]),
    reviewsRoute,
    reviewStatsRoute,
    securityRoute,
    licensesRoute,
    secretReportsRoute,
    librariesRoute,
    libraryRoute,
    stackRoute,
    publicApiRoute,
    releasesRoute,
    releaseCompareRoute,
    page('releases/qa', QaTasksPage),
    page('releases/qa/$key', QaTaskPage),
    jiraRoute,
    page('jira/activity', JiraActivityPage),
    page('jira/knowledge', JiraKnowledgePage),
    slackRoute,
    page('slack/memory', SlackMemoryPage),
    page('slack/activity', SlackActivityPage),
    page('ops/spend', AiSpendPage),
    runsRoute,
    page('ops/runs/$jobId', JobPage),
    page('settings', SettingsHome),
    settingsSectionRoute,
    accountRoute,
    page('account/$section', AccountPage),
    analysisRoute,
  ]),
])

export const router = createRouter({ routeTree, defaultPreload: 'intent', scrollRestoration: true })

declare module '@tanstack/react-router' {
  interface Register {
    router: typeof router
  }
}
