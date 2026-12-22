// Response shapes shared by the local server and the web app.

export type AuthSource = 'device' | 'token' | 'gh';

export interface Viewer {
  login: string;
  name: string | null;
  avatarUrl: string;
  htmlUrl: string;
  followers: number;
  following: number;
  publicRepos: number;
  createdAt: string;
}

export interface AuthStatus {
  authenticated: boolean;
  viewer?: Viewer;
  source?: AuthSource;
  scopes?: string[];
  methods: { device: boolean; gh: boolean };
  /**
   * Whose work the home page is about: your login, or one of your organizations'. Null until it's
   * chosen, after each sign-in: it lasts the session.
   */
  home?: string | null;
}

export interface DeviceStart {
  userCode: string;
  verificationUri: string;
  expiresIn: number;
  interval: number;
}

export interface DevicePoll {
  status: 'pending' | 'complete' | 'expired' | 'denied';
  interval?: number;
}

export interface RateLimitInfo {
  limit: number;
  remaining: number;
  resetAt: string;
  /** GraphQL's own hourly budget, in points, apart from the REST one above; null until known. */
  graphql?: { limit: number; remaining: number; resetAt: string } | null;
}

export interface RepoSummary {
  id: number;
  owner: string;
  name: string;
  fullName: string;
  description: string | null;
  private: boolean;
  /** Internal: visible to everyone in its enterprise, though private to the rest. */
  visibility: 'public' | 'private' | 'internal';
  fork: boolean;
  archived: boolean;
  stars: number;
  forks: number;
  watchers: number;
  openIssues: number;
  language: string | null;
  topics: string[];
  pushedAt: string | null;
  createdAt: string;
  htmlUrl: string;
  ownerAvatarUrl: string;
}

/** A user or an organization, and the repositories it owns. */
export interface AccountResponse {
  kind: 'user' | 'organization';
  login: string;
  name: string | null;
  avatarUrl: string;
  url: string;
  /** A user's bio or an organization's description. */
  bio: string | null;
  company: string | null;
  location: string | null;
  websiteUrl: string | null;
  twitter: string | null;
  createdAt: string;
  /** Organizations only: whether GitHub verified its domain. */
  verified: boolean;
  /** Users only. */
  followers: number | null;
  following: number | null;
  /** Organizations only: the members your account can see. */
  members: number | null;
  /** Organizations only: whether you're a member, and so see all its members and teams. */
  member: boolean | null;
  /** Organizations only: the teams you can see (members see them all). */
  teams: number | null;
  /** Accounts it sponsors, and accounts sponsoring it, as GitHub shows them publicly. */
  sponsoring: number;
  sponsors: number;
  /** Users only: the organizations they show publicly. */
  organizations: { login: string; avatarUrl: string }[];
  /** Repositories it owns, by kind; counted by GitHub, so always exact. */
  /**
   * Private counts those only people given access see; internal, those everyone in its enterprise
   * sees, which GitHub's own private count adds in.
   */
  repositories: {
    total: number;
    sources: number;
    forks: number;
    archived: number;
    private: number;
    internal: number;
  };
  /** Its repositories in GitHub's own order: pushed to most recently first, forks included. */
  repos: RepoSummary[];
  /** The most starred repositories that aren't forks, those with no star left out. */
  top: RepoSummary[];
  /**
   * An organization that lets only the OAuth apps it has approved read its repositories, this
   * sign-in's app not among them: they're counted by search, and its private and internal ones,
   * which it keeps from the app, aren't counted.
   */
  restricted?: true;
}

/**
 * Added up over every repository an account owns, as on the home page. Read apart from the account,
 * as it takes a request per hundred repositories; null when there are too many to read.
 */
export interface AccountTotals {
  stars: number;
  forks: number;
  /** By main language, over the repositories that aren't forks, most used first. */
  languages: { name: string; count: number }[];
}

/** The public repositories of an account outside your own list. */
export interface AccountReposResponse {
  repos: RepoSummary[];
  /** False when there were more than could be read. */
  complete: boolean;
}

/** A person or an organization, as listed on an account's pages. */
export interface AccountPerson {
  login: string;
  name: string | null;
  avatarUrl: string;
}

/** An organization's members. */
export interface PeopleResponse {
  /** Whether you're a member: then you see every member and their role, else only public ones. */
  member: boolean;
  /** Members, admins first, then by login; with their role when you're a member. */
  people: (AccountPerson & { role: 'admin' | 'member' | null })[];
  total: number;
  /** False when there were more than could be read. */
  complete: boolean;
  /**
   * The owners of the enterprise the organization belongs to; empty without one, null when GitHub
   * doesn't show them to you.
   */
  enterpriseOwners: AccountPerson[] | null;
}

/** An organization's teams you can see. */
export interface TeamsResponse {
  teams: {
    name: string;
    slug: string;
    description: string | null;
    secret: boolean;
    url: string;
    members: number;
    repositories: number;
    parent: string | null;
  }[];
  total: number;
  complete: boolean;
}

/** The people in one of an organization's teams, those of the teams inside it too, as GitHub counts them. */
export interface TeamMembersResponse {
  /** Its maintainers first, then by name. */
  members: (AccountPerson & { maintainer: boolean })[];
  total: number;
  /** Whether all of them were read: the first thousand are. */
  complete: boolean;
}

