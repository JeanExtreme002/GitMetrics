import { Avatar, Box, Button, Loader, Skeleton, Stack, Text, Title, UnstyledButton } from '@mantine/core';
import { useEffect, useRef } from 'react';
import { useHomeChoices, useHomeForNow, useSetHome } from '../lib/home';
import { useAuth } from '../lib/queries';
import '../styles/choose-home.css';

/*
 * After each sign-in, before anything else: whose work the home page is about. Your own account, or
 * one of your organizations', each a tile to pick, as a streaming service asks who's watching.
 * Asked once a session; Settings changes it meanwhile.
 */
export function ChooseHome() {
  const { data: auth } = useAuth();
  const choices = useHomeChoices();
  const choose = useSetHome();
  const forNow = useHomeForNow();
  const viewer = auth?.viewer;

  // No organization to choose from: your own, saved, without asking. Tried once: failing, said so,
  // with a way to try again, rather than asking again and again.
  const onlyYou = choices.ready && choices.accounts.length === 1;
  const tried = useRef(false);
  useEffect(() => {
    if (!onlyYou || !viewer || tried.current) return;
    tried.current = true;
    choose.mutate(viewer.login);
  }, [onlyYou, viewer, choose]);
  // Your accounts can't be read now: on to your own for this visit, nothing saved, so it's asked
  // again on the next visit (a reload), not in the middle of this one.
  useEffect(() => {
    if (choices.failed && viewer) forNow(viewer.login);
  }, [choices.failed, viewer, forNow]);

  if (!viewer || onlyYou || choices.failed) {
    return (
      <Box className="choose-home">
        {choose.isError ? (
          <Stack align="center" gap="sm">
            <Text c="red.6" size="sm">
              {choose.error.message}
            </Text>
            <Button variant="default" size="xs" onClick={() => viewer && choose.mutate(viewer.login)}>
              Try again
            </Button>
          </Stack>
        ) : (
          <Loader color="gray" size="sm" aria-label="Loading" />
        )}
      </Box>
    );
  }

  return (
    <Box className="choose-home">
      <Stack align="center" gap={0} className="choose-home-inner">
        <Title order={1} className="choose-home-title">
          Where are you working today?
        </Title>
        <Box className="choose-home-grid" role="group" aria-label="Your accounts" aria-busy={!choices.ready}>
          {choices.ready
            ? choices.accounts.map((account, i) => (
                <UnstyledButton
                  key={account.login}
                  className="choose-home-tile"
                  style={{ animationDelay: `${i * 70}ms` }}
                  disabled={choose.isPending}
                  onClick={() => choose.mutate(account.login)}
                  aria-label={account.you ? `You, ${account.login}` : `The ${account.login} organization`}
                >
                  <Avatar
                    src={account.avatarUrl}
                    name={account.login}
                    size={144}
                    radius="50%"
                    className="choose-home-avatar"
                  />
                  <Text className="choose-home-name" lineClamp={2}>
                    {account.you ? (viewer.name?.split(' ')[0] ?? account.login) : account.login}
                  </Text>
                </UnstyledButton>
              ))
            : [0, 1, 2].map((n) => (
                <Box key={n} className="choose-home-tile" aria-hidden>
                  <Skeleton w={144} h={144} circle />
                  <Skeleton h={14} w={80} mt={20} radius="xl" />
                </Box>
              ))}
        </Box>
        {choose.error && (
          <Text c="red.6" size="sm" mt="xl">
            {choose.error.message}
          </Text>
        )}
      </Stack>
      <Text className="choose-home-hint">You can change this anytime in Settings.</Text>
    </Box>
  );
}
