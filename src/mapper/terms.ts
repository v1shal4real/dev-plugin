/**
 * Turning task text and code names into comparable words, for the local shortlist.
 * Pure functions, no vscode.
 */

/**
 * Words that say nothing about where in the code a task lands: English filler and
 * the verbs every task uses ("add", "fix", "update" ...).
 */
const STOP_WORDS = new Set(
  (
    'a an and are as at be been but by can could did do does each else etc for from had has have ' +
    'how if in into is it its may me might more most must my no nor not of on once only or other ' +
    'our out over own same should so some such than that the their them then there these they ' +
    'this those through to too under until up very was we were what when where which while who ' +
    'whom why will with would you your also able any all both just like new now use used using ' +
    'via want wants need needs make makes made get gets add adds added adding fix fixes fixed ' +
    'fixing update updates updated updating change changes changed implement implemented create ' +
    'creates created ensure allow allows allowed support supports improve improved handle handles ' +
    'work works working correct correctly properly instead already still please task story ' +
    "feature bug issue currently right wrong way ways one two three cannot can't doesn't don't " +
    "isn't won't after before again"
  ).split(' '),
);

/**
 * Words that mean the same area of code, so a task about "login" finds `auth/`,
 * `session.ts` or `verifyPassword`. Matching through a group counts for less than
 * matching the word itself.
 */
export const CONCEPT_GROUPS: readonly (readonly string[])[] = [
  'login logout signin signout signup logon auth authenticate authentication authorize authorization session password credential jwt oauth sso register registration',
  'user account profile member',
  'payment pay billing invoice checkout subscription stripe charge price pricing',
  'email mail smtp notification notify inbox',
  'search query filter find lookup',
  'upload attachment download storage blob',
  'database db sql migration schema repository repo model orm table',
  'api endpoint route router controller handler rest graphql',
  'config configuration setting settings env environment option preference',
  'log logger logging audit telemetry metric tracing',
  'error exception fail failure crash',
  'cache caching memo redis',
  'permission role access acl admin policy',
  'test spec mock fixture',
  'date time timezone calendar schedule cron',
  'chart graph dashboard report analytics',
  'translation i18n locale language l10n',
  'image photo avatar thumbnail picture',
].map((group) => group.split(' '));

/** Shortest word kept, and shortest word allowed to match the start of a longer one. */
const MIN_WORD = 2;
export const MIN_PREFIX = 4;

/** One plural form: `entries` → `entry`, `users` → `user`, but `class` stays. */
export function singular(word: string): string {
  if (word.length > 4 && word.endsWith('ies')) {
    return `${word.slice(0, -3)}y`;
  }
  if (word.length > 3 && word.endsWith('s') && !/(ss|us|is)$/.test(word)) {
    return word.slice(0, -1);
  }
  return word;
}

/**
 * Splits a name or a sentence into lower-case words: `LoginForm` → login, form;
 * `verify_password` → verify, password; `HTTPServer` → http, server.
 */
export function splitWords(text: string): string[] {
  return text
    .replace(/([a-z0-9])([A-Z])/g, '$1 $2')
    .replace(/([A-Z]+)([A-Z][a-z])/g, '$1 $2')
    .toLowerCase()
    .split(/[^a-z0-9]+/)
    .filter((word) => word.length >= MIN_WORD && !/^\d+$/.test(word))
    .map(singular);
}

/** "log in", "sign-up" and the like, written as one word as code names do. */
function joinPhrasalVerbs(text: string): string {
  // Lower-cased, or "Sign-Up" would come back apart as `SignUp`.
  return text.replace(/\b(log|sign)[\s-]+(in|out|up|on)\b/gi, (_, verb: string, particle: string) =>
    `${verb}${particle}`.toLowerCase(),
  );
}

/** The words in task text worth searching for: no filler, no repeats, in order. */
export function taskWords(text: string): string[] {
  const words = splitWords(joinPhrasalVerbs(text)).filter(
    (word) => word.length >= 3 && !STOP_WORDS.has(word),
  );
  return [...new Set(words)];
}

/** Words in a code name (path segment, symbol, signature, commit message). Filler is kept out. */
export function codeWords(text: string): string[] {
  return splitWords(text).filter((word) => !STOP_WORDS.has(word));
}

/** The groups as the matcher sees them: in singular form, like every other word. */
const GROUPS = CONCEPT_GROUPS.map((group) => [...new Set(group.map(singular))]);
const GROUPS_BY_WORD = new Map<string, number[]>();
GROUPS.forEach((group, index) => {
  for (const word of group) {
    GROUPS_BY_WORD.set(word, [...(GROUPS_BY_WORD.get(word) ?? []), index]);
  }
});

/**
 * Other words for the same area as `word`, e.g. `login` → auth, session, password,
 * ... A word also joins a group when a group word of 4+ letters starts it
 * (`authenticated` joins the `auth` group).
 */
export function relatedWords(word: string): string[] {
  const groups = new Set(GROUPS_BY_WORD.get(word) ?? []);
  for (const [groupWord, indexes] of GROUPS_BY_WORD) {
    if (groupWord.length >= MIN_PREFIX && word.startsWith(groupWord)) {
      indexes.forEach((index) => groups.add(index));
    }
  }
  const related = new Set<string>();
  for (const index of groups) {
    GROUPS[index].forEach((other) => other !== word && related.add(other));
  }
  return [...related];
}