/** What a team may do on a repository, as GitHub names it, from the most to the least. */
export type TeamPermission = 'admin' | 'maintain' | 'write' | 'triage' | 'read';

/** The repositories one of an organization's teams can reach, with what it may do on each. */
export interface TeamRepositoriesResponse {
  /** Pushed to most recently first, as GitHub orders them. */
  repositories: {
    fullName: string;
    owner: string;
    name: string;
    description: string | null;
    private: boolean;
    archived: boolean;
    fork: boolean;
    stars: number;
    language: string | null;
    pushedAt: string | null;
    permission: TeamPermission;
  }[];
  total: number;
  /** Whether all of them were read: the first thousand are. */
  complete: boolean;
}

/** One measure of how well kept an account's repositories are. */
export interface QualityMeasure {
  key: 'license' | 'description' | 'topics' | 'issues';
  count: number;
}

/**
 * How well kept and how safe an account's repositories are, or null when it owns more than can be
 * read. Measured over its active repositories: its own (not forks), not archived.
 */
export interface QualityResponse {
  /** Its own repositories, not forks. */
  sources: number;
  archived: number;
  /** Its own repositories that aren't archived: what the measures are over. */
  active: number;
  quality: QualityMeasure[];
  /** Licenses of the active repositories, most used first; "None" for those without one. */
  licenses: { name: string; count: number }[];
  /** Active repositories by their last push. */
  activity: { month: number; quarter: number; year: number; older: number; never: number };
  /** Active repositories not pushed to in over a year, or never: the longest untouched first. */
  stale: { fullName: string; pushedAt: string | null; description: string | null; language: string | null }[];
}

/** Open Dependabot alerts over an organization's active repositories, where GitHub shows them. */
export interface SecurityResponse {
  /** Its own repositories that aren't archived. */
  active: number;
  /**
   * Open Dependabot alerts, counted only on the active repositories you can write to: GitHub shows
   * them to people with write access alone. Null when you can write to none of them.
   */
  alerts: {
    /** Active repositories you can see the alerts of. */
    readable: number;
    /**
     * Active repositories you can write to whose alerts the organization keeps from this sign-in's
     * app (it lets only the apps it has approved read them): unknown, not none.
     */
    kept: number;
    open: number;
    /** Those with open alerts, most first. */
    repositories: { fullName: string; open: number }[];
  } | null;
}

/** How severe GitHub rates a vulnerability, from most to least. */
export const SEVERITIES = ['critical', 'high', 'moderate', 'low'] as const;
export type Severity = (typeof SEVERITIES)[number];
export type SeverityCounts = Record<Severity, number>;

/** Where a vulnerable package comes from, as GitHub names it: NPM, PIP, MAVEN… */
export interface AlertPackage {
  name: string;
  ecosystem: string;
  /** Its open alerts, and the repositories they're in. */
  alerts: number;
  repositories: number;
}

/**
 * An organization's open Dependabot alerts in detail, read apart from the rest of its security and
 * quality as it takes longer: every alert of every repository that has some.
 */
export interface AlertDetailsResponse {
  /** By how severe GitHub rates the vulnerability; null unless every alert was read. */
  severity: SeverityCounts | null;
  repositories: { fullName: string; severity: SeverityCounts | null }[];
  /** Null unless every alert was read, so what's shown is exact. */
  details: {
    /** By how long ago each was opened. */
    age: { month: number; quarter: number; year: number; older: number };
    /** The critical alert open longest, if any. */
    oldestCritical: { fullName: string; createdAt: string; package: string } | null;
    /** Alerts by ecosystem, most first. */
    ecosystems: { name: string; alerts: number }[];
    /** The packages with the most alerts, up to thirty. */
    packages: AlertPackage[];
  } | null;
}

/**
 * One kind of alert on a repository's Security page: read, turned off there (or never set up), or
 * kept from you (GitHub shows it only to people with more access to the repository).
 */
export type AlertsRead<T> =
  { status: 'read'; alerts: T[]; complete: boolean } | { status: 'off' } | { status: 'hidden' };

/** An open Dependabot alert: a vulnerable package the repository depends on. */
export interface DependabotAlert {
  number: number;
  url: string;
  severity: Severity;
  package: string;
  /** As GitHub's GraphQL names it, in capitals: NPM, PIP… */
  ecosystem: string;
  manifest: string | null;
  summary: string;
  advisory: string | null;
  /** The first version without it, when there's one. */
  fixedIn: string | null;
  createdAt: string;
}

/** An open code scanning alert: a problem a tool such as CodeQL found in the code. */
export interface CodeScanningAlert {
  number: number;
  url: string;
  /** How severe, for a security problem; else the rule's own level (error, warning, note). */
  severity: 'critical' | 'high' | 'medium' | 'low' | 'error' | 'warning' | 'note';
  rule: string;
  tool: string;
  path: string | null;
  createdAt: string;
}

/** An open secret scanning alert: a credential found in the code. Never the secret itself. */
export interface SecretAlert {
  number: number;
  url: string;
  type: string;
  /** Whether the secret still works, where GitHub checked. */
  validity: 'active' | 'inactive' | 'unknown';
  /** Found outside the repository too, in public. */
  leaked: boolean;
  createdAt: string;
}

