import {
  createRootRouteWithContext,
  createRoute,
  createRouter,
  Outlet,
  redirect,
  Link,
} from '@tanstack/react-router';
import type { QueryClient } from '@tanstack/react-query';
import { supabase } from '@/lib/supabase';
import { AppShell } from '@/components/layout/AppShell';
import { LoginPage } from '@/routes/login';
import { ProjectsListPage } from '@/routes/projects';
import { ProjectPage } from '@/routes/project';
import { InvitePage } from '@/routes/invite';
import { AuthCallbackPage } from '@/routes/authCallback';
import { ProfilePage } from '@/routes/profile';
import { OrgsListPage } from '@/routes/orgs';
import { OrgPage } from '@/routes/org';
import { ClientsListPage } from '@/routes/clients';
import { TrackerPage } from '@/routes/tracker';
import { ReportsPage } from '@/routes/reports';
import { WorkloadPage } from '@/routes/workload';
import { CalendarPage } from '@/routes/calendar';
import { TasksPage } from '@/routes/tasks';
import { FeedbackPage } from '@/routes/feedback';
import { isTimeFilter, type TimeFilter } from '@/lib/tasksFilter';

interface RouterContext {
  queryClient: QueryClient;
}

async function requireAuth() {
  const { data } = await supabase.auth.getSession();
  if (!data.session) {
    throw redirect({ to: '/login' });
  }
}

const rootRoute = createRootRouteWithContext<RouterContext>()({
  component: () => <Outlet />,
});

const loginRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: '/login',
  component: LoginPage,
});

const authCallbackRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: '/auth/callback',
  component: AuthCallbackPage,
});

const inviteRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: '/invite/$token',
  component: InvitePage,
});

const appLayoutRoute = createRoute({
  getParentRoute: () => rootRoute,
  id: '_app',
  beforeLoad: requireAuth,
  component: AppShell,
});

const indexRoute = createRoute({
  getParentRoute: () => appLayoutRoute,
  path: '/',
  beforeLoad: () => {
    throw redirect({ to: '/projects' });
  },
  component: () => null,
});

const projectsListRoute = createRoute({
  getParentRoute: () => appLayoutRoute,
  path: '/projects',
  component: ProjectsListPage,
});

const profileRoute = createRoute({
  getParentRoute: () => appLayoutRoute,
  path: '/profile',
  component: ProfilePage,
});

interface OrgsSearch {
  /** An invite code from a shared link: join that org on arrival. */
  join?: string;
}

const validateOrgsSearch = (s: Record<string, unknown>): OrgsSearch => ({
  join: typeof s.join === 'string' ? s.join : undefined,
});

const orgsListRoute = createRoute({
  getParentRoute: () => appLayoutRoute,
  path: '/orgs',
  validateSearch: validateOrgsSearch,
  component: OrgsListPage,
});

const orgRoute = createRoute({
  getParentRoute: () => appLayoutRoute,
  path: '/orgs/$orgId',
  component: OrgPage,
});

// Old team invite links (/teams?join=CODE): the CreoX organization kept the
// CreoX team's code, so send them on to the organization join.
const legacyTeamsRoute = createRoute({
  getParentRoute: () => appLayoutRoute,
  path: '/teams',
  validateSearch: validateOrgsSearch,
  beforeLoad: ({ search }) => {
    throw redirect({ to: '/orgs', search: { join: search.join } });
  },
  component: () => null,
});

const clientsListRoute = createRoute({
  getParentRoute: () => appLayoutRoute,
  path: '/clients',
  component: ClientsListPage,
});

const trackerRoute = createRoute({
  getParentRoute: () => appLayoutRoute,
  path: '/tracker',
  component: TrackerPage,
});

// Reports moved out of the tracker to their own page; old links still work.
const trackerReportsRoute = createRoute({
  getParentRoute: () => appLayoutRoute,
  path: '/tracker/reports',
  beforeLoad: () => {
    throw redirect({ to: '/reports', search: { tab: 'time' } });
  },
  component: () => null,
});

interface ReportsSearch {
  tab?: 'time' | 'leave';
}

const reportsRoute = createRoute({
  getParentRoute: () => appLayoutRoute,
  path: '/reports',
  validateSearch: (s: Record<string, unknown>): ReportsSearch => ({
    tab: s.tab === 'leave' ? 'leave' : s.tab === 'time' ? 'time' : undefined,
  }),
  component: ReportsPage,
});

interface CalendarSearch {
  /** A leave request to open (from a notification). */
  leave?: string;
}

const calendarRoute = createRoute({
  getParentRoute: () => appLayoutRoute,
  path: '/calendar',
  validateSearch: (s: Record<string, unknown>): CalendarSearch => ({
    leave: typeof s.leave === 'string' ? s.leave : undefined,
  }),
  component: CalendarPage,
});

const workloadRoute = createRoute({
  getParentRoute: () => appLayoutRoute,
  path: '/workload',
  component: WorkloadPage,
});

interface FeedbackSearch {
  /** A request to open and scroll to (from a notification). */
  request?: string;
}

const feedbackRoute = createRoute({
  getParentRoute: () => appLayoutRoute,
  path: '/feedback',
  validateSearch: (s: Record<string, unknown>): FeedbackSearch => ({
    request: typeof s.request === 'string' ? s.request : undefined,
  }),
  component: FeedbackPage,
});

interface TasksSearch {
  when?: TimeFilter;
  item?: string;
  /** "trash" shows Recently deleted instead of the outline. */
  view?: 'trash';
}

const tasksRoute = createRoute({
  getParentRoute: () => appLayoutRoute,
  path: '/tasks',
  validateSearch: (s: Record<string, unknown>): TasksSearch => ({
    when: isTimeFilter(s.when) ? s.when : undefined,
    item: typeof s.item === 'string' ? s.item : undefined,
    view: s.view === 'trash' ? 'trash' : undefined,
  }),
  component: TasksPage,
});

interface ProjectSearch {
  item?: string;
  view?: 'gantt' | 'calendar' | 'members';
  tab?: 'details' | 'comments';
}

const projectRoute = createRoute({
  getParentRoute: () => appLayoutRoute,
  path: '/projects/$projectId',
  validateSearch: (s: Record<string, unknown>): ProjectSearch => ({
    item: typeof s.item === 'string' ? s.item : undefined,
    view: s.view === 'gantt' || s.view === 'calendar' || s.view === 'members' ? s.view : undefined,
    tab: s.tab === 'details' || s.tab === 'comments' ? s.tab : undefined,
  }),
  component: ProjectPage,
});

const routeTree = rootRoute.addChildren([
  loginRoute,
  authCallbackRoute,
  inviteRoute,
  appLayoutRoute.addChildren([indexRoute, tasksRoute, projectsListRoute, profileRoute, projectRoute, orgsListRoute, orgRoute, legacyTeamsRoute, clientsListRoute, trackerRoute, trackerReportsRoute, reportsRoute, workloadRoute, calendarRoute, feedbackRoute]),
]);

export function createAppRouter(queryClient: QueryClient) {
  return createRouter({
    routeTree,
    context: { queryClient },
    defaultPreload: 'intent',
    basepath: import.meta.env.BASE_URL.replace(/\/$/, '') || '/',
  });
}

export type AppRouter = ReturnType<typeof createAppRouter>;

declare module '@tanstack/react-router' {
  interface Register {
    router: AppRouter;
  }
}

export { Link };
