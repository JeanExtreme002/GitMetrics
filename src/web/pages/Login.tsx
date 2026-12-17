import {
  Anchor,
  Box,
  Button,
  Center,
  Collapse,
  Divider,
  Group,
  Loader,
  Paper,
  PasswordInput,
  Stack,
  Text,
  Title,
  UnstyledButton,
} from '@mantine/core';
import { IconCheck, IconChevronDown } from '@tabler/icons-react';
import { MarkGithubIcon } from '@primer/octicons-react';
import { useQueryClient } from '@tanstack/react-query';
import { useEffect, useRef, useState } from 'react';
import { Navigate } from 'react-router';
import type { DevicePoll, DeviceStart } from '../../shared/types';
import { LoginBackdrop } from '../components/login-backdrop';
import { Logo } from '../components/ui';
import { authCheckFailed, post } from '../lib/api';
import { forgetHomeForNow } from '../lib/home';
import { useAuth } from '../lib/queries';

const TOKEN_URL =
  'https://github.com/settings/tokens/new?scopes=repo,read:user,read:org&description=GitMetrics';

function DeviceCode({ flow, onCancel }: { flow: DeviceStart; onCancel: () => void }) {
  const [copied, setCopied] = useState(false);
  // One click does both, so the code is ready to paste on GitHub. The copy starts first, not waited
  // on: opening a tab uses up the click, and Safari only copies within one. The tab opens right after,
  // in the same click.
  const copyAndOpen = () => {
    const copying = navigator.clipboard?.writeText(flow.userCode);
    window.open(flow.verificationUri, '_blank', 'noreferrer');
    copying?.then(
      () => setCopied(true),
      () => setCopied(false),
    );
  };
  return (
    <Stack gap="md" align="center" ta="center">
      <Text size="sm" c="dimmed">
        Enter this code on GitHub to authorize GitMetrics
      </Text>
      <Text className="user-code">{flow.userCode}</Text>
      <Button
        size="md"
        fullWidth
        className="login-github"
        leftSection={copied ? <IconCheck size={16} /> : <MarkGithubIcon size={16} />}
        onClick={copyAndOpen}
      >
        {/* The same words before and after: a check, once copied, says the code is ready to paste. */}
        Copy code and open GitHub
      </Button>
      <Group gap="xs" c="dimmed">
        <Loader size={14} />
        <Text size="sm">Waiting for you to approve on GitHub…</Text>
      </Group>
      <Anchor component="button" size="sm" c="dimmed" onClick={onCancel}>
        Cancel
      </Anchor>
    </Stack>
  );
}