/** What GitHub knows about a repository's security, as far as you can see it. */
export interface RepoSecurityResponse {
  /** Its security policy: its page, or null when it has none; null itself when it couldn't be read. */
  policy: { url: string | null } | null;
  dependabot: AlertsRead<DependabotAlert>;
  /** How old the Dependabot alerts are, and in which ecosystems and packages; when all were read. */
  dependabotDetails: AlertDetailsResponse['details'];
  codeScanning: AlertsRead<CodeScanningAlert>;
  secretScanning: AlertsRead<SecretAlert>;
}

/** Who an account sponsors, and who sponsors it, as GitHub shows them publicly. */
export interface SponsorsResponse {
  sponsoring: AccountPerson[];
  sponsors: AccountPerson[];
  totals: { sponsoring: number; sponsors: number };
  complete: boolean;
}

/** Someone in the organizations you belong to, with which of them, by login. */
export interface KnownPerson extends AccountPerson {
  organizations: string[];
}

/** An account found by the quick search. */
export interface AccountHit {
  login: string;
  avatarUrl: string;
  kind: 'user' | 'organization';
}

export interface ReposResponse {
  repos: RepoSummary[];
  favorites: string[];
}

/** Whether a newer GitMetrics is published, and how to get it. */
export interface UpdateInfo {
  current: string;
  /** The newest version on npm, or null when it couldn't be checked. */
  latest: string | null;
  available: boolean;
  /** The command that brings the update in, or null when running from a checkout. */
  command: string | null;
  /** Whether this GitMetrics can restart into the newer version itself, with a click: started through npx. */
  restart?: boolean;
}

/** Repositories anywhere on GitHub that match a quick search. */
export interface SearchResponse {
  repos: RepoSummary[];
}

/** One person who reviews a repository's pull requests, from the pull requests read. */
export interface ReviewerStats {
  login: string;
  avatarUrl: string;
  /** Pull requests they reviewed. */
  reviewed: number;
  /** Their share of each month's reviewed pull requests, averaged: each month weighs the same. */
  share: number;
  /** Months, of those with any review, in which they reviewed. */
  activeMonths: number;
  /** Median hours from being asked (or from the opening) to their first review. */
  medianHours: number | null;
  /** Pull requests they approved. */
  approved: number;
  /** Review comments they left in the code, on all the pull requests they reviewed. */
  comments: number;
  /** Pull requests they approved with no comment and no change asked. */
  approvedPlain: number;
  lastReviewAt: string;
}

export interface ReviewersResponse {
  /** Pull requests read. */
  pulls: number;
  /** Closed in the period on GitHub; null when the most recent were read instead. */
  closed: number | null;
  /** False when the period held too few, and the most recent closed pull requests were read. */
  recent: boolean;
  /** The first and last day the pull requests read were closed. */
  from: string | null;
  to: string | null;
  /** Months with any review in what was read. */
  months: number;
  /** Stretches of the period GitHub couldn't answer for in time, left out. */
  missed: number;
  lastReviewAt: string | null;
  reviewers: ReviewerStats[];
}

/** Someone to ask for a review of a pull request, and why. */
export interface ReviewerSuggestion {
  /** A login, or org/team for a team whose members GitHub doesn't show you. */
  login: string;
  kind: 'user' | 'team';
  avatarUrl: string | null;
  /** Files of the pull request they own in CODEOWNERS. */
  ownsFiles: number;
  /** The CODEOWNERS patterns that make them an owner here, the first three. */
  owns: string[];
  /** The team they own the files through, when it's a team's. */
  via: string | null;
  /** Their commits, lately, in the folders the pull request changes the most. */
  changed: number;
  /** Already asked to review it, or already reviewed it. */
  requested: boolean;
  alreadyReviewed: boolean;
}

export interface SuggestionsResponse {
  /** Whether the repository has a CODEOWNERS file. */
  codeowners: boolean;
  /** Files the pull request changes, and how many of them have owners. */
  files: number;
  ownedFiles: number;
  /** The repository's owner, to name its teams. */
  owner: string;
  suggestions: ReviewerSuggestion[];
}

/** A pull request or an issue found in one repository, for the search scoped to it. */
export interface IssueHit {
  number: number;
  title: string;
  kind: 'pull' | 'issue';
  state: 'open' | 'closed' | 'merged';
  url: string;
  author: string | null;
}

export interface IssueSearchResponse {
  items: IssueHit[];
}

export interface RepoDetails extends RepoSummary {
  defaultBranch: string;
  /** Whether you can push to it: GitHub shows its traffic only then. */
  canPush: boolean;
  license: string | null;
  homepage: string | null;
  sizeKb: number;
  subscribers: number;
  /** Whether it has Discussions turned on: its page is offered only then. */
  hasDiscussions: boolean;
}

export interface OverviewResponse {
  repo: RepoDetails;
  totals: {
    commits: number | null;
    contributors: number | null;
    openPullRequests: number | null;
    openIssues: number | null;
    releases: number | null;
  };
  languages: { name: string; bytes: number; share: number }[];
  health: { percentage: number; files: { name: string; present: boolean }[] } | null;
  latestRelease: { tag: string; name: string; publishedAt: string; url: string } | null;
}

