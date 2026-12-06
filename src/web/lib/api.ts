import { noticeUnreachable } from './stopped';

export class ApiError extends Error {
  constructor(
    public readonly status: number,
    message: string,
    /** The rest of what the server said, beyond its message. */
    public readonly body: Record<string, unknown> | null = null,
  ) {
    super(message);
  }
}

/**
 * Whether the sign-in check failed for another reason than being signed out (offline, GitHub down,
 * its limit used up): the token is still kept, so it's no reason to show the sign-in screen.
 */
export const authCheckFailed = (error: unknown) =>
  Boolean(error) && !(error instanceof ApiError && error.status === 401);

export async function api<T>(path: string, init: RequestInit = {}): Promise<T> {
  const response = await fetch(`/api${path}`, {
    ...init,
    headers: {
      'Content-Type': 'application/json',
      'X-GitMetrics': '1',
      ...init.headers,
    },
  }).catch((error: unknown) => {
    // No answer at all: GitMetrics may have stopped.
    void noticeUnreachable();
    throw error;
  });
  const body = (await response.json().catch(() => null)) as
    ({ error?: string } & Record<string, unknown>) | null;
  if (!response.ok) {
    throw new ApiError(response.status, body?.error ?? `Request failed (${response.status})`, body);
  }
  return body as T;
}

export const post = <T>(path: string, body?: unknown) =>
  api<T>(path, { method: 'POST', body: body === undefined ? undefined : JSON.stringify(body) });

export const put = <T>(path: string, body: unknown) =>
  api<T>(path, { method: 'PUT', body: JSON.stringify(body) });
