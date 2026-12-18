import type { GitHubClient } from '../src/server/github';

/**
 * A stand-in GitHub client whose GraphQL answers never say what they couldn't give: its
 * `graphqlWithErrors` is its `graphql`, with no errors beside.
 */
export function withErrors<T extends object>(fake: T): GitHubClient {
  const gh = fake as T & Partial<Pick<GitHubClient, 'graphql' | 'graphqlWithErrors'>>;
  if (gh.graphql && !gh.graphqlWithErrors) {
    const graphql = gh.graphql.bind(gh);
    Object.assign(gh, {
      graphqlWithErrors: async (query: string, variables?: Record<string, unknown>) => ({
        data: await graphql(query, variables),
        errors: [],
      }),
    });
  }
  return gh as unknown as GitHubClient;
}