export interface StarPoint {
  date: string;
  stars: number;
}

export interface Stargazer {
  login: string;
  name: string | null;
  avatarUrl: string;
  url: string;
  starredAt: string;
}

export interface StarsResponse {
  total: number;
  sampled: boolean;
  firstStarAt: string | null;
  points: StarPoint[];
  monthly: { month: string; stars: number }[];
  stats: {
    last7Days: number;
    last30Days: number;
    avgPerMonth: number;
    bestMonth: { month: string; stars: number } | null;
  };
  /** The latest people to star the repository, newest first. */
  recent: Stargazer[];
  /**
   * GitHub lists who starred a repository only to people with write access to it, so for
   * anyone else there is no history to draw: only the total is known.
   */
  historyHidden: boolean;
}

export interface TrafficDay {
  date: string;
  count: number;
  uniques: number;
}

export interface TrafficSeries {
  count: number;
  uniques: number;
  daily: TrafficDay[];
}

export interface TrafficResponse {
  available: boolean;
  reason?: string;
  views: TrafficSeries;
  clones: TrafficSeries;
  referrers: { referrer: string; count: number; uniques: number }[];
  paths: { path: string; title: string; count: number; uniques: number }[];
  trackedSince: string | null;
}

export interface CommitItem {
  sha: string;
  message: string;
  author: string;
  avatarUrl: string | null;
  date: string;
  url: string;
}

export interface CommitsResponse {
  pending: boolean;
  /** Code frequency or the punch card still being computed by GitHub: asked again shortly. */
  historyPending?: boolean;
  /** Code frequency still being computed, rather than refused (past 10,000 commits). */
  codeFrequencyPending?: boolean;
  /** The punch card still being computed. */
  punchCardPending?: boolean;
  weekly: { week: string; commits: number }[];
  daily: Record<string, number>;
  codeFrequency: { week: string; additions: number; deletions: number }[] | null;
  punchCard: { day: number; hour: number; commits: number }[];
  totals: {
    lastYear: number;
    avgPerWeek: number;
    activeWeeks: number;
    busiestDay: string | null;
    busiestHour: number | null;
  };
  recent: CommitItem[];
}

export interface PersonCount {
  login: string;
  avatarUrl: string;
  count: number;
  /** An app, as dependabot: its login has no page in GitMetrics. */
  bot?: boolean;
}

export interface PullItem {
  number: number;
  title: string;
  url: string;
  author: string;
  avatarUrl: string | null;
  createdAt: string;
  mergedAt: string | null;
  additions: number;
  deletions: number;
  draft: boolean;
}

export interface PullsResponse {
  counts: { open: number; merged: number; closed: number };
  sampleSize: number;
  monthly: { month: string; opened: number; merged: number; closed: number }[];
  medianTimeToMergeHours: number | null;
  mergeRate: number | null;
  sizes: { size: string; count: number }[];
  topAuthors: PersonCount[];
  openOldest: PullItem[];
  /** The open pull requests opened most recently. */
  openNewest: PullItem[];
  recentMerged: PullItem[];
}

export interface IssueItem {
  number: number;
  title: string;
  url: string;
  author: string;
  avatarUrl: string | null;
  createdAt: string;
  comments: number;
  labels: { name: string; color: string }[];
}

export interface IssuesResponse {
  counts: { open: number; closed: number };
  sampleSize: number;
  monthly: { month: string; opened: number; closed: number }[];
  medianTimeToCloseHours: number | null;
  labels: { name: string; color: string; count: number }[];
  topAuthors: PersonCount[];
  openOldest: IssueItem[];
  /** Open issues with the most comments. */
  mostDiscussed: IssueItem[];
}

/** A discussion as the lists show it. */
export interface DiscussionItem {
  number: number;
  title: string;
  url: string;
  author: string | null;
  avatarUrl: string | null;
  category: string;
  createdAt: string;
  comments: number;
  upvotes: number;
  answered: boolean;
}

/** A repository's discussions: how many, how many questions get an answer, and how fast. */
export interface DiscussionsResponse {
  /** Whether it has Discussions turned on: off, the rest is empty. */
  enabled: boolean;
  /** Every discussion, counted by GitHub. */
  total: number;
  /**
   * Questions (in categories that take an answer) answered and not, closed ones too, counted by
   * GitHub: what the share answered is of.
   */
  answered: number;
  unanswered: number;
  /** Open questions with no answer, waiting still; null when search failed. */
  waiting: number | null;
  /** Opened each of the last 12 months, and how many of those were answered; null when search failed. */
  monthly: { month: string; opened: number; answered: number }[] | null;
  /** The latest discussions read in full, which what follows is measured over. */
  sampleSize: number;
  categories: { name: string; answerable: boolean; count: number }[];
  /** Median hours until someone other than its author first replies, over the `replied` that got one. */
  medianFirstReplyHours: number | null;
  replied: number;
  /** Median hours until an answer was chosen, over the `answeredInSample` that have one. */
  medianAnswerHours: number | null;
  answeredInSample: number;
  /** Whose replies were chosen as answers the most: accounts with a page (people, apps). */
  topAnswerers: PersonCount[];
  /** Across all of them: the open questions waiting the longest; null when search failed. */
  unansweredOldest: DiscussionItem[] | null;
  /** Across all of them: the open ones upvoted most; null when search failed. */
  mostUpvoted: DiscussionItem[] | null;
}