export function Login() {
  const { data, error: authError, isLoading } = useAuth();
  const client = useQueryClient();
  const [flow, setFlow] = useState<DeviceStart | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState<'device' | 'gh' | 'token' | null>(null);
  // What the horizon keeps under.
  const content = useRef<HTMLDivElement>(null);
  const [showToken, setShowToken] = useState(false);
  const [token, setToken] = useState('');
  const timer = useRef<number | undefined>(undefined);

  const finish = async () => {
    // Nothing kept from before: the session may have ended on its own (a token expired or taken back)
    // and this may be another account, whose pages mustn't show the last one's.
    client.removeQueries({ predicate: (query) => query.queryKey[0] !== 'auth' });
    // Nor the last session's home page for its visit: a new session asks again.
    forgetHomeForNow();
    await client.invalidateQueries({ queryKey: ['auth'] });
  };

  const run = async (kind: 'gh' | 'token', action: () => Promise<unknown>) => {
    setError(null);
    setBusy(kind);
    try {
      await action();
      await finish();
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Sign in failed.');
    } finally {
      setBusy(null);
    }
  };

  const startDevice = async () => {
    setError(null);
    setBusy('device');
    try {
      setFlow(await post<DeviceStart>('/auth/device/start'));
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Could not reach GitHub.');
    } finally {
      setBusy(null);
    }
  };

  useEffect(() => {
    if (!flow) return;
    let interval = flow.interval;
    let cancelled = false;
    const tick = async () => {
      try {
        const result = await post<DevicePoll>('/auth/device/poll');
        if (cancelled) return;
        if (result.status === 'complete') return void finish();
        if (result.status !== 'pending') {
          setFlow(null);
          setError(
            result.status === 'denied'
              ? 'The authorization was declined on GitHub.'
              : 'The code expired. Start again to get a new one.',
          );
          return;
        }
        interval = result.interval ?? interval;
      } catch (e) {
        if (!cancelled) setError(e instanceof Error ? e.message : 'Sign in failed.');
      }
      if (!cancelled) timer.current = window.setTimeout(tick, interval * 1000);
    };
    timer.current = window.setTimeout(tick, interval * 1000);
    return () => {
      cancelled = true;
      window.clearTimeout(timer.current);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [flow]);

  if (isLoading) return null;
  // Signed in, though it couldn't be checked now: the app says why, and lets it try again.
  if (data?.authenticated || (!data && authCheckFailed(authError))) return <Navigate to="/" replace />;

  const methods = data?.methods ?? { device: false, gh: false };
  const tokenOpen = showToken || (!methods.device && !methods.gh);
  // The GitHub CLI signed in on this computer: one click, nothing to leave the app for.
  const cli = methods.gh;
  // GitHub in the browser: up front, in the screen's main button look, as the GitHub CLI's is when
  // it's there; under the fold, filled (black on light, white on dark), so it stands apart there.
  const githubButton = (place: 'front' | 'fold') => (
    <Button
      size="md"
      fullWidth
      {...(place === 'front' ? { variant: 'default' } : { className: 'login-github' })}
      leftSection={<MarkGithubIcon size={18} />}
      onClick={startDevice}
      loading={busy === 'device'}
    >
      Sign in with GitHub
    </Button>
  );

  return (
    <Center className="login-page" p="md">
      <LoginBackdrop above={content} />
      <Box w="100%" maw={420} ref={content}>
        <Stack align="center" gap={6} mb="xl" ta="center">
          <Logo size={52} />
          <Title order={1} fz={28} mt="sm">
            Welcome to GitMetrics
          </Title>
          <Text c="dimmed">Everything about your repositories, in one calm place.</Text>
        </Stack>

        <Paper p="xl" shadow="sm" className="login-card">
          {flow ? (
            <DeviceCode flow={flow} onCancel={() => setFlow(null)} />
          ) : (
            <Stack gap="sm">
              {/* One way in up front, the quickest there is: the GitHub CLI's session when it has one,
                  GitHub in the browser otherwise. The others wait a click away. */}
              {cli ? (
                <Button
                  size="md"
                  variant="default"
                  leftSection={<MarkGithubIcon size={18} />}
                  onClick={() => run('gh', () => post('/auth/gh'))}
                  loading={busy === 'gh'}
                >
                  Continue with GitHub CLI
                </Button>
              ) : (
                methods.device && githubButton('front')
              )}

              {(methods.device || methods.gh) && (
                <Divider
                  my="xs"
                  labelPosition="center"
                  label={
                    <UnstyledButton onClick={() => setShowToken((v) => !v)} aria-expanded={tokenOpen}>
                      <Group gap={4}>
                        <Text size="xs" c="dimmed">
                          {cli && methods.device ? 'Other ways to sign in' : 'Use a personal access token'}
                        </Text>
                        <IconChevronDown
                          size={14}
                          style={{
                            transform: tokenOpen ? 'rotate(180deg)' : undefined,
                            transition: 'transform 150ms',
                          }}
                        />
                      </Group>
                    </UnstyledButton>
                  }
                />
              )}

              <Collapse expanded={tokenOpen}>
                {/* With the CLI up front, GitHub in the browser is here: for another account than the CLI's. */}
                {cli && methods.device && <Box mb="md">{githubButton('fold')}</Box>}
                <form
                  onSubmit={(event) => {
                    event.preventDefault();
                    void run('token', () => post('/auth/token', { token }));
                  }}
                >
                  <Stack gap="sm">
                    <PasswordInput
                      label="Personal access token"
                      placeholder="ghp_…"
                      value={token}
                      onChange={(e) => setToken(e.currentTarget.value)}
                      autoComplete="off"
                    />
                    <Text size="xs" c="dimmed">
                      Needs the <b>repo</b> and <b>read:user</b> scopes.{' '}
                      <Anchor href={TOKEN_URL} target="_blank" size="xs">
                        Create one on GitHub
                      </Anchor>
                    </Text>
                    <Button type="submit" variant="light" loading={busy === 'token'} disabled={!token.trim()}>
                      Sign in with token
                    </Button>
                  </Stack>
                </form>
              </Collapse>
            </Stack>
          )}

          {error && (
            <Text c="red" size="sm" mt="md" ta="center">
              {error}
            </Text>
          )}
        </Paper>

        <Text size="xs" c="dimmed" ta="center" mt="lg">
          GitMetrics runs only on this computer. Your token is stored locally and is sent to nothing but the
          GitHub API.
        </Text>
      </Box>
    </Center>
  );
}
