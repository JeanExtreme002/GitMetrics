import type { RateLimitInfo } from '../shared/types.js';
import { sleep } from './util.js';

export const GITHUB_API = 'https://api.github.com';
export const USER_AGENT = 'GitMetrics';

/** Something GitHub said it couldn't give, in a GraphQL answer. */
export interface GraphQLIssue {
  type?: string;
  message: string;
  /** Where in the answer: its top-level field first. */
  path?: (string | number)[];
}

/**
 * GitHub refused because the organization lets only the OAuth apps it has approved read its
 * repositories through GraphQL, and this sign-in's app isn't one: they're still there, and its
 * REST lists and search still show them.
 */
export const appRestricted = (errors: GraphQLIssue[]) =>
  errors.some((e) => e.type === 'FORBIDDEN' && /OAuth App access restrictions/i.test(e.message));

export class GitHubError extends Error {
  /** The client whose request GitHub refused, when one made it: which sign-in it was. */
  from?: GitHubClient;

  constructor(
    public readonly status: number,
    message: string,
  ) {
    super(message);
    this.name = 'GitHubError';
  }
}

type Query = Record<string, string | number | boolean | undefined>;

interface RequestOptions {
  query?: Query;
  accept?: string;
  method?: string;
  body?: unknown;
  /** The ETag of what was read before: unchanged, GitHub answers 304, and doesn't count it. */
  etag?: string;
}

export interface Page<T> {
  data: T;
  lastPage: number;
  status: number;
  etag?: string | null;
  /** The next page's address, where the list has one: some lists go by a cursor, not a number. */
  next?: string | null;
}

export function parseLastPage(link: string | null): number {
  if (!link) return 1;
  const match = /[?&]page=(\d+)[^>]*>;\s*rel="last"/.exec(link);
  return match ? Number(match[1]) : 1;
}

export function parseNext(link: string | null): string | null {
  return (link && /<([^>]+)>;\s*rel="next"/.exec(link)?.[1]) || null;
}

export class GitHubClient {
  rateLimit: RateLimitInfo | null = null;
  /** GraphQL's budget, counted apart from REST's. */
  graphqlRateLimit: RateLimitInfo['graphql'] = null;

  constructor(
    private readonly token: string,
    private readonly fetchImpl: typeof fetch = fetch,
    private readonly baseUrl: string = GITHUB_API,
    private readonly statsRetryDelayMs = 1500,
  ) {}

  private buildUrl(path: string, query?: Query): string {
    const url = new URL(path.startsWith('http') ? path : `${this.baseUrl}${path}`);
    for (const [key, value] of Object.entries(query ?? {})) {
      if (value !== undefined) url.searchParams.set(key, String(value));
    }
    return url.toString();
  }

  async request<T>(path: string, options: RequestOptions = {}): Promise<Page<T>> {
    const response = await this.fetchImpl(this.buildUrl(path, options.query), {
      method: options.method ?? 'GET',
      headers: {
        Accept: options.accept ?? 'application/vnd.github+json',
        Authorization: `Bearer ${this.token}`,
        'User-Agent': USER_AGENT,
        'X-GitHub-Api-Version': '2022-11-28',
        ...(options.body ? { 'Content-Type': 'application/json' } : {}),
        ...(options.etag ? { 'If-None-Match': options.etag } : {}),
      },
      body: options.body ? JSON.stringify(options.body) : undefined,
    });

    this.trackRateLimit(response.headers);

    // Unchanged since the ETag it was asked with: nothing new to read.
    if (response.status === 304) {
      return { data: null as T, lastPage: 1, status: 304, etag: options.etag ?? null };
    }

    if (!response.ok) {
      let message = response.statusText;
      try {
        const body = (await response.json()) as { message?: string };
        if (body.message) message = body.message;
      } catch {
        // Body was not JSON; keep the status text.
      }
      const error = new GitHubError(response.status, message);
      error.from = this;
      throw error;
    }

    const text = response.status === 204 ? '' : await response.text();
    return {
      data: (text ? JSON.parse(text) : null) as T,
      lastPage: parseLastPage(response.headers.get('link')),
      status: response.status,
      etag: response.headers.get('etag'),
      next: parseNext(response.headers.get('link')),
    };
  }