export interface Contributor {
  login: string;
  avatarUrl: string;
  url: string;
  commits: number;
  additions: number;
  deletions: number;
  firstWeek: string | null;
  lastWeek: string | null;
  /** Commits in the last 90 days. */
  recentCommits: number;
}

export interface ContributorsResponse {
  pending: boolean;
  /** GitHub is still computing the weekly history; the plain list is shown meanwhile. */
  historyPending: boolean;
  total: number | null;
  contributors: Contributor[];
  activeLast90Days: number;
  newPerMonth: { month: string; count: number }[];
  /** Every month since the first commit: people who committed that month, and first-timers. */
  history: { month: string; active: number; new: number }[];
}

export interface FileStat {
  path: string;
  changes: number;
  additions: number;
  deletions: number;
}

/** A folder or file in the hotspot map; a folder's value is the sum of its files' changes. */
export interface TreeNode {
  name: string;
  /** Full path from the repository root ("" for the root itself). */
  path: string;
  value: number;
  /** Present on folders only, largest first. */
  children?: TreeNode[];
}

export interface FilesResponse {
  commitsAnalyzed: number;
  filesTouched: number;
  /** Lines added and removed across every analyzed commit. */
  lines: { additions: number; deletions: number };
  files: FileStat[];
  folders: FileStat[];
  /** Every changed file nested under its folders, for the drill-down map. */
  tree: TreeNode;
  extensions: { name: string; count: number }[];
}

export interface WorkflowStat {
  id: number;
  name: string;
  path: string;
  state: string;
  runs: number;
  successRate: number | null;
  avgDurationMs: number | null;
  medianDurationMs: number | null;
  lastRun: { status: string; conclusion: string | null; createdAt: string; url: string } | null;
  /** Results of the latest finished runs, newest first (up to 10). */
  recent: { conclusion: string | null; url: string; createdAt: string }[];
}

export interface ActionsResponse {
  available: boolean;
  windowDays: number;
  /** Every run in the window, as GitHub counts them. */
  totalRuns: number;
  /** Runs fetched in full; lower than totalRuns on busy repositories. */
  sampleSize: number;
  /** True when the daily chart and totals come from exact per-day counts instead of the sample. */
  exactDaily: boolean;
  success: number;
  failure: number;
  cancelled: number;
  successRate: number | null;
  avgDurationMs: number | null;
  medianDurationMs: number | null;
  totalDurationMs: number;
  daily: { date: string; success: number; failure: number; other: number }[];
  workflows: WorkflowStat[];
  events: { name: string; count: number }[];
  recentFailures: {
    id: number;
    name: string;
    branch: string | null;
    event: string;
    createdAt: string;
    url: string;
    actor: string | null;
  }[];
}

export interface ReleaseItem {
  id: number;
  tag: string;
  name: string;
  publishedAt: string | null;
  prerelease: boolean;
  url: string;
  downloads: number;
  assets: number;
  author: string | null;
  avatarUrl: string | null;
}

export interface ReleasesResponse {
  /** Every published release, as GitHub counts them. */
  total: number;
  /** Releases fetched in full (the latest 300 at most). */
  sampleSize: number;
  totalDownloads: number;
  medianDaysBetween: number | null;
  releases: ReleaseItem[];
  /** Every month from the first release (or the last 12 months, if longer), stable and pre-releases apart. */
  monthly: { month: string; releases: number; prereleases: number }[];
}

export interface DeploymentItem {
  id: number;
  environment: string;
  ref: string;
  sha: string;
  createdAt: string;
  /** Latest status; only the most recent deployments have one. */
  state: string | null;
  creator: string | null;
  avatarUrl: string | null;
  /** The deployment's log or details page, when its status links one. */
  logUrl: string | null;
}

export interface DeploymentsResponse {
  /** Every deployment, as GitHub counts them. */
  total: number;
  /** Deployments fetched in full (the latest 300 at most). */
  sampleSize: number;
  environments: {
    name: string;
    deployments: number;
    lastDeployedAt: string | null;
    lastState: string | null;
    /** Where the environment is live, from its latest status. */
    url: string | null;
    /** Every deployment to this environment, as GitHub counts them; null if unknown. */
    total: number | null;
  }[];
  /** Every month the sample covers (at least the last 12), per environment. */
  monthly: { month: string; deployments: number; byEnvironment: Record<string, number> }[];
  /**
   * When the sample covers only a short stretch (busy repositories), deployments per hour (up to
   * 3 days) or per day (up to about 2 months) over the time it fully covers, so the chart shows the
   * recent rhythm instead of one lonely month. Hours are "YYYY-MM-DDTHH" in UTC.
   */
  timeline: {
    unit: 'hour' | 'day';
    points: { date: string; deployments: number; byEnvironment: Record<string, number> }[];
  } | null;
  stateCounts: { state: string; count: number }[];
  recent: DeploymentItem[];
}

export interface ApiError {
  error: string;
  status: number;
}

