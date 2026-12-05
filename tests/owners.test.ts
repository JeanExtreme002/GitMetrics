import { describe, expect, it } from 'vitest';
import {
  buildSuggestions,
  folderOf,
  ownerPattern,
  ownersOf,
  parseCodeowners,
  type SuggestionInput,
} from '../src/server/metrics/owners';

const matches = (pattern: string, path: string) => ownerPattern(pattern).test(path);

describe('a CODEOWNERS pattern, as GitHub reads it', () => {
  // The examples of GitHub's own documentation on CODEOWNERS.
  it('* covers every file', () => {
    expect(matches('*', 'README.md')).toBe(true);
    expect(matches('*', 'src/deep/file.ts')).toBe(true);
  });

  it('*.js covers JavaScript files anywhere', () => {
    expect(matches('*.js', 'app.js')).toBe(true);
    expect(matches('*.js', 'src/lib/app.js')).toBe(true);
    expect(matches('*.js', 'src/lib/app.ts')).toBe(false);
  });

  it('/build/logs/ covers that folder at the root, and everything in it', () => {
    expect(matches('/build/logs/', 'build/logs/today.log')).toBe(true);
    expect(matches('/build/logs/', 'build/logs/old/today.log')).toBe(true);
    expect(matches('/build/logs/', 'src/build/logs/today.log')).toBe(false);
  });

  it('docs/* covers docs’ own files, not those in its folders', () => {
    expect(matches('docs/*', 'docs/getting-started.md')).toBe(true);
    expect(matches('docs/*', 'docs/build-app/troubleshooting.md')).toBe(false);
  });

  it('apps/ covers any folder named apps, anywhere', () => {
    expect(matches('apps/', 'apps/web/index.ts')).toBe(true);
    expect(matches('apps/', 'src/apps/web/index.ts')).toBe(true);
    expect(matches('apps/', 'apps.ts')).toBe(false);
  });

  it('/docs/ covers the root docs folder only', () => {
    expect(matches('/docs/', 'docs/a.md')).toBe(true);
    expect(matches('/docs/', 'src/docs/a.md')).toBe(false);
  });

  it('**/logs covers a logs folder at any depth', () => {
    expect(matches('**/logs', 'logs/a.log')).toBe(true);
    expect(matches('**/logs', 'build/logs/a.log')).toBe(true);
    expect(matches('**/logs', 'deeply/nested/logs/a.log')).toBe(true);
  });

  it('a plain anchored path covers itself and what is under it', () => {
    expect(matches('src/server', 'src/server/app.ts')).toBe(true);
    expect(matches('src/server', 'src/serverless/app.ts')).toBe(false);
  });
});

describe('a CODEOWNERS file', () => {
  const rules = parseCodeowners(`
# Everyone
*       @octo/maintainers
*.js    @ana # JavaScript
/docs/  docs@example.com @bo
/docs/legal/
`);

  it('is read into rules, without comments, blank lines or emails', () => {
    expect(rules.map((r) => [r.pattern, r.owners])).toEqual([
      ['*', ['octo/maintainers']],
      ['*.js', ['ana']],
      ['/docs/', ['bo']],
      ['/docs/legal/', []],
    ]);
  });

  it('gives a path to the last rule that matches it, even one with no owners', () => {
    expect(ownersOf(rules, 'src/app.js')?.owners).toEqual(['ana']);
    expect(ownersOf(rules, 'src/app.ts')?.owners).toEqual(['octo/maintainers']);
    expect(ownersOf(rules, 'docs/intro.md')?.owners).toEqual(['bo']);
    expect(ownersOf(rules, 'docs/legal/terms.md')?.owners).toEqual([]);
  });
});

describe('whom to suggest for a pull request', () => {
  const base = (overrides: Partial<SuggestionInput> = {}): SuggestionInput => ({
    owner: 'octo',
    author: 'jane',
    files: [
      { filename: 'src/api/users.ts', changes: 40 },
      { filename: 'src/api/teams.ts', changes: 10 },
      { filename: 'docs/api.md', changes: 5 },
    ],
    rules: parseCodeowners('/src/api/ @ana @jane\n/docs/ @octo/writers'),
    touched: new Map([
      ['carl', { login: 'Carl', count: 9, avatarUrl: 'https://a/carl' }],
      ['ana', { login: 'ana', count: 2, avatarUrl: 'https://a/ana' }],
    ]),
    teamMembers: new Map(),
    requested: new Set(),
    reviewed: new Set(),
    ...overrides,
  });

  it('puts owners first, by files owned; then who changed the code; never the author', () => {
    const { suggestions, codeowners, ownedFiles } = buildSuggestions(base());
    expect(codeowners).toBe(true);
    expect(ownedFiles).toBe(3);
    expect(suggestions.map((s) => [s.login, s.kind, s.ownsFiles, s.changed])).toEqual([
      ['ana', 'user', 2, 2],
      ['octo/writers', 'team', 1, 0],
      ['Carl', 'user', 0, 9],
    ]);
    expect(suggestions[0]?.owns).toEqual(['/src/api/']);
  });

  it("suggests a team's members, when GitHub shows them, through the team", () => {
    const { suggestions } = buildSuggestions(base({ teamMembers: new Map([['octo/writers', ['dee']]]) }));
    expect(suggestions.find((s) => s.login === 'dee')).toMatchObject({ kind: 'user', via: 'octo/writers' });
    expect(suggestions.some((s) => s.login === 'octo/writers')).toBe(false);
  });

  it("a team asked to review carries that to its members, when they're shown", () => {
    const { suggestions } = buildSuggestions(
      base({ teamMembers: new Map([['octo/writers', ['dee']]]), requested: new Set(['octo/writers']) }),
    );
    expect(suggestions.find((s) => s.login === 'dee')?.requested).toBe(true);
  });

  it('counts a file once for someone who owns it directly and through a team', () => {
    const { suggestions } = buildSuggestions(
      base({
        files: [{ filename: 'docs/api.md', changes: 5 }],
        rules: parseCodeowners('/docs/ @dee @octo/writers'),
        teamMembers: new Map([['octo/writers', ['dee']]]),
      }),
    );
    expect(suggestions.find((s) => s.login === 'dee')?.ownsFiles).toBe(1);
  });

  it('keeps every code owner, however many; only the others are limited', () => {
    const owners = Array.from({ length: 60 }, (_, i) => `owner${i}`);
    const { suggestions } = buildSuggestions(
      base({ rules: parseCodeowners(`* ${owners.map((o) => `@${o}`).join(' ')}`) }),
    );
    expect(suggestions.filter((s) => s.ownsFiles > 0)).toHaveLength(60);
  });

  it('says who was already asked or already reviewed', () => {
    const { suggestions } = buildSuggestions(
      base({ requested: new Set(['ana']), reviewed: new Set(['carl']) }),
    );
    expect(suggestions.find((s) => s.login === 'ana')?.requested).toBe(true);
    expect(suggestions.find((s) => s.login === 'Carl')?.alreadyReviewed).toBe(true);
  });

  it('without a CODEOWNERS file, suggests who changed the code', () => {
    const { suggestions, codeowners } = buildSuggestions(base({ rules: null }));
    expect(codeowners).toBe(false);
    expect(suggestions.map((s) => s.login)).toEqual(['Carl', 'ana']);
  });

  it('reads the folder of a file two levels deep at most', () => {
    expect(folderOf('src/server/metrics/owners.ts')).toBe('src/server');
    expect(folderOf('README.md')).toBe('');
  });
});