  /**
   * A list read a page after another, as each one's next link goes: for those paged by a cursor
   * (Dependabot's alerts), which can't be asked for by page number. Up to `maxPages`, saying whether
   * that was all of it. Only links back to GitHub's API are followed, so the token goes nowhere else.
   */
  async follow<T>(
    path: string,
    query: Query = {},
    maxPages = 10,
  ): Promise<{ items: T[]; complete: boolean }> {
    const items: T[] = [];
    let page = await this.request<T[]>(path, { query: { per_page: 100, ...query } });
    for (let read = 1; ; read++) {
      items.push(...(page.data ?? []));
      const next = page.next;
      if (!next) return { items, complete: true };
      if (read >= maxPages || new URL(next).origin !== new URL(this.baseUrl).origin) {
        return { items, complete: false };
      }
      page = await this.request<T[]>(next);
    }
  }

  async get<T>(path: string, query?: Query, accept?: string): Promise<T> {
    return (await this.request<T>(path, { query, accept })).data;
  }

  /** Fetches up to `maxPages` raw pages of an endpoint, in parallel after the first. */
  async pages<T>(
    path: string,
    query: Query = {},
    {
      maxPages = 10,
      accept,
      onFirst,
    }: {
      maxPages?: number;
      accept?: string;
      /** Told the first page as soon as it's here, before the rest are read: to start what it decides. */
      onFirst?: (data: T) => void;
    } = {},
  ): Promise<T[]> {
    const first = await this.request<T>(path, { query: { per_page: 100, ...query }, accept });
    onFirst?.(first.data);
    const count = Math.min(first.lastPage, maxPages);
    const rest = await Promise.all(
      Array.from({ length: count - 1 }, (_, i) =>
        this.get<T>(path, { per_page: 100, ...query, page: i + 2 }, accept),
      ),
    );
    return [first.data, ...rest];
  }

  /** Fetches up to `maxPages` pages of a list endpoint and concatenates them. */
  async paginate<T>(
    path: string,
    query: Query = {},
    options: { maxPages?: number; accept?: string; onFirst?: (data: T[]) => void } = {},
  ): Promise<T[]> {
    return (await this.pages<T[]>(path, query, options)).flat();
  }

  /** Returns how many items a list endpoint has, using a single request. */
  async count(path: string, query: Query = {}): Promise<number> {
    const page = await this.request<unknown[]>(path, { query: { ...query, per_page: 1 } });
    return page.lastPage > 1 ? page.lastPage : (page.data?.length ?? 0);
  }

  async graphql<T>(query: string, variables: Record<string, unknown> = {}): Promise<T> {
    return (await this.graphqlWithErrors<T>(query, variables)).data;
  }

  /**
   * The same, with what GitHub said it couldn't give beside what it gave: for an answer where a
   * null can mean nothing there, or something there it won't show (see `appRestricted`).
   */
  async graphqlWithErrors<T>(
    query: string,
    variables: Record<string, unknown> = {},
  ): Promise<{ data: T; errors: GraphQLIssue[] }> {
    const { data } = await this.request<{ data?: T; errors?: GraphQLIssue[] }>('/graphql', {
      method: 'POST',
      body: { query, variables },
    });
    if (data.errors?.length && !data.data) {
      throw new GitHubError(502, data.errors.map((e) => e.message).join('; '));
    }
    return { data: data.data as T, errors: data.errors ?? [] };
  }

  /**
   * The /stats endpoints answer 202 while GitHub computes them in the background.
   * Retries a few times and returns null when the numbers are still not ready.
   */
  async stats<T>(path: string, attempts = 4): Promise<T | null> {
    for (let attempt = 0; attempt < attempts; attempt++) {
      const page = await this.request<T>(path);
      if (page.status === 200) return page.data;
      if (page.status === 204) return [] as T;
      if (attempt < attempts - 1) await sleep(this.statsRetryDelayMs);
    }
    return null;
  }

  private trackRateLimit(headers: Headers) {
    const limit = headers.get('x-ratelimit-limit');
    const remaining = headers.get('x-ratelimit-remaining');
    const reset = headers.get('x-ratelimit-reset');
    const resource = headers.get('x-ratelimit-resource');
    if (!limit || !remaining || !reset) return;
    const reading = {
      limit: Number(limit),
      remaining: Number(remaining),
      resetAt: new Date(Number(reset) * 1000).toISOString(),
    };
    if (resource === 'graphql') this.graphqlRateLimit = reading;
    else if (!resource || resource === 'core') this.rateLimit = reading;
  }
}

/** Swallows "not found / not allowed" so optional sections can degrade gracefully. */
export async function optional<T>(promise: Promise<T>, fallback: T): Promise<T> {
  try {
    return await promise;
  } catch (error) {
    if (error instanceof GitHubError && [403, 404, 409, 410, 422].includes(error.status)) {
      return fallback;
    }
    throw error;
  }
}