export type RankingMode = 'activity' | 'traffic';

export interface RankingEntry {
  fullName: string;
  name: string;
  value: number;
  secondary: number | null;
}

export interface RankingResponse {
  mode: RankingMode;
  windowDays: number;
  entries: RankingEntry[];
}

// Your pull requests ------------------------------------------------------

/** How you are related to a pull request. "involved" covers all of them. */
/** How you are related to a pull request; "owned" is one someone else opened in your repositories. */
export type PullFilter = 'all' | 'authored' | 'assigned' | 'involved' | 'review' | 'owned';

/** What a repository's merged pull requests usually look like, to put one in context. */
export interface RepoBaseline {
  /** Median hours from opening to the first review by someone other than the author. */
  firstReviewHours: number | null;
  /** Median hours from opening to merge. */
  mergeHours: number | null;
  /** Median lines changed (additions + deletions). */
  size: number | null;
  /** How many merged pull requests the medians come from. */
  sample: number;
}

export type ChecksState = 'success' | 'failure' | 'pending';

export interface MyPull {
  repo: string;
  owner: string;
  name: string;
  ownerAvatarUrl: string;
  number: number;
  title: string;
  url: string;
  author: string | null;
  authorAvatarUrl: string | null;
  state: 'OPEN' | 'MERGED' | 'CLOSED';
  isDraft: boolean;
  createdAt: string;
  updatedAt: string;
  mergedAt: string | null;
  closedAt: string | null;
  additions: number;
  deletions: number;
  reviewDecision: 'APPROVED' | 'CHANGES_REQUESTED' | 'REVIEW_REQUIRED' | null;
  /** Open and in conflict with its base branch, so it can't be merged as it is. */
  conflicts: boolean;
  /** Comments in the conversation and on the code, plus reviews with a written summary. */
  comments: number;
  checks: ChecksState | null;
  /** When your review was requested, while it is still pending. */
  reviewRequestedAt: string | null;
  /** When someone other than the author first reviewed it. */
  firstReviewAt: string | null;
  /** Which of GitHub's searches found it; "all" holds every one. */
  roles: ('authored' | 'assigned' | 'involved' | 'review' | 'owned')[];
}

export interface MyPullsResponse {
  state: 'open' | 'closed';
  pulls: MyPull[];
  counts: Record<PullFilter, number>;
}

// A single pull request ---------------------------------------------------

export interface PullStage {
  kind: 'opened' | 'ready' | 'first-review' | 'changes' | 'approved' | 'merged' | 'closed';
  at: string;
  /** For a request for changes or an approval: who gave it. */
  login?: string;
  /** Hours since the previous stage. */
  hours: number | null;
}

export interface PullReviewer {
  login: string;
  avatarUrl: string | null;
  /** The latest state of this person's review, or PENDING if requested and not reviewed yet. */
  state: 'APPROVED' | 'CHANGES_REQUESTED' | 'COMMENTED' | 'DISMISSED' | 'PENDING';
  reviews: number;
  requestedAt: string | null;
  firstReviewAt: string | null;
  /** Hours from the request (or opening) to this person's first review. */
  responseHours: number | null;
}

export interface PullCheck {
  name: string;
  conclusion: 'success' | 'failure' | 'pending' | 'skipped' | 'cancelled' | 'neutral';
  minutes: number | null;
  /** The run (or the status) on GitHub or the service that set it, when there is one. */
  url: string | null;
}

/** One stretch of a pull request's life, for "where the time went". */
export interface PullPhase {
  kind: 'draft' | 'waiting' | 'review' | 'approved';
  hours: number;
  /** Still going on: the pull request is open and in this stretch now. */
  ongoing: boolean;
}

/** One review by a person, placed on the pull request's life. */
export interface PullReviewMark {
  /** Hours after the pull request was opened. */
  hours: number;
  state: 'APPROVED' | 'CHANGES_REQUESTED' | 'COMMENTED' | 'DISMISSED';
  login: string;
  at: string;
}

/** Lines changed under one folder. */
export interface PullFolder {
  path: string;
  additions: number;
  deletions: number;
  files: number;
}

/** A file or folder, and how many of a pull request's commits touched it. */
export interface ChurnEntry {
  path: string;
  /** For a file: where it is in the pull request's "Files changed" tab. */
  url?: string;
  commits: number;
  additions: number;
  deletions: number;
}

/** The files and folders a pull request's commits keep coming back to. */
export interface PullChurn {
  /** Commits looked at: every commit of the pull request but merge commits. */
  commits: number;
  merges: number;
  files: ChurnEntry[];
  folders: ChurnEntry[];
}

/** What happened on one day (or week) of the pull request's life. */
export interface PullActivityPoint {
  day: string;
  commits: number;
  reviews: number;
  comments: number;
}

