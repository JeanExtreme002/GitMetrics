import { Box, Button, Group, Kbd } from '@mantine/core';
import { spotlight } from '@mantine/spotlight';
import { IconMapOff, IconSearch } from '@tabler/icons-react';
import { Link } from 'react-router';
import { EmptyState } from '../components/ui';

/** The search shortcut, as the top bar shows it: Command on macOS, Control everywhere else. */
const IS_MAC =
  typeof navigator !== 'undefined' && /Mac|iPhone|iPad/.test(navigator.platform || navigator.userAgent);

export function NotFound() {
  return (
    // A whole page, not a panel in one: the message stands on the page itself, a little above center.
    <Box className="not-found">
      <EmptyState
        icon={<IconMapOff size={28} stroke={1.5} />}
        title="This page does not exist"
        description="The link may be broken, or the page may have moved. Search for what you were after, or go back home."
        action={
          // The way on: the search, which finds any repository or account, and home.
          <Group gap="sm" justify="center">
            <Button
              variant="default"
              leftSection={<IconSearch size={16} stroke={1.7} />}
              rightSection={
                <Kbd size="xs" visibleFrom="sm">
                  {IS_MAC ? '⌘ K' : 'Ctrl K'}
                </Kbd>
              }
              onClick={() => spotlight.open()}
            >
              Search
            </Button>
            <Button component={Link} to="/" variant="light">
              Back to home
            </Button>
          </Group>
        }
      />
    </Box>
  );
}
