import { createBrowserRouter, Navigate, Outlet, RouterProvider } from 'react-router';
import { Layout } from './components/Layout';
import { StoppedPage, UpdatingPage } from './components/launch';
import { Center, Container } from '@mantine/core';
import { ErrorState, FullPageLoader } from './components/ui';
import { authCheckFailed } from './lib/api';
import { useCurrentHome } from './lib/home';
import { useAuth } from './lib/queries';
import { useStopped, useUpdating } from './lib/stopped';
import { ChooseHome } from './pages/ChooseHome';
import { Home } from './pages/Home';
import { Login } from './pages/Login';
import { MyPulls, PersonPulls } from './pages/MyPulls';
import { Account } from './pages/Account';
import { Radar } from './pages/Radar';
import { AccountRepositories, People, Quality, Security, Sponsors, Teams } from './pages/Organization';
import { Repositories } from './pages/Repositories';
import { NotFound } from './pages/NotFound';
import { Settings } from './pages/Settings';
import { Actions } from './pages/repo/Actions';
import { Code } from './pages/repo/Code';
import { Commits } from './pages/repo/Commits';
import { Contributors } from './pages/repo/Contributors';
import { Deployments } from './pages/repo/Deployments';
import { RepoSecurity } from './pages/repo/Security';
import { Discussions } from './pages/repo/Discussions';
import { Issues } from './pages/repo/Issues';
import { Overview } from './pages/repo/Overview';
import { Pull } from './pages/repo/Pull';
import { Pulls } from './pages/repo/Pulls';
import { Reviewers } from './pages/repo/Reviewers';
import { Releases } from './pages/repo/Releases';
import { Stars } from './pages/repo/Stars';
import { Traffic } from './pages/repo/Traffic';

function RequireAuth() {
  const { data, error, isLoading, refetch } = useAuth();
  const home = useCurrentHome();
  if (isLoading) return <FullPageLoader />;
  // Still signed in, but it couldn't be checked: said so, with a retry, rather than the sign-in screen.
  if (!data && authCheckFailed(error)) {
    return (
      <Center mih="100vh">
        <Container size="sm">
          <ErrorState error={error} onRetry={() => refetch()} />
        </Container>
      </Center>
    );
  }
  if (!data?.authenticated) return <Navigate to="/login" replace />;
  // After each sign-in, before the app itself (and its offer to open like one): whose work the home
  // page is about. Asked once a session.
  if (home === null) return <ChooseHome />;
  return <Outlet />;
}

const router = createBrowserRouter([
  { path: '/login', element: <Login /> },
  {
    element: <RequireAuth />,
    children: [
      {
        element: <Layout />,
        children: [
          { index: true, element: <Home /> },
          { path: 'repositories', element: <Repositories /> },
          { path: 'a/:login', element: <Account /> },
          { path: 'a/:login/repositories', element: <AccountRepositories /> },
          { path: 'a/:login/people', element: <People /> },
          { path: 'a/:login/teams', element: <Teams /> },
          { path: 'a/:login/quality', element: <Quality /> },
          { path: 'a/:login/security', element: <Security /> },
          { path: 'a/:login/sponsors', element: <Sponsors /> },
          { path: 'a/:login/pulls', element: <PersonPulls /> },
          { path: 'pulls', element: <MyPulls /> },
          { path: 'radar', element: <Radar /> },
          { path: 'settings', element: <Settings /> },
          {
            path: 'r/:owner/:repo',
            children: [
              { index: true, element: <Overview /> },
              { path: 'stars', element: <Stars /> },
              { path: 'traffic', element: <Traffic /> },
              { path: 'commits', element: <Commits /> },
              { path: 'pulls', element: <Pulls /> },
              { path: 'reviewers', element: <Reviewers /> },
              { path: 'pull/:number', element: <Pull /> },
              { path: 'issues', element: <Issues /> },
              { path: 'contributors', element: <Contributors /> },
              { path: 'discussions', element: <Discussions /> },
              { path: 'code', element: <Code /> },
              { path: 'actions', element: <Actions /> },
              { path: 'releases', element: <Releases /> },
              { path: 'deployments', element: <Deployments /> },
              { path: 'security', element: <RepoSecurity /> },
            ],
          },
          { path: '*', element: <NotFound /> },
        ],
      },
    ],
  },
]);

export function App() {
  // Once GitMetrics has stopped, nothing else can work: one plain page says so, wherever this was.
  const stopped = useStopped();
  // Updating, a plain page waits for the new version and reloads into it.
  const updating = useUpdating();
  if (updating) return <UpdatingPage version={updating} />;
  return stopped ? <StoppedPage /> : <RouterProvider router={router} />;
}