export interface PullDetail {
  repo: string;
  number: number;
  title: string;
  url: string;
  author: string | null;
  authorAvatarUrl: string | null;
  /** The author is an app, as dependabot: its login has no page in GitMetrics. */
  authorBot?: boolean;
  state: 'OPEN' | 'MERGED' | 'CLOSED';
  isDraft: boolean;
  createdAt: string;
  mergedAt: string | null;
  closedAt: string | null;
  baseRef: string;
  headRef: string;
  additions: number;
  deletions: number;
  changedFiles: number;
  commits: number;
  /** Comments in the conversation and on the code, plus reviews with a written summary. */
  comments: number;
  reviewThreads: number;
  participants: number;
  /**
   * The most involved people, those who approved first, then most active first, or null when not
   * everything could be counted.
   */
  involved: { login: string; avatarUrl: string; actions: number; approved: boolean }[] | null;
  stages: PullStage[];
  /** Hours from ready for review to the first review by a person, if any. */
  firstReviewHours: number | null;
  /** Open: hours so far. Merged: hours to merge. Closed: null. */
  ageHours: number | null;
  /** The whole life of the pull request, in order, split into stretches (a kind can come back). */
  phases: PullPhase[];
  reviewMarks: PullReviewMark[];
  /** Every time a person (not a team) was asked for a review, in order. */
  requestMarks: { hours: number; login: string; at: string }[];
  /** Every commit by the date written in it, or null when GitHub can't list them all. */
  commitMarks: { hours: number; login: string; at: string }[] | null;
  /**
   * Every comment in the conversation and on the code, in order, or null when some couldn't be
   * read; `bot` marks the ones written by apps.
   */
  commentMarks: { hours: number; login: string; at: string; bot?: true }[] | null;
  rounds: {
    changesRequested: number;
    forcePushes: number;
  };
  reviewers: PullReviewer[];
  checks: {
    state: ChecksState | null;
    list: PullCheck[];
    /** Longest check run on the latest commit, in minutes. */
    minutes: number | null;
    /** All check runs on the latest commit added up, in minutes. */
    totalMinutes: number | null;
  };
  /** Lines changed per folder, or null when GitHub can't list every file. */
  folders: PullFolder[] | null;
  /** Commits, reviews and comments over time, or null when any of them can't be listed in full. */
  activity: { unit: 'day' | 'week'; points: PullActivityPoint[] } | null;
  /** Open and in conflict with its base branch, so it can't be merged as it is. */
  conflicts: boolean;
  /** Who or what the pull request is waiting on, while it is open. */
  waitingOn: {
    kind: 'review' | 'author' | 'checks' | 'merge' | 'draft';
    who: string[];
    since: string | null;
  } | null;
}

// Activity ------------------------------------------------------------------------------------------

/** Where someone's activity is looked at: all of GitHub, one account's repositories, or one repository. */
export type ActivityScope =
  { kind: 'all' } | { kind: 'account'; name: string } | { kind: 'repo'; name: string };

/** A pull request in someone's activity, with the date that put it there. */
export interface ActivityPull {
  /** GitHub's id for it: how its description is asked for, for a report. */
  id: string;
  repo: string;
  number: number;
  title: string;
  url: string;
  state: 'open' | 'merged' | 'closed';
  draft: boolean;
  author: { login: string; avatarUrl: string } | null;
  createdAt: string;
  mergedAt: string | null;
  additions: number;
  deletions: number;
  /** When it counts here: opened, their latest review in the period, or its last update. */
  at: string;
  /** Their latest review in the period, for one they reviewed. */
  review?: 'approved' | 'changes' | 'commented' | 'dismissed';
  /** Every kind of review they gave it in the period, once each, for one they reviewed. */
  reviews?: ('approved' | 'changes' | 'commented' | 'dismissed')[];
}

export interface ActivityPerson {
  login: string;
  avatarUrl: string;
  count: number;
}

/**
 * What someone did with pull requests over a period, as far as you can see: the ones they opened,
 * and every review they submitted, each by its own date.
 */
export interface ActivityResponse {
  user: { login: string; name: string | null; avatarUrl: string };
  scope: ActivityScope;
  /** The period, as days: from its first to its last, both included. */
  from: string;
  to: string;
  days: number;
  opened: {
    total: number;
    merged: number;
    open: number;
    /** Closed without being merged. */
    closed: number;
    medianMergeHours: number | null;
    /** Of those merged, the ones they merged themselves: in their own repositories, often at once. */
    selfMerged: number;
    /** By lines changed, as on a repository's pull requests: XS, S, M, L and XL. */
    sizes: { size: string; count: number }[];
    /** False when there were more than could be read: the counts above are then the ones read. */
    complete: boolean;
  };
  reviews: {
    /** Reviews submitted in the period. */
    total: number;
    /** The pull requests those were on. */
    pulls: number;
    approved: number;
    changes: number;
    commented: number;
    dismissed: number;
    /**
     * How soon they review: from a pull request's opening to their first review of it, the median,
     * over those opened in the period. Null below three of them, too few to say.
     */
    medianFirstReviewHours: number | null;
    /** When each review was submitted, for when in the week they review. */
    times: string[];
    complete: boolean;
  };
  /** By day for a month, by week otherwise: pull requests opened, reviews submitted. */
  timeline: { start: string; opened: number; reviews: number }[];
  /** Where they work: the repositories with the most, opened and reviewed. */
  repos: { name: string; opened: number; reviews: number }[];
  /** Whose pull requests they review the most. */
  reviewsGiven: ActivityPerson[];
  /** Who reviews the pull requests they opened the most. */
  reviewsReceived: ActivityPerson[];
  pulls: { opened: ActivityPull[]; reviewed: ActivityPull[] };
}

