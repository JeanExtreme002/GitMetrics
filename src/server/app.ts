import { closeSync, existsSync, fstatSync, openSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { Hono, type Context } from 'hono';
import type {
  LaunchStatus,
  ActivityScope,
  MineKind,
  MonitorKind,
  MonitorNotification,
  RepoMonitorTarget,
  DesktopAvailability,
  DesktopStatus,
  RepoMonitorKind,
  AuthStatus,
  KnownPerson,
  PeopleResponse,
  PullFilter,
  RateLimitInfo,
  RepoBaseline,
  ReposResponse,
  SearchResponse,
  IssueSearchResponse,
  UpdateInfo,
} from '../shared/types.js';
import { MINE_KINDS, MONITOR_KINDS, REPO_MONITOR_KINDS } from '../shared/types.js';
import { DeviceFlow, clientId, readGhToken, validateToken } from './auth.js';
import { CollectionStore, TrafficCollector } from './collect.js';
import { GitHubClient, GitHubError } from './github.js';
import {
  getAccount,
  getAccountRepos,
  getPushableRepos,
  getAccountTotals,
  getApp,
  ownOrganizations,
  searchAccounts,
} from './metrics/accounts.js';
import { getActions } from './metrics/actions.js';
import {
  UnknownScope,
  customPeriod,
  getActivity,
  getCommented,
  getDescriptions,
  period,
  type Period,
} from './metrics/activity.js';
import {
  getAlertDetails,
  buildQuality,
  getSecurity,
  readOrgRepos,
  getMemberTeams,
  getPeople,
  getTeamMembers,
  getTeamRepositories,
  getSponsors,
  getTeams,
} from './metrics/organizations.js';
import { getCommits } from './metrics/commits.js';
import { getRepoSecurity } from './metrics/security.js';
import { discussionsWorth, getDiscussions, getMonthlyDiscussionCounts } from './metrics/discussions.js';
import { getContributors } from './metrics/contributors.js';
import { getFiles } from './metrics/files.js';
import { getIssues, getMonthlyCounts, getPulls, type MonthlyCounts, windowMonths } from './metrics/pulls.js';
import { getDeployments, getReleases } from './metrics/releases.js';
import { getActivityRanking, getTrafficRanking } from './metrics/rankings.js';
import {
  getOverview,
  getRepo,
  listOwnRepos,
  toDetails,
  listOwners,
  listRepos,
  searchIssues,
  searchRepos,
} from './metrics/repos.js';
import { REVIEWER_PERIODS, getReviewers, type ReviewerPeriod } from './metrics/reviewers.js';
import { getSuggestions } from './metrics/owners.js';
import { ACCOUNT, SEARCH_TEXT, getBaseline, getMyPulls } from './metrics/mine.js';
import { getPullChurn } from './metrics/churn.js';
import { getPull } from './metrics/pull.js';
import { getStars } from './metrics/stars.js';
import { getTraffic } from './metrics/traffic.js';
import { ConfigStore, DiskCache, MemoryCache, TrafficStore } from './store.js';
import {
  launchPaths,
  launchStatus,
  revealShortcut,
  setAutostart,
  setShortcut,
  type LaunchEnvironment,
  refreshMacApp,
} from './launch.js';
import { mapLimit } from './util.js';
import { REVIEW_DAYS } from './monitor-mine.js';
import { MonitorStore, checkMonitored } from './monitor.js';
import { clickedPath, desktopBatch, desktopNotifier, type NotifyEnvironment } from './notify.js';

const MINUTE = 60_000;
const TABS = new Set<string>(['all', 'authored', 'assigned', 'involved', 'review', 'owned']);
const NAME = /^[A-Za-z0-9_.-]{1,100}$/;
/**
 * What the quick search accepts: words made of GitHub's name characters, or owner/name (an
 * account name is letters, digits and hyphens only). Nothing
 * else, so no search qualifiers (user:, org:...) can be slipped into the GitHub query.
 */
const SEARCH = /^(?:[A-Za-z0-9_.-]+(?: [A-Za-z0-9_.-]+)*|[A-Za-z0-9-]+\/[A-Za-z0-9_.-]*)$/;
const LOCAL_HOSTS = new Set(['localhost', '127.0.0.1', '[::1]', '::1']);

export interface AppOptions {
  dataDir?: string;
  webDir?: string | null;
  fetchImpl?: typeof fetch;
  ghToken?: () => Promise<string | null>;
  /** Set to false to leave the traffic history alone (tests that count requests). */
  collectTraffic?: boolean;
  /**
   * How often the server itself checks that today's traffic was collected, in ms. The CLI sets it,
   * so a GitMetrics left open for days collects every day even with nobody on the page.
   */
  collectEvery?: number;
  /** How often the people you monitor are checked, in milliseconds; off when not given, as in tests. */
  monitorEvery?: number;
  /** What the CLI knows about updates: checked when it started, and again every hour while it runs. */
  update?: UpdateInfo | (() => UpdateInfo | undefined);
  /**
   * Starts the newer version, which takes this one's place on its port once it's ready; whether it
   * could be started. Only through npx, where that's how GitMetrics updates.
   */
  restart?: () => Promise<boolean>;
  /** How to start this GitMetrics again, for a shortcut and the start with the computer. */
  launch?: Omit<LaunchEnvironment, 'dataDir'>;
  /** Ends GitMetrics, for the Quit in Settings: the CLI's, as a test must not end. */
  quit?: () => void;
  /**
   * The computer's own notifications: how to show them on this system, and where GitMetrics is
   * opened (a click goes there). Off when not given, as in most tests.
   */
  notify?: Omit<NotifyEnvironment, 'dataDir'> & { appUrl: string };
}

/** Looked at this recently (the page says so as it asks the bell), nothing is shown: the bell tells it. */
const LOOKED_AT_MS = 25_000;

type Section = (gh: GitHubClient, owner: string, repo: string, c: Context) => Promise<unknown>;

export function createApp(options: AppOptions = {}) {
  const config = new ConfigStore(options.dataDir);
  const commitCache = new DiskCache(path.join(config.dir, 'cache'));
  const traffic = new TrafficStore(path.join(config.dir, 'traffic'));
  // GitHub refusing the token behind an old answer signs out, as it does in front of one.
  const memory = new MemoryCache((error) => {
    if (error instanceof GitHubError) refused(error);
  });
  const collection = new CollectionStore(config.dir);
  const fetchImpl = options.fetchImpl ?? fetch;
  const ghToken = options.ghToken ?? readGhToken;
  let device = new DeviceFlow(fetchImpl);
  let client: { token: string; gh: GitHubClient } | null = null;

  const github = (): GitHubClient | null => {
    const auth = config.auth;
    if (!auth) return null;
    if (client?.token !== auth.token)
      client = { token: auth.token, gh: new GitHubClient(auth.token, fetchImpl) };
    return client.gh;
  };

  // Your repositories, shared by the pages and the traffic collection.
  const ownRepos = (gh: GitHubClient) =>
    memory.wrap(`${config.auth!.login}:repos`, 10 * MINUTE, () => listRepos(gh));
  const collector = new TrafficCollector(traffic, collection, ownRepos);
  const collect = () => {
    const gh = github();
    if (gh && options.collectTraffic !== false) collector.poke(gh, config.auth!.login);
  };
  if (options.collectEvery) {
    // Right away when it starts (if signed in), then on a clock: once a day is all it collects.
    setTimeout(collect, 0).unref();
    setInterval(collect, options.collectEvery).unref();
  }

  // Monitoring: the people you watch, checked on a clock; one check at a time. Each account keeps
  // its own, and a check writes to the account it began for, even if another signs in meanwhile.
  const monitorFor = (viewer: string) => new MonitorStore(config.dir, viewer);

  // The computer's own notifications: what each check finds, shown while GitMetrics isn't looked at.
  const notifier = options.notify ? desktopNotifier({ ...options.notify, dataDir: config.dir }) : null;
  const appUrl = options.notify?.appUrl ?? '';
  let lookedAt = 0;
  const showOnDesktop = async (news: MonitorNotification[]) => {
    if (!notifier || !news.length || !config.desktopNotifications) return;
    if (Date.now() - lookedAt < LOOKED_AT_MS) return;
    await notifier.show(desktopBatch(news, appUrl, config.notificationToken));
  };

  let checking: Promise<void> | null = null;
  const checkMonitor = () => {
    const gh = github();
    const viewer = config.auth?.login;
    if (!gh || !viewer || checking) return checking;
    const store = monitorFor(viewer);
    const before = new Set(store.read().notifications.map((n) => n.id));
    checking = checkMonitored(gh, store)
      .then(() => {
        // Not waited on: the next check doesn't wait on the computer showing this one's news.
        const news = store.read().notifications.filter((n) => !n.read && !before.has(n.id));
        void showOnDesktop(news).catch(() => {});
      })
      .catch(() => {})
      .finally(() => (checking = null));
    return checking;
  };
  if (options.monitorEvery) setInterval(checkMonitor, options.monitorEvery).unref();

  const signIn = async (token: string, source: 'device' | 'token' | 'gh') => {
    const { viewer, scopes } = await validateToken(token, fetchImpl);
    config.setAuth({ token, source, login: viewer.login, scopes, createdAt: new Date().toISOString() });
    // A new client for the new sign-in: the last one's requests, still running, are told apart.
    client = null;
    memory.clear();
    // Signed in: the day's collection starts now, without waiting for a page.
    collect();
    return viewer;
  };

  const app = new Hono();

  // Only answer requests addressed to this machine (blocks DNS rebinding), and require a
  // custom header on writes so other websites cannot trigger them from the browser.
  app.use('*', async (c, next) => {
    const host = (c.req.header('host') ?? '').replace(/:\d+$/, '');
    if (!LOCAL_HOSTS.has(host)) return c.text('Forbidden', 403);
    if (c.req.method !== 'GET' && c.req.path.startsWith('/api') && c.req.header('x-gitmetrics') !== '1') {
      return c.json({ error: 'Missing request header.', status: 403 }, 403);
    }
    await next();
  });

  /**
   * Signed out when GitHub refuses the token, unless the refusal was for a token already replaced: a
   * slow request made with the last one, answered after signing in again, mustn't sign out the new one.
   */
  function refused(error: GitHubError) {
    if (error.status === 401 && (!error.from || error.from === client?.gh)) config.clearAuth();
  }

  app.onError((error, c) => {
    if (error instanceof GitHubError) {
      // Signed out, unless the refusal was for a token already replaced: a slow request made with the
      // last one, answered after signing in again, mustn't sign out the new one.
      refused(error);
      const status = error.status === 403 && /rate limit/i.test(error.message) ? 429 : error.status;
      return c.json({ error: error.message, status }, status as 400);
    }
    console.error(error);
    return c.json({ error: 'Something went wrong on the local server.', status: 500 }, 500);
  });

  const currentUpdate = () =>
    (typeof options.update === 'function' ? options.update() : options.update) ??
    ({ current: '', latest: null, available: false, command: null } satisfies UpdateInfo);

  /** Whether a click can restart into the update: one there, and started through npx. */
  const canRestart = (update: UpdateInfo) =>
    Boolean(options.restart && update.available && update.command?.startsWith('npx '));

  app.get('/api/update', (c) => {
    const update = currentUpdate();
    return c.json({ ...update, restart: canRestart(update) } satisfies UpdateInfo);
  });

  // Brings the newer version in: it starts beside this one and takes its place once it's ready, so
  // the page only has to wait and reload. This one keeps running until then, and if it never comes.
  app.post('/api/update/restart', async (c) => {
    const update = currentUpdate();
    // As the update card says: installed with npm, the update is the npm command, not this.
    if (!options.restart || !canRestart(update)) {
      return c.json({ error: 'There is no update to restart into.', status: 400 }, 400);
    }
    if (!(await options.restart())) {
      return c.json({ error: "Couldn't start the new version.", status: 500 }, 500);
    }
    return c.json({ ok: true, version: update.latest });
  });

  // Ends GitMetrics, once its answer is on its way: running in the background, it has no Ctrl+C.
  // Signed in or not, so a newer version can take its place from the sign-in screen too.
  app.post('/api/quit', (c) => {
    if (!options.quit) return c.json({ error: 'Not available.', status: 400 }, 400);
    setTimeout(options.quit, 300);
    return c.json({ ok: true });
  });

  // Auth ------------------------------------------------------------------

  app.get('/api/auth/status', async (c) => {
    const gh = github();
    const status: AuthStatus = {
      authenticated: false,
      methods: { device: Boolean(clientId()), gh: Boolean(await ghToken()) },
    };
    if (!gh) return c.json(status);
    const checked = config.auth!.token;
    let user: Awaited<ReturnType<typeof validateToken>>;
    try {
      // Never an old answer: a token refused since must sign out now, not minutes later.
      user = await memory.wrap(
        `viewer:${config.auth!.login}`,
        5 * MINUTE,
        () => validateToken(checked, fetchImpl),
        {
          stale: false,
        },
      );
    } catch (error) {
      if (!(error instanceof GitHubError && error.status === 401)) throw error;
      // Refused: signed out, but only if that token is still the one kept. Answered late, after
      // signing in again, the new sign-in stays.
      if (config.auth?.token === checked) config.clearAuth();
      return c.json({ error: error.message, status: 401 }, 401);
    }
    return c.json({
      ...status,
      authenticated: true,
      viewer: user.viewer,
      scopes: user.scopes,
      source: config.auth!.source,
      home: config.homeFor(config.auth!.login),
    } satisfies AuthStatus);
  });

  app.post('/api/auth/device/start', async (c) => {
    device = new DeviceFlow(fetchImpl);
    return c.json(await device.start());
  });

  app.post('/api/auth/device/poll', async (c) => {
    const { token, ...result } = await device.poll();
    if (token) await signIn(token, 'device');
    return c.json(result);
  });

  app.post('/api/auth/token', async (c) => {
    const body = await c.req.json<{ token?: string }>().catch(() => ({ token: undefined }));
    const token = body.token?.trim();
    if (!token) return c.json({ error: 'Paste a token to continue.', status: 400 }, 400);
    return c.json({ viewer: await signIn(token, 'token') });
  });

  app.post('/api/auth/gh', async (c) => {
    const token = await ghToken();
    if (!token) return c.json({ error: 'No GitHub CLI session was found.', status: 404 }, 404);
    return c.json({ viewer: await signIn(token, 'gh') });
  });

  app.post('/api/auth/logout', (c) => {
    config.clearAuth();
    memory.clear();
    client = null;
    return c.json({ ok: true });
  });

  // A click on one of the computer's notifications: it's read, and its page opens (GitHub's when
  // GitMetrics has none). Signed out meanwhile, GitMetrics opens, where signing in is.
  app.get('/api/notification/:id/open', (c) => {
    const login = config.auth?.login;
    if (!login) return c.redirect('/');
    const store = monitorFor(login);
    const found = store.read().notifications.find((n) => n.id === c.req.param('id'));
    if (!found) return c.redirect('/');
    // Read only through the link GitMetrics gave: opening its page is all another site could do.
    if (c.req.query('t') === config.notificationToken) store.markRead([found.id]);
    return c.redirect(clickedPath(found));
  });

  // Everything below needs a signed-in user.
  app.use('/api/*', async (c, next) => {
    if (c.req.path.startsWith('/api/auth/')) return next();
    const gh = github();
    if (!gh) return c.json({ error: 'You are not signed in.', status: 401 }, 401);
    // Keeps the traffic history growing: once a day, in the background, never in the way.
    collect();
    await next();
  });

  // A repository opened in GitMetrics keeps its traffic collected for a year. Only once its page
  // loaded, so a mistyped address doesn't count; the pull request list's baselines aren't visits,
  // nor what the app reads ahead before anyone opens it.
  app.use('/api/repos/:owner/:repo/*', async (c, next) => {
    await next();
    const { owner, repo } = c.req.param();
    if (
      c.res.status !== 200 ||
      !NAME.test(owner) ||
      !NAME.test(repo) ||
      c.req.path.endsWith('/baseline') ||
      c.req.header('x-gitmetrics-ahead') === '1'
    )
      return;
    collection.visit(config.auth!.login, `${owner}/${repo}`);
  });

  app.get('/api/rate-limit', async (c) => {
    const gh = github()!;
    // GET /rate_limit does not count against the limit, so these readings are free.
    // Read it fresh when unknown or when the hourly window has already reset.
    const passed = (reading: { resetAt: string } | null | undefined) =>
      !reading || new Date(reading.resetAt).getTime() <= Date.now();
    if (passed(gh.rateLimit) || passed(gh.graphqlRateLimit)) {
      type Budget = { limit: number; remaining: number; reset: number };
      const { resources } = await gh.get<{ resources: { core: Budget; graphql?: Budget } }>('/rate_limit');
      const reading = (budget: Budget) => ({
        limit: budget.limit,
        remaining: budget.remaining,
        resetAt: new Date(budget.reset * 1000).toISOString(),
      });
      gh.rateLimit = reading(resources.core);
      if (resources.graphql) gh.graphqlRateLimit = reading(resources.graphql);
    }
    // GraphQL's too, read with REST's whenever either isn't known for this hour: what's loaded
    // ahead keeps to both.
    return c.json({
      ...gh.rateLimit!,
      graphql: passed(gh.graphqlRateLimit) ? null : gh.graphqlRateLimit,
    } satisfies RateLimitInfo);
  });

  app.get('/api/repos', async (c) => {
    const gh = github()!;
    const repos = await memory.wrap(`${config.auth!.login}:repos`, 10 * MINUTE, () => listRepos(gh));
    return c.json({ repos, favorites: config.favorites } satisfies ReposResponse);
  });

  // Your own repositories and your pins: the home page's, in a moment, while every organization's
  // repositories are still being read for the rest.
  app.get('/api/repos/own', async (c) => {
    const gh = github()!;
    const favorites = config.favorites;
    const login = config.auth!.login;
    // Your list and each pin kept apart: a new pin is read alone, not everything again.
    const repos = await listOwnRepos(gh, favorites, {
      own: (load) => memory.wrap(`${login}:repos-own`, 10 * MINUTE, load),
      pin: (name, load) => memory.wrap(`${login}:repo-pin:${name.toLowerCase()}`, 10 * MINUTE, load),
    });
    return c.json({ repos, favorites } satisfies ReposResponse);
  });

  // Your accounts and organizations, from one quick query: the sidebar lists them at once, before
  // every repository has been read.
  app.get('/api/owners', async (c) => {
    const gh = github()!;
    const owners = await memory.wrap(`${config.auth!.login}:owners`, 10 * MINUTE, () => listOwners(gh));
    return c.json({ owners });
  });

  // Your pull requests, across every repository ---------------------------------

  /** What a repository's merged pull requests usually look like, kept for an hour. */
  const baseline = (gh: GitHubClient, repo: string) =>
    memory.wrap(`${config.auth!.login}:baseline:${repo.toLowerCase()}`, 60 * MINUTE, () =>
      getBaseline(gh, repo),
    );

  const myPulls = (
    state: 'open' | 'closed',
    owner = '',
    search?: { text: string; tab: PullFilter },
    person = '',
  ) => {
    const gh = github()!;
    const login = config.auth!.login;
    const searched = search ? `:${search.tab}:${search.text.toLowerCase()}` : '';
    // Someone else's, or yours: your own name asked for is the same as yours.
    const other = person && person.toLowerCase() !== login.toLowerCase() ? person : '';
    return memory.wrap(
      `${login}:my-pulls:${other ? `user=${other.toLowerCase()}:` : ''}${state}:${owner.toLowerCase()}${searched}`,
      2 * MINUTE,
      () => getMyPulls(gh, login, state, owner || undefined, search, other || undefined),
    );
  };

  app.get('/api/pulls', async (c) => {
    const state = c.req.query('state') === 'closed' ? 'closed' : 'open';
    // Only an account name reaches the search, so nothing else can be slipped into it.
    const owner = c.req.query('owner') ?? '';
    if (owner && !ACCOUNT.test(owner)) return c.json({ error: 'Invalid account.', status: 400 }, 400);
    // Someone else's pull requests, as far as your access lets you see.
    const person = c.req.query('user') ?? '';
    if (person && !ACCOUNT.test(person)) return c.json({ error: 'Invalid user.', status: 400 }, 400);
    // A text search: plain words only, looked up on GitHub for the open tab.
    const text = (c.req.query('q') ?? '').trim();
    const tab = (c.req.query('tab') ?? 'all') as PullFilter;
    if (text && (text.length > 100 || !SEARCH_TEXT.test(text) || !TABS.has(tab))) {
      return c.json({ error: 'Invalid search.', status: 400 }, 400);
    }
    const search = text ? { text, tab } : undefined;
    return c.json(await myPulls(state, owner, search, person));
  });

  // A repository's usual review and merge times, to put its pull requests in context.
  // What the monitor's choice needs of a repository (its default branch, and whether traffic can be
  // read), for Settings, which opens it without the repository's page: one request.
  app.get('/api/repos/:owner/:repo/monitoring', async (c) => {
    const { owner, repo } = c.req.param();
    if (!NAME.test(owner) || !NAME.test(repo)) {
      return c.json({ error: 'Invalid repository name.', status: 400 }, 400);
    }
    const details = toDetails(await rawRepo(github()!, owner, repo));
    return c.json({
      fullName: details.fullName,
      ownerAvatarUrl: details.ownerAvatarUrl,
      defaultBranch: details.defaultBranch,
      canPush: details.canPush,
    } satisfies RepoMonitorTarget);
  });

  app.get('/api/repos/:owner/:repo/baseline', async (c) => {
    const { owner, repo } = c.req.param();
    if (!NAME.test(owner) || !NAME.test(repo)) {
      return c.json({ error: 'Invalid repository name.', status: 400 }, 400);
    }
    const { firstReviewHours, mergeHours, size, sample } = await baseline(github()!, `${owner}/${repo}`);
    return c.json({ firstReviewHours, mergeHours, size, sample } satisfies RepoBaseline);
  });

  // Which files and folders a pull request's commits keep coming back to. Read apart from the
  // rest of the page, since it takes one request per commit the first time.
  app.get('/api/repos/:owner/:repo/pull/:number/churn', async (c) => {
    const { owner, repo, number } = c.req.param();
    if (!NAME.test(owner) || !NAME.test(repo) || !/^\d{1,9}$/.test(number)) {
      return c.json({ error: 'Invalid pull request.', status: 400 }, 400);
    }
    const gh = github()!;
    const churn = await memory.wrap(
      `${config.auth!.login}:pull-churn:${owner}/${repo}#${number}`.toLowerCase(),
      10 * MINUTE,
      () => getPullChurn(gh, commitCache, owner, repo, Number(number)),
    );
    return c.json({ churn });
  });

  // One pull request, everything about it exact.
  // Whom to ask for a review of a pull request: suggested only, as GitMetrics never asks on GitHub.
  app.get('/api/repos/:owner/:repo/pull/:number/reviewers', async (c) => {
    const { owner, repo, number } = c.req.param();
    if (!NAME.test(owner) || !NAME.test(repo) || !/^\d{1,9}$/.test(number)) {
      return c.json({ error: 'Invalid pull request.', status: 400 }, 400);
    }
    const gh = github()!;
    const result = await memory.wrap(
      `${config.auth!.login}:pull-reviewers:${owner}/${repo}#${number}`.toLowerCase(),
      10 * MINUTE,
      () => getSuggestions(gh, owner, repo, Number(number)),
    );
    if (!result) return c.json({ error: 'Pull request not found.', status: 404 }, 404);
    return c.json(result);
  });

  app.get('/api/repos/:owner/:repo/pull/:number', async (c) => {
    const { owner, repo, number } = c.req.param();
    if (!NAME.test(owner) || !NAME.test(repo) || !/^\d{1,9}$/.test(number)) {
      return c.json({ error: 'Invalid pull request.', status: 400 }, 400);
    }
    const gh = github()!;
    const pull = await memory.wrap(
      `${config.auth!.login}:pull:${owner}/${repo}#${number}`.toLowerCase(),
      2 * MINUTE,
      () => getPull(gh, owner, repo, Number(number)),
    );
    if (!pull) return c.json({ error: 'Pull request not found.', status: 404 }, 404);
    return c.json(pull);
  });

  // Repositories anywhere on GitHub, for opening one that is not in your own list; or only one
  // account's, for the search scoped to it.
  app.get('/api/search/repos', async (c) => {
    const text = (c.req.query('q') ?? '').trim();
    const owner = c.req.query('owner');
    if (
      text.length > 100 ||
      !SEARCH.test(text) ||
      (owner !== undefined && (!ACCOUNT.test(owner) || text.includes('/')))
    ) {
      return c.json({ error: 'Invalid search.', status: 400 }, 400);
    }
    const key = `${config.auth!.login}:search:${owner?.toLowerCase() ?? ''}:${text.toLowerCase()}`;
    const repos = await memory.wrap(key, 10 * MINUTE, () => searchRepos(github()!, text, owner));
    return c.json({ repos } satisfies SearchResponse);
  });

  // Pull requests and issues of one repository by their title, for the search scoped to it.
  app.get('/api/search/issues', async (c) => {
    const text = (c.req.query('q') ?? '').trim();
    const [owner, name, extra] = (c.req.query('repo') ?? '').split('/');
    if (
      !owner ||
      !name ||
      extra !== undefined ||
      !ACCOUNT.test(owner) ||
      !NAME.test(name) ||
      text.length > 100 ||
      !SEARCH_TEXT.test(text)
    ) {
      return c.json({ error: 'Invalid search.', status: 400 }, 400);
    }
    const repo = `${owner}/${name}`;
    const key = `${config.auth!.login}:search-issues:${repo.toLowerCase()}:${text.toLowerCase()}`;
    const items = await memory.wrap(key, 5 * MINUTE, () => searchIssues(github()!, repo, text));
    return c.json({ items } satisfies IssueSearchResponse);
  });

  // Accounts ------------------------------------------------------------------

  // A user's or an organization's page.
  app.get('/api/accounts/:login', async (c) => {
    const login = c.req.param('login');
    if (!ACCOUNT.test(login)) return c.json({ error: 'Invalid account.', status: 400 }, 400);
    const account = await memory.wrap(
      `${config.auth!.login}:account:${login.toLowerCase()}`,
      10 * MINUTE,
      () => getAccount(github()!, login),
    );
    if (!account) {
      // An app has no account, but a page on GitHub: say so, rather than that nothing has the name.
      const app = await memory.wrap(`${config.auth!.login}:app:${login.toLowerCase()}`, 10 * MINUTE, () =>
        getApp(github()!, login),
      );
      return app
        ? c.json({ error: 'This is an app, not an account.', status: 404, app }, 404)
        : c.json({ error: 'No user or organization has this name.', status: 404 }, 404);
    }
    return c.json(account);
  });

  // Stars, forks and languages over an account's repositories: apart, as they take longer.
  app.get('/api/accounts/:login/totals', async (c) => {
    const login = c.req.param('login');
    if (!ACCOUNT.test(login)) return c.json({ error: 'Invalid account.', status: 400 }, 400);
    const totals = await memory.wrap(
      `${config.auth!.login}:account-totals:${login.toLowerCase()}`,
      10 * MINUTE,
      () => getAccountTotals(github()!, login),
    );
    return c.json({ totals });
  });

  // An organization's people and teams, and any account's security and quality and sponsors.
  // The teams one member of an organization belongs to.
  app.get('/api/accounts/:login/teams/:member', async (c) => {
    const { login, member } = c.req.param();
    if (!ACCOUNT.test(login) || !ACCOUNT.test(member)) {
      return c.json({ error: 'Invalid account.', status: 400 }, 400);
    }
    const result = await memory.wrap(
      `${config.auth!.login}:member-teams:${login.toLowerCase()}:${member.toLowerCase()}`,
      10 * MINUTE,
      () => getMemberTeams(github()!, login, member),
    );
    if (!result) return c.json({ error: 'No organization has this name.', status: 404 }, 404);
    return c.json(result);
  });

  // The people in one of its teams, read when the team is opened on its Teams page. A team's slug is
  // its name made into a word: letters, digits and the dashes, underscores and dots between them.
  const TEAM_SLUG = /^[A-Za-z0-9][A-Za-z0-9._-]{0,99}$/;
  app.get('/api/accounts/:login/teams/:slug/members', async (c) => {
    const { login, slug } = c.req.param();
    if (!ACCOUNT.test(login) || !TEAM_SLUG.test(slug)) {
      return c.json({ error: 'Invalid team.', status: 400 }, 400);
    }
    const result = await memory.wrap(
      `${config.auth!.login}:team-members:${login.toLowerCase()}:${slug.toLowerCase()}`,
      10 * MINUTE,
      () => getTeamMembers(github()!, login, slug),
    );
    if (!result) return c.json({ error: 'No such team that you can see.', status: 404 }, 404);
    return c.json(result);
  });

  // The repositories one of its teams can reach, read when asked for on its fold.
  app.get('/api/accounts/:login/teams/:slug/repositories', async (c) => {
    const { login, slug } = c.req.param();
    if (!ACCOUNT.test(login) || !TEAM_SLUG.test(slug)) {
      return c.json({ error: 'Invalid team.', status: 400 }, 400);
    }
    const result = await memory.wrap(
      `${config.auth!.login}:team-repositories:${login.toLowerCase()}:${slug.toLowerCase()}`,
      10 * MINUTE,
      () => getTeamRepositories(github()!, login, slug),
    );
    if (!result) return c.json({ error: 'No such team that you can see.', status: 404 }, 404);
    return c.json(result);
  });

  const ORG_PAGES: Record<string, (gh: GitHubClient, login: string) => Promise<unknown>> = {
    people: getPeople,
    teams: getTeams,
    sponsors: getSponsors,
  };
  // One exact route each: a pattern like {people|teams|sponsors} isn't anchored, and would answer
  // for any page with one of those words in it.
  const orgPage = (page: string, login: string) =>
    memory.wrap(`${config.auth!.login}:account-${page}:${login.toLowerCase()}`, 10 * MINUTE, () =>
      ORG_PAGES[page]!(github()!, login),
    );
  for (const page of Object.keys(ORG_PAGES)) {
    app.get(`/api/accounts/:login/${page}`, async (c) => {
      const login = c.req.param('login');
      if (!ACCOUNT.test(login)) return c.json({ error: 'Invalid account.', status: 400 }, 400);
      const result = await orgPage(page, login);
      if (result === null) return c.json({ error: 'No organization has this name.', status: 404 }, 404);
      return c.json(result);
    });
  }

  // The people in the organizations you belong to, for Radar's Who: read through each one's People
  // page, so what one has read the other doesn't read again.
  app.get('/api/people/known', async (c) => {
    const viewer = config.auth!.login;
    const known = await memory.wrap(`${viewer}:known-people`, 10 * MINUTE, async () => {
      const organizations = await ownOrganizations(github()!);
      const people = new Map<string, KnownPerson>();
      await mapLimit(organizations, 4, async (org) => {
        // One organization that can't be read leaves the others' people.
        const page = (await orgPage('people', org).catch(() => null)) as PeopleResponse | null;
        for (const person of page?.people ?? []) {
          if (person.login.toLowerCase() === viewer.toLowerCase()) continue;
          const seen = people.get(person.login);
          if (seen) seen.organizations.push(org);
          else {
            people.set(person.login, {
              login: person.login,
              name: person.name,
              avatarUrl: person.avatarUrl,
              organizations: [org],
            });
          }
        }
      });
      return {
        organizations,
        people: [...people.values()].sort((a, b) => a.login.localeCompare(b.login)),
      };
    });
    return c.json(known);
  });

  // An organization's quality and security pages measure the same repositories: read once for both.
  const orgRepos = (login: string) =>
    memory.wrap(`${config.auth!.login}:org-repos:${login.toLowerCase()}`, 10 * MINUTE, () =>
      readOrgRepos(github()!, login),
    );
  const orgSecurity = (login: string) =>
    memory.wrap(`${config.auth!.login}:org-security:${login.toLowerCase()}`, 10 * MINUTE, async () => {
      const repos = await orgRepos(login);
      return repos ? getSecurity(github()!, repos) : null;
    });

  // Null for an account with too many repositories to read: an answer, not a miss.
  app.get('/api/accounts/:login/quality', async (c) => {
    const login = c.req.param('login');
    if (!ACCOUNT.test(login)) return c.json({ error: 'Invalid account.', status: 400 }, 400);
    const repos = await orgRepos(login);
    return c.json({ quality: repos ? buildQuality(repos) : null });
  });

  app.get('/api/accounts/:login/security', async (c) => {
    const login = c.req.param('login');
    if (!ACCOUNT.test(login)) return c.json({ error: 'Invalid account.', status: 400 }, 400);
    return c.json({ security: await orgSecurity(login) });
  });

  // Open Dependabot alerts in detail, read after the security page's counts as they take longer:
  // from the repositories it found alerts on.
  app.get('/api/accounts/:login/alerts', async (c) => {
    const login = c.req.param('login');
    if (!ACCOUNT.test(login)) return c.json({ error: 'Invalid account.', status: 400 }, 400);
    return c.json(
      await memory.wrap(
        `${config.auth!.login}:account-alerts:${login.toLowerCase()}`,
        10 * MINUTE,
        // The counts read with it, so the alerts are checked against new ones, not old ones.
        async () => {
          const security = await orgSecurity(login);
          return getAlertDetails(github()!, security?.alerts?.repositories ?? []);
        },
        // Alerts that changed while read are shown as such, but not kept, nor put in place of a full read.
        { worth: (details) => details.details !== null },
      ),
    );
  });

  // The repositories of an account outside your own list.
  app.get('/api/accounts/:login/repos', async (c) => {
    const login = c.req.param('login');
    if (!ACCOUNT.test(login)) return c.json({ error: 'Invalid account.', status: 400 }, 400);
    const organization = c.req.query('kind') === 'organization';
    return c.json(
      await memory.wrap(
        `${config.auth!.login}:account-repos:${organization ? 'org' : 'user'}:${login.toLowerCase()}`,
        10 * MINUTE,
        () => getAccountRepos(github()!, login, organization),
      ),
    );
  });

  // Someone's activity with pull requests over a period, in all of GitHub, one account or one repo.
  const ACTIVITY_DAYS = new Set([30, 90, 180, 365, 730]);
  /** The period: the last ?days= days (30, 90, 180, 365 or 730), or ?from= to ?to=, days both included. */
  const activityPeriod = (c: Context): Period | null => {
    const from = c.req.query('from');
    const to = c.req.query('to');
    if (from !== undefined || to !== undefined) return customPeriod(from ?? '', to ?? '');
    const days = Number(c.req.query('days') ?? 90);
    return ACTIVITY_DAYS.has(days) ? period(days) : null;
  };
  /** The scope in ?in=: nothing for all of GitHub, a login for an account, owner/name for a repo. */
  const activityScope = (value: string | undefined): ActivityScope | null => {
    const text = (value ?? '').trim();
    if (!text) return { kind: 'all' };
    const [owner, name, extra] = text.split('/');
    if (name !== undefined) {
      return extra === undefined && ACCOUNT.test(owner!) && NAME.test(name)
        ? { kind: 'repo', name: text }
        : null;
    }
    return ACCOUNT.test(text) ? { kind: 'account', name: text } : null;
  };
  /** A scope no account or repository you can see has: a miss, not a failure. */
  const unknownScope = (error: unknown) =>
    error instanceof UnknownScope ||
    (error instanceof GitHubError && /cannot be searched/i.test(error.message));
  const activityRoute =
    (
      load: (gh: GitHubClient, login: string, scope: ActivityScope, range: Period) => Promise<unknown>,
      kind: string,
    ) =>
    async (c: Context) => {
      const login = c.req.param('login') ?? '';
      const scope = activityScope(c.req.query('in'));
      const range = activityPeriod(c);
      if (!ACCOUNT.test(login) || !scope || !range) {
        return c.json({ error: 'Invalid user, scope or period.', status: 400 }, 400);
      }
      const where = scope.kind === 'all' ? '' : scope.name.toLowerCase();
      try {
        const result = await memory.wrap(
          `${config.auth!.login}:activity-${kind}:${login.toLowerCase()}:${where}:${range.from}..${range.to}`,
          10 * MINUTE,
          () => load(github()!, login, scope, range),
        );
        if (result === null) return c.json({ error: 'No user has this name.', status: 404 }, 404);
        return c.json(result);
      } catch (error) {
        if (unknownScope(error)) {
          return c.json({ error: 'No account or repository you can see has this name.', status: 404 }, 404);
        }
        throw error;
      }
    };
  app.get('/api/activity/:login', activityRoute(getActivity, 'summary'));
  // What they commented on: asked only when it's opened, as it's another search of its own.
  app.get('/api/activity/:login/commented', activityRoute(getCommented, 'commented'));
  // The descriptions of pull requests, by their ids: for a report, only when it asks for them.
  app.post('/api/activity/descriptions', async (c) => {
    const body = (await c.req.json().catch(() => null)) as { ids?: unknown } | null;
    const ids = body?.ids;
    const valid =
      Array.isArray(ids) &&
      ids.length <= 2000 &&
      ids.every((id) => typeof id === 'string' && /^[A-Za-z0-9_=-]{1,100}$/.test(id));
    if (!valid) return c.json({ error: 'Invalid pull request ids.', status: 400 }, 400);
    return c.json({ descriptions: await getDescriptions(github()!, ids as string[]) });
  });

  // Accounts whose login matches, for the quick search.
  app.get('/api/search/accounts', async (c) => {
    const text = (c.req.query('q') ?? '').trim();
    if (!ACCOUNT.test(text)) return c.json({ error: 'Invalid search.', status: 400 }, 400);
    // People alone, for Radar; people and organizations, for the quick search.
    const users = c.req.query('type') === 'user';
    const accounts = await memory.wrap(
      `${config.auth!.login}:search-${users ? 'users' : 'accounts'}:${text.toLowerCase()}`,
      10 * MINUTE,
      () => searchAccounts(github()!, text, { users }),
    );
    return c.json({ accounts });
  });

  app.get('/api/rankings/:mode', async (c) => {
    const gh = github()!;
    const login = config.auth!.login;
    const mode = c.req.param('mode');
    // An organization's, for a home page about it: its repositories rather than yours.
    const org = c.req.query('owner');
    if (org !== undefined) {
      if (!ACCOUNT.test(org)) return c.json({ error: 'Invalid account.', status: 400 }, 400);
      const key = `${login}:ranking:${mode}:org:${org.toLowerCase()}`;
      if (mode === 'activity') {
        return c.json(await memory.wrap(key, 30 * MINUTE, () => getActivityRanking(gh, new Date(), org)));
      }
      if (mode === 'traffic') {
        return c.json(
          await memory.wrap(key, 30 * MINUTE, async () => {
            // Only where it can be read, and not hundreds: one request each.
            return getTrafficRanking(gh, traffic, await getPushableRepos(gh, org));
          }),
        );
      }
      return c.json({ error: 'Unknown ranking.', status: 404 }, 404);
    }
    if (mode === 'activity') {
      return c.json(
        await memory.wrap(`${login}:ranking:activity`, 30 * MINUTE, () => getActivityRanking(gh)),
      );
    }
    if (mode === 'traffic') {
      return c.json(
        // Your repositories read with it, so it's never built on an old list.
        await memory.wrap(`${login}:ranking:traffic`, 30 * MINUTE, async () => {
          const repos = await ownRepos(gh);
          const owned = repos.filter((r) => r.owner.toLowerCase() === login.toLowerCase() && !r.fork);
          return getTrafficRanking(gh, traffic, owned);
        }),
      );
    }
    return c.json({ error: 'Unknown ranking.', status: 404 }, 404);
  });

  // Whose work the home page is about: yours, or one of your organizations'. Chosen after each
  // sign-in, kept for the session, and changed in Settings meanwhile.
  app.put('/api/home', async (c) => {
    const body: unknown = await c.req.json().catch(() => null);
    const focus = (body as { focus?: unknown } | null)?.focus;
    if (typeof focus !== 'string' || !ACCOUNT.test(focus)) {
      return c.json({ error: 'Invalid home.', status: 400 }, 400);
    }
    // You, or one of your organizations: the list the first screen shows, as it's cached.
    const login = config.auth!.login;
    if (focus.toLowerCase() !== login.toLowerCase()) {
      const owners = await memory.wrap(`${login}:owners`, 10 * MINUTE, () => listOwners(github()!));
      if (!owners.some((o) => o.login.toLowerCase() === focus.toLowerCase())) {
        return c.json({ error: 'That is not one of your organizations.', status: 400 }, 400);
      }
    }
    config.setHome(login, focus);
    return c.json({ home: focus });
  });

  // Your pinned repositories, from this computer alone: the sidebar lists them at once, before
  // every repository has been read from GitHub.
  app.get('/api/favorites', (c) => c.json({ favorites: config.favorites }));

  // One repository pinned or unpinned, applied to the pins as they are now, in one step: two clicks
  // in a row, or in two tabs, never save over each other.
  app.post('/api/favorites/pin', async (c) => {
    const body = await c.req
      .json<{ fullName?: unknown; pin?: unknown }>()
      .catch(() => ({}) as Record<string, unknown>);
    const fullName = typeof body.fullName === 'string' ? body.fullName : '';
    const [owner, name, extra] = fullName.split('/');
    // A repository's own name only, as GitHub allows it: nothing that could lead anywhere else.
    if (
      !owner ||
      !name ||
      extra !== undefined ||
      !ACCOUNT.test(owner) ||
      !NAME.test(name) ||
      name === '.' ||
      name === '..' ||
      typeof body.pin !== 'boolean'
    ) {
      return c.json({ error: 'Invalid repository.', status: 400 }, 400);
    }
    const now = config.favorites;
    const already = now.some((f) => f.toLowerCase() === fullName.toLowerCase());
    if (already !== body.pin) {
      const without = now.filter((f) => f.toLowerCase() !== fullName.toLowerCase());
      config.setFavorites(body.pin ? [...without, fullName] : without);
    }
    return c.json({ favorites: config.favorites });
  });

  app.put('/api/favorites', async (c) => {
    const body = await c.req.json<{ favorites?: unknown }>().catch(() => ({ favorites: [] }));
    const favorites = Array.isArray(body.favorites)
      ? body.favorites.filter((f): f is string => typeof f === 'string' && f.includes('/'))
      : [];
    config.setFavorites(favorites);
    return c.json({ favorites: config.favorites });
  });

  app.post('/api/cache/clear', (c) => {
    memory.clear();
    commitCache.clear();
    return c.json({ ok: true });
  });

  // Repository sections ---------------------------------------------------

  // A repository as GitHub gives it, read once for all that need it at the same time (its overview,
  // stars, monthly counts, the monitor's choice): yours, as it holds your permissions on it, and as
  // fresh as the overview, which shows them.
  const rawRepo = (gh: GitHubClient, owner: string, repo: string) =>
    memory.wrap(`${config.auth!.login}:repo:${owner}/${repo}`.toLowerCase(), 5 * MINUTE, () =>
      getRepo(gh, owner, repo),
    );
  const repoTotal = async (gh: GitHubClient, owner: string, repo: string) =>
    (await rawRepo(gh, owner, repo)).stargazers_count;

  // How long each answer counts as new. Past that it's still shown at once while a newer one is read
  // behind it, so these only say how far behind a page may be: short for what moves fast (pull
  // requests, issues, runs), longer for what moves slowly or costs many requests (stars, contributors).
  // `worth` says whether an answer is whole enough to keep: one that isn't is shown, then read again
  // the next time it's asked for.
  const sections: Record<string, { ttl: number; load: Section; worth?: (answer: unknown) => boolean }> = {
    overview: { ttl: 5 * MINUTE, load: (gh, o, r) => getOverview(gh, o, r, () => rawRepo(gh, o, r)) },
    stars: { ttl: 30 * MINUTE, load: async (gh, o, r) => getStars(gh, o, r, await repoTotal(gh, o, r)) },
    traffic: { ttl: 30 * MINUTE, load: (gh, o, r) => getTraffic(gh, traffic, o, r) },
    commits: { ttl: 15 * MINUTE, load: (gh, o, r) => getCommits(gh, o, r) },
    pulls: { ttl: 5 * MINUTE, load: (gh, o, r) => getPulls(gh, o, r) },
    issues: { ttl: 5 * MINUTE, load: (gh, o, r) => getIssues(gh, o, r) },
    contributors: { ttl: 60 * MINUTE, load: (gh, o, r) => getContributors(gh, o, r) },
    files: {
      ttl: 60 * MINUTE,
      load: (gh, o, r, c) => {
        const limit = Math.min(Math.max(Number(c.req.query('commits')) || 100, 20), 300);
        return getFiles(gh, commitCache, o, r, limit);
      },
    },
    actions: { ttl: 5 * MINUTE, load: (gh, o, r) => getActions(gh, o, r) },
    releases: { ttl: 15 * MINUTE, load: (gh, o, r) => getReleases(gh, o, r) },
    deployments: { ttl: 10 * MINUTE, load: (gh, o, r) => getDeployments(gh, o, r) },
    security: { ttl: 10 * MINUTE, load: (gh, o, r) => getRepoSecurity(gh, o, r) },
    // Asked of GitHub only where the repository says it has Discussions on (its details, read
    // already for its overview); whole only with what search gives.
    discussions: {
      ttl: 10 * MINUTE,
      load: async (gh, o, r) => getDiscussions(gh, o, r, (await rawRepo(gh, o, r)).has_discussions ?? false),
      worth: discussionsWorth,
    },
    // About 650 pull requests with their reviews: read once an hour, or on Refresh. The period is
    // checked before this, so only the three valid ones are ever read and kept.
    reviewers: {
      ttl: 60 * MINUTE,
      load: (gh, o, r, c) => getReviewers(gh, o, r, Number(c.req.query('months') ?? 6) as ReviewerPeriod),
      // Stretches GitHub didn't answer for in time: read again the next time, not kept for an hour.
      worth: (answer) => !(answer as { missed?: number }).missed,
    },
  };

  // Monthly pull request or issue counts for any window, straight from GitHub search.
  app.get('/api/repos/:owner/:repo/monthly/:kind', async (c) => {
    const { owner, repo, kind } = c.req.param();
    if (!NAME.test(owner) || !NAME.test(repo)) {
      return c.json({ error: 'Invalid repository name.', status: 400 }, 400);
    }
    if (kind !== 'pr' && kind !== 'issue' && kind !== 'discussion') {
      return c.json({ error: 'Unknown kind.', status: 404 }, 404);
    }
    const range = c.req.query('range') ?? '12';
    if (!/^(all|\d{1,3})$/.test(range)) return c.json({ error: 'Unknown range.', status: 400 }, 400);
    const gh = github()!;
    const meta = await rawRepo(gh, owner, repo);
    let months: string[];
    try {
      months = windowMonths(range, meta.created_at);
    } catch {
      return c.json({ error: 'Unknown range.', status: 400 }, 400);
    }
    // Pull requests' and issues' months, or discussions', which count opened and answered.
    const count = (): Promise<MonthlyCounts | Awaited<ReturnType<typeof getMonthlyDiscussionCounts>>> =>
      kind === 'discussion'
        ? getMonthlyDiscussionCounts(gh, `${owner}/${repo}`, months)
        : getMonthlyCounts(gh, `${owner}/${repo}`, kind, months);
    const counts = await memory.wrap(
      `${config.auth!.login}:${owner}/${repo}:monthly:${kind}:${range}`,
      30 * MINUTE,
      count,
    );
    return c.json({ months: counts });
  });

  app.get('/api/repos/:owner/:repo/:section', async (c) => {
    const { owner, repo, section } = c.req.param();
    // Its own sections only: not a name every object has, like constructor.
    const entry = Object.hasOwn(sections, section) ? sections[section] : undefined;
    if (!entry) return c.json({ error: 'Unknown section.', status: 404 }, 404);
    // The period as one of its three spellings exactly, so "03" or "3.0" aren't read and kept again.
    const months = c.req.query('months');
    if (section === 'reviewers' && months !== undefined && !REVIEWER_PERIODS.map(String).includes(months)) {
      return c.json({ error: 'Unknown period: 3, 6 or 12 months.', status: 400 }, 400);
    }
    if (!NAME.test(owner) || !NAME.test(repo)) {
      return c.json({ error: 'Invalid repository name.', status: 400 }, 400);
    }

    const gh = github()!;
    const key = `${config.auth!.login}:${owner}/${repo}:${section}:${c.req.query('commits') ?? ''}:${section === 'reviewers' ? (months ?? '6') : ''}`;
    // GitHub still working out its statistics: shown, but not kept, nor put in place of a full one.
    const result = await memory.wrap(key, entry.ttl, () => entry.load(gh, owner, repo, c), {
      worth: (answer) => {
        const state = answer as { pending?: boolean; historyPending?: boolean };
        return !state.pending && !state.historyPending && (entry.worth?.(answer) ?? true);
      },
    });
    return c.json(result);
  });

  // Opening it like an app -------------------------------------------------

  const launchEnv = options.launch ? { ...options.launch, dataDir: config.dir } : null;
  // A macOS app made by an older version opened under Rosetta: brought up to date, in the background.
  if (launchEnv) void refreshMacApp(launchEnv).catch(() => {});
  const launchState = (): LaunchStatus => {
    const status = launchEnv
      ? launchStatus(launchEnv)
      : { supported: false, platform: null, shortcut: false, autostart: false };
    // Set up already, or once and undone since: its launcher, written only then, stays. That tells
    // a choice made with an older version, which didn't keep it, from a Not now.
    const chosen =
      status.shortcut ||
      status.autostart ||
      Boolean(launchEnv && existsSync(launchPaths(launchEnv).launcher));
    const due = config.launchOfferDue() && !chosen;
    return { ...status, offered: !due };
  };
  app.get('/api/launch', (c) => c.json(launchState()));
  app.put('/api/launch', async (c) => {
    if (!launchEnv || !launchState().supported) {
      return c.json({ error: 'Not available on this computer.', status: 400 }, 400);
    }
    const body = (await c.req.json().catch(() => null)) as { shortcut?: unknown; autostart?: unknown } | null;
    const { shortcut, autostart } = body ?? {};
    if (
      (shortcut !== undefined && typeof shortcut !== 'boolean') ||
      (autostart !== undefined && typeof autostart !== 'boolean')
    ) {
      return c.json({ error: 'Invalid choice.', status: 400 }, 400);
    }
    try {
      if (typeof shortcut === 'boolean') await setShortcut(launchEnv, shortcut);
      if (typeof autostart === 'boolean') await setAutostart(launchEnv, autostart);
    } catch (error) {
      console.error(error);
      return c.json({ error: "Couldn't change it on this computer.", status: 500 }, 500);
    }
    config.settleLaunchOffer();
    return c.json(launchState());
  });
  // Not now: offered once more, some weeks on, unless something is chosen in Settings meanwhile.
  app.post('/api/launch/offered', (c) => {
    config.declineLaunchOffer();
    return c.json(launchState());
  });
  // Shows the app in the Finder, on macOS, when asked: one drag from there keeps it in the Dock.
  app.post('/api/launch/reveal', async (c) => {
    if (!launchEnv) return c.json({ error: 'Not available on this computer.', status: 400 }, 400);
    try {
      await revealShortcut(launchEnv);
    } catch {
      return c.json({ error: 'There is no app to show.', status: 400 }, 400);
    }
    return c.json({ ok: true });
  });
  // Monitoring ----------------------------------------------------------------

  // Behind sign-in, like everything here: the signed-in account's own.
  const monitorOf = () => monitorFor(config.auth!.login);
  app.get('/api/monitor', (c) => {
    if (c.req.header('x-gitmetrics-looking') === '1') lookedAt = Date.now();
    return c.json(monitorOf().view());
  });

  // The computer's own notifications: whether they're on, and whether this system lets them show.
  // `enabled` is your choice, as kept: on even while the system blocks them (the note says what to
  // do), so the switch can always turn them off and undo what was put on the computer.
  const desktopStatus = async (): Promise<DesktopStatus> => {
    const availability: DesktopAvailability = notifier
      ? await notifier
          .availability(() => config.desktopNotifications)
          .catch(() => ({ available: false, permission: 'default' as const, note: null }))
      : { available: false, permission: 'default', note: 'Not available on this system.' };
    return { ...availability, enabled: config.desktopNotifications };
  };
  app.get('/api/notifications/desktop', async (c) => c.json(await desktopStatus()));
  app.put('/api/notifications/desktop', async (c) => {
    const body = (await c.req.json().catch(() => null)) as { enabled?: unknown } | null;
    if (typeof body?.enabled !== 'boolean') return c.json({ error: 'Invalid choice.', status: 400 }, 400);
    if (!body.enabled || !notifier) {
      config.setDesktopNotifications(false);
      // What was put on the computer for them is taken off.
      await notifier?.remove().catch(() => {});
      return c.json(await desktopStatus());
    }
    // Asked of the system first (macOS asks you); on only once it lets them show, with one to see.
    const ready = await notifier.prepare().catch(() => null);
    if (!ready?.available || ready.permission !== 'granted') {
      config.setDesktopNotifications(false);
      // Blocked by the system, what was put there stays: it's what you'd allow in its settings, as the
      // note says. With no way to show them, it goes.
      if (!ready?.available) await notifier.remove().catch(() => {});
      return c.json({ ...(ready ?? (await desktopStatus())), enabled: false } satisfies DesktopStatus);
    }
    config.setDesktopNotifications(true);
    await notifier
      .show([
        {
          id: `gitmetrics-sample-${Date.now()}`,
          title: 'GitMetrics',
          body: 'Notifications are on. What the bell tells you will show here too.',
          url: `${appUrl}/`,
        },
      ])
      .catch(() => {});
    return c.json({ ...ready, enabled: true } satisfies DesktopStatus);
  });
  // Starts monitoring someone, or changes what for; with no kinds, stops.
  app.put('/api/monitor/:login', async (c) => {
    const login = c.req.param('login');
    const body: unknown = await c.req.json().catch(() => null);
    const { kinds, in: where, avatarUrl } = (body ?? {}) as Record<string, unknown>;
    const scope = activityScope(typeof where === 'string' ? where : undefined);
    const isKind = (k: unknown): k is MonitorKind => (MONITOR_KINDS as readonly unknown[]).includes(k);
    if (
      !ACCOUNT.test(login) ||
      !scope ||
      !Array.isArray(kinds) ||
      !kinds.every(isKind) ||
      typeof avatarUrl !== 'string' ||
      !/^https:\/\//.test(avatarUrl)
    ) {
      return c.json({ error: 'Invalid monitoring.', status: 400 }, 400);
    }
    const monitor = monitorOf();
    monitor.watch({ login, avatarUrl, scope, kinds: [...new Set(kinds)] });
    return c.json(monitor.view());
  });
  // What you're told about your pull requests, and after how many days a review asked of you waits.
  // Two parts to its path, so no login is ever taken for it.
  app.put('/api/monitor/settings/pulls', async (c) => {
    const body: unknown = await c.req.json().catch(() => null);
    const { kinds, reviewDays } = (body ?? {}) as Record<string, unknown>;
    const isKind = (k: unknown): k is MineKind => (MINE_KINDS as readonly unknown[]).includes(k);
    if (!Array.isArray(kinds) || !kinds.every(isKind) || !REVIEW_DAYS.includes(reviewDays as number)) {
      return c.json({ error: 'Invalid notifications.', status: 400 }, 400);
    }
    const monitor = monitorOf();
    monitor.setMine({ kinds: [...new Set(kinds)], reviewDays: reviewDays as number });
    return c.json(monitor.view());
  });
  // A repository: starts monitoring it, or changes what for; with no kinds, stops. Its path has
  // three parts, so no login is ever taken for one.
  app.put('/api/monitor/repo/:owner/:name', async (c) => {
    const { owner, name } = c.req.param();
    const body: unknown = await c.req.json().catch(() => null);
    const { kinds, labels = [], avatarUrl } = (body ?? {}) as Record<string, unknown>;
    const isKind = (k: unknown): k is RepoMonitorKind =>
      (REPO_MONITOR_KINDS as readonly unknown[]).includes(k);
    // No quotes or backslashes: each label is searched for in quotes, which they would end.
    const isLabel = (l: unknown): l is string =>
      typeof l === 'string' &&
      l.trim().length > 0 &&
      l.length <= 50 &&
      !/["\\]/.test(l) &&
      [...l].every((ch) => ch.charCodeAt(0) >= 32);
    if (
      !ACCOUNT.test(owner) ||
      !NAME.test(name) ||
      !Array.isArray(kinds) ||
      !kinds.every(isKind) ||
      !Array.isArray(labels) ||
      labels.length > 10 ||
      !labels.every(isLabel) ||
      typeof avatarUrl !== 'string' ||
      !/^https:\/\//.test(avatarUrl)
    ) {
      return c.json({ error: 'Invalid monitoring.', status: 400 }, 400);
    }
    const monitor = monitorOf();
    monitor.watchRepo({
      repo: `${owner}/${name}`,
      avatarUrl,
      kinds: [...new Set(kinds)],
      labels: [...new Set(labels.map((l) => l.trim()))],
    });
    return c.json(monitor.view());
  });
  app.delete('/api/monitor/repo/:owner/:name', (c) => {
    const { owner, name } = c.req.param();
    const monitor = monitorOf();
    monitor.unwatchRepo(`${owner}/${name}`);
    return c.json(monitor.view());
  });
  app.delete('/api/monitor/:login', (c) => {
    const monitor = monitorOf();
    monitor.unwatch(c.req.param('login'));
    return c.json(monitor.view());
  });
  /**
   * The notifications the list showed, by id, as sent with read and clear; none sent, all of them.
   * Null when what was sent isn't a list of ids: nothing is changed then, rather than everything.
   */
  const shownIds = async (c: Context): Promise<string[] | undefined | null> => {
    const text = (await c.req.text()).trim();
    if (!text) return undefined;
    let body: unknown;
    try {
      body = JSON.parse(text);
    } catch {
      return null;
    }
    if (typeof body !== 'object' || body === null || Array.isArray(body)) return null;
    const ids = (body as { ids?: unknown }).ids;
    if (ids === undefined) return undefined;
    return Array.isArray(ids) && ids.every((id) => typeof id === 'string') ? (ids as string[]) : null;
  };
  const invalidIds = { error: 'Invalid notifications.', status: 400 };
  app.post('/api/monitor/read', async (c) => {
    const ids = await shownIds(c);
    if (ids === null) return c.json(invalidIds, 400);
    const monitor = monitorOf();
    monitor.markRead(ids);
    return c.json(monitor.view());
  });
  app.post('/api/monitor/clear', async (c) => {
    const ids = await shownIds(c);
    if (ids === null) return c.json(invalidIds, 400);
    const monitor = monitorOf();
    monitor.clear(ids);
    return c.json(monitor.view());
  });

  app.all('/api/*', (c) => c.json({ error: 'Not found.', status: 404 }, 404));

  // Static web app --------------------------------------------------------

  const webDir = options.webDir;
  if (webDir && existsSync(webDir)) {
    // Read on every request so a rebuild shows up on refresh, without restarting.
    const index = () => readFileSync(path.join(webDir, 'index.html'));
    const root = path.resolve(webDir);
    app.get('*', (c) => {
      const file = resolveInside(root, c.req.path);
      const body = file ? readRegularFile(file) : null;
      if (file && body) {
        const immutable = c.req.path.startsWith('/assets/');
        return c.body(body, 200, {
          'Content-Type': contentType(file),
          'Cache-Control': immutable ? 'public, max-age=31536000, immutable' : 'no-cache',
        });
      }
      return c.body(index(), 200, {
        'Content-Type': 'text/html; charset=utf-8',
        'Cache-Control': 'no-cache',
      });
    });
  }

  return app;
}

/**
 * Reads a regular file, or returns null for anything else. The file is opened once and checked
 * through that same descriptor, so it cannot be swapped between the check and the read.
 */
export function readRegularFile(file: string): Buffer<ArrayBuffer> | null {
  let fd: number;
  try {
    fd = openSync(file, 'r');
  } catch {
    return null;
  }
  try {
    return fstatSync(fd).isFile() ? readFileSync(fd) : null;
  } catch {
    return null;
  } finally {
    closeSync(fd);
  }
}

/**
 * Maps a URL path to a file inside root, or null when it would point anywhere else. Comparing
 * against root plus a separator keeps out sibling folders whose names start the same way.
 */
export function resolveInside(root: string, urlPath: string): string | null {
  let decoded: string;
  try {
    decoded = decodeURIComponent(urlPath);
  } catch {
    return null;
  }
  const file = path.resolve(root, `.${path.sep}${decoded}`);
  return file.startsWith(root + path.sep) ? file : null;
}

const TYPES: Record<string, string> = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.ico': 'image/x-icon',
  '.json': 'application/json',
  '.woff2': 'font/woff2',
  '.woff': 'font/woff',
  '.webmanifest': 'application/manifest+json',
};

const contentType = (file: string) => TYPES[path.extname(file)] ?? 'application/octet-stream';
