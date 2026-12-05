import { Button } from '@mantine/core';
import { IconUserSearch } from '@tabler/icons-react';
import { useQuery } from '@tanstack/react-query';
import { Link } from 'react-router';
import type { SuggestionsResponse } from '../../shared/types';
import { api } from '../lib/api';

/*
 * Whom to ask for a review of a pull request: its code owners, and who changed its code lately,
 * shown on the Reviewers page with how each reviews. GitMetrics only reads: asking is done on GitHub.
 */

export const useSuggestions = (owner: string, repo: string, number: string, enabled: boolean) =>
  useQuery({
    queryKey: ['pull-reviewers', owner.toLowerCase(), repo.toLowerCase(), number],
    queryFn: () => api<SuggestionsResponse>(`/repos/${owner}/${repo}/pull/${number}/reviewers`),
    enabled: enabled && Boolean(owner && repo && number),
    staleTime: 10 * 60_000,
  });

/** On a pull request's page: to the Reviewers page, narrowed to its code owners. */
export function FindReviewers({ owner, repo, number }: { owner: string; repo: string; number: string }) {
  return (
    <Button
      component={Link}
      to={`/r/${owner}/${repo}/reviewers?pr=${number}`}
      variant="default"
      leftSection={<IconUserSearch size={16} stroke={1.7} />}
    >
      Find reviewers
    </Button>
  );
}