/** Pull requests someone commented on, by others, active in the period: read only when asked. */
export interface ActivityCommentedResponse {
  total: number;
  pulls: ActivityPull[];
  complete: boolean;
}

/** Opening GitMetrics without a terminal: what this computer has set up. */
export interface LaunchStatus {
  /** Whether this system can have them (macOS, Linux and Windows can). */
  supported: boolean;
  platform: 'darwin' | 'linux' | 'win32' | null;
  /** A shortcut among the computer's apps. */
  shortcut: boolean;
  /** Starting with the computer, quietly. */
  autostart: boolean;
  /** Whether they were offered already, on this computer, and aren't to be offered now. */
  offered: boolean;
}

// Monitoring ---------------------------------------------------------------------------------------

/** What someone does that you can be told about: on pull requests, issues and code. */
export const MONITOR_KINDS = [
  'pr-opened',
  'pr-pushed',
  'pr-merged',
  'pr-closed',
  'pr-reviewed',
  'pr-commented',
  'issue-opened',
  'issue-closed',
  'issue-commented',
  'created-ref',
  'released',
] as const;
export type MonitorKind = (typeof MONITOR_KINDS)[number];

/** Someone you monitor: where, for what, and from when. */
export interface Watched {
  login: string;
  avatarUrl: string;
  scope: ActivityScope;
  kinds: MonitorKind[];
  /** When you started: nothing they did before counts. */
  since: string;
  /** When each kind was turned on, for those turned on later: nothing of it before counts. */
  kindsSince?: Partial<Record<MonitorKind, string>>;
}

/**
 * What can happen to a repository that you can be told about: its stars and traffic, which GitHub
 * tells no one about, and what comes into it.
 */
export const REPO_MONITOR_KINDS = [
  'new-star',
  'stars-burst',
  'views-burst',
  'new-referrer',
  'first-contribution',
  'repo-issue',
  'repo-release',
  'actions-failed',
] as const;
export type RepoMonitorKind = (typeof REPO_MONITOR_KINDS)[number];

/**
 * What can happen to your own pull requests, or to one waiting on you, that you can be told about:
 * what changes what they wait on.
 */
export const MINE_KINDS = [
  'mine-approved',
  'mine-changes',
  'mine-conflicts',
  'mine-checks',
  'review-waiting',
] as const;
export type MineKind = (typeof MINE_KINDS)[number];

/** What you're told about your pull requests, and after how long a review asked of you is waiting. */
export interface MineSettings {
  kinds: MineKind[];
  /** Days a review asked of you waits before you're told. */
  reviewDays: number;
}

/** What a notification can be about: someone you monitor, a repository, or your pull requests. */
export type NotificationKind = MonitorKind | RepoMonitorKind | MineKind;

/** A repository you monitor: for what, and from when. */
export interface WatchedRepo {
  /** Its owner and name, as owner/name. */
  repo: string;
  /** Its owner's picture. */
  avatarUrl: string;
  kinds: RepoMonitorKind[];
  /** New issues only with one of these labels; none, every new issue. */
  labels: string[];
  /** When you started: nothing that came in before counts. */
  since: string;
  /** When each kind was turned on, for those turned on later: nothing of it before counts. */
  kindsSince?: Partial<Record<RepoMonitorKind, string>>;
}

/**
 * Something someone you monitor did, or something that happened to a repository you monitor. For a
 * repository's, the login is who did it, when someone did (an issue's author, say), else empty, and
 * the picture its owner's.
 */
export interface MonitorNotification {
  id: string;
  login: string;
  avatarUrl: string;
  kind: NotificationKind;
  /**
   * The pull request's or issue's title; the branch, tag or release name; the commit's message; the
   * milestone or burst, as said ("500 stars"); the site sending visitors; or the workflow that failed.
   */
  title: string;
  repo: string;
  /** The pull request's or issue's number, when it's one. */
  number: number | null;
  url: string;
  /**
   * For pushes, how many commits; for reviews, how it went; for a burst, what's usual; for a site,
   * how many it sent; for an issue, its labels; for a failed run, its branch and commit.
   */
  detail: string | null;
  at: string;
  read: boolean;
}

export interface MonitorResponse {
  watched: Watched[];
  repos: WatchedRepo[];
  mine: MineSettings;
  notifications: MonitorNotification[];
  unread: number;
}

/** Whether the computer's own notifications can be shown here, and whether the system lets GitMetrics. */
export interface DesktopAvailability {
  /** False where this system or build has no way to show them. */
  available: boolean;
  /** granted: shown; denied: turned off in the system's settings; default: not asked yet. */
  permission: 'granted' | 'denied' | 'default';
  /** What to do about it, when there's something to do. */
  note: string | null;
}

/** Settings' Desktop notifications: the above, and whether they're turned on (your choice, kept). */
export interface DesktopStatus extends DesktopAvailability {
  enabled: boolean;
}

/** A repository as its monitor's choice needs it: Settings opens it without the repository's page. */
export interface RepoMonitorTarget {
  fullName: string;
  ownerAvatarUrl: string;
  defaultBranch: string;
  canPush: boolean;
}
