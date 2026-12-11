import type { IndexedFile, Task } from '../models';
import { MIN_PREFIX, codeWords, relatedWords, taskWords } from './terms';

/** The parts of a task that are searched. */
export type TaskText = Pick<Task, 'title' | 'expectedOutcome' | 'acceptanceCriteria' | 'notes'>;

export interface ShortlistOptions {
  /** Keep at most this many files. */
  maxFiles?: number;
  /** Drop files scoring below this share of the best file's score (0–1). */
  minRelativeScore?: number;
}

export const DEFAULT_SHORTLIST: Required<ShortlistOptions> = {
  maxFiles: 25,
  minRelativeScore: 0.2,
};

/** A file worth showing the LLM for a task, and why. */
export interface Candidate {
  file: IndexedFile;
  /** Higher is better. Only comparable within one task. */
  score: number;
  /** The task's words that matched this file, best first. */
  words: string[];
  /** Names of the file's symbols that matched, e.g. `AuthService.login`. */
  symbols: string[];
}

/**
 * How much a match counts, by where in the file's entry the word was found. The
 * file name says most about a file; a word in a signature or commit says least.
 */
const FIELD_WEIGHT = {
  fileName: 3,
  folder: 1.5,
  exportedSymbol: 2,
  symbol: 1.5,
  signature: 0.5,
  commit: 0.75,
} as const;

/** How much a match counts, by how close the words are. */
const MATCH_WEIGHT = { exact: 1, prefix: 0.6, related: 0.5 } as const;

/** Words in the title count for more than words in the description or notes. */
const TITLE_WEIGHT = 1.5;

/** Where a word occurs in one file: its best field weight, and symbols it came from. */
interface Posting {
  weight: number;
  symbols?: Set<string>;
}

/** A code word that one task word matches, and how well. */
interface WordMatch {
  token: string;
  quality: number;
}

const byText = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0);

/**
 * Picks, for each task, the indexed files most likely to be involved, by matching
 * the task's words against file paths, symbol names, signatures and recent commit
 * messages (spec: UC3 step 1). It runs on the laptop with no LLM call, and keeps
 * prompts small on big repos. Words rare across the codebase count for more than
 * common ones, so "service" or "utils" don't swamp the result.
 *
 * Build one per index and reuse it for every task: building reads the index once.
 */
export class Shortlister {
  /** Code word → file number → where it occurs. */
  private readonly postings = new Map<string, Map<number, Posting>>();
  /** Every code word, for prefix matching. */
  private readonly vocabulary: string[];
  private readonly matchCache = new Map<string, WordMatch[]>();

  constructor(private readonly files: readonly IndexedFile[]) {
    files.forEach((file, index) => this.addFile(file, index));
    this.vocabulary = [...this.postings.keys()];
  }

  /** The best candidate files for a task, best first. Empty if nothing matches. */
  shortlist(task: TaskText, options: ShortlistOptions = {}): Candidate[] {
    const { maxFiles, minRelativeScore } = { ...DEFAULT_SHORTLIST, ...options };
    const titleWords = taskWords(task.title);
    const otherWords = taskWords(
      [task.expectedOutcome, ...(task.acceptanceCriteria ?? []), task.notes]
        .filter(Boolean)
        .join('\n'),
    ).filter((word) => !titleWords.includes(word));

    const scores = new Map<
      number,
      { score: number; words: [string, number][]; symbols: Set<string> }
    >();
    const weighted: [string, number][] = [
      ...titleWords.map((word): [string, number] => [word, TITLE_WEIGHT]),
      ...otherWords.map((word): [string, number] => [word, 1]),
    ];
    for (const [word, weight] of weighted) {
      for (const [fileIndex, { points, symbols }] of this.scoreWord(word)) {
        const entry = scores.get(fileIndex) ?? { score: 0, words: [], symbols: new Set() };
        entry.score += points * weight;
        entry.words.push([word, points * weight]);
        symbols.forEach((symbol) => entry.symbols.add(symbol));
        scores.set(fileIndex, entry);
      }
    }

    const ranked = [...scores.entries()]
      .map(([fileIndex, { score, words, symbols }]) => ({
        file: this.files[fileIndex],
        score: Math.round(score * 100) / 100,
        words: words.sort((a, b) => b[1] - a[1]).map(([word]) => word),
        symbols: [...symbols].sort(byText),
      }))
      .sort((a, b) => b.score - a.score || byText(a.file.path, b.file.path));
    const best = ranked[0]?.score ?? 0;
    return ranked
      .filter((candidate) => candidate.score >= best * minRelativeScore)
      .slice(0, maxFiles);
  }

  /**
   * Points each file gets for one task word: how rare the word is across the
   * codebase, times its best match in the file (field weight × match quality).
   * Further matches in the same file add a little, so a file that matches in its
   * name and in its symbols edges out one that matches in only one place.
   */
  private scoreWord(word: string): Map<number, { points: number; symbols: Set<string> }> {
    const perFile = new Map<number, { best: number; extra: number; symbols: Set<string> }>();
    for (const { token, quality } of this.matches(word)) {
      for (const [fileIndex, posting] of this.postings.get(token) ?? []) {
        const value = posting.weight * quality;
        const entry = perFile.get(fileIndex) ?? { best: 0, extra: 0, symbols: new Set() };
        entry.extra += Math.min(entry.best, value);
        entry.best = Math.max(entry.best, value);
        posting.symbols?.forEach((symbol) => entry.symbols.add(symbol));
        perFile.set(fileIndex, entry);
      }
    }
    const rarity = Math.log(1 + this.files.length / Math.max(perFile.size, 1));
    const result = new Map<number, { points: number; symbols: Set<string> }>();
    for (const [fileIndex, { best, extra, symbols }] of perFile) {
      result.set(fileIndex, { points: rarity * (best + Math.min(extra, best) * 0.25), symbols });
    }
    return result;
  }

  /** The code words a task word matches: itself, words it starts or ends up in, and related words. */
  private matches(word: string): WordMatch[] {
    let found = this.matchCache.get(word);
    if (found) {
      return found;
    }
    const best = new Map<string, number>();
    const add = (token: string, quality: number) =>
      best.set(token, Math.max(best.get(token) ?? 0, quality));

    const related = new Set(relatedWords(word));
    for (const token of this.vocabulary) {
      if (token === word) {
        add(token, MATCH_WEIGHT.exact);
      } else if (isPrefixMatch(word, token)) {
        add(token, MATCH_WEIGHT.prefix);
      } else if (related.has(token) || [...related].some((r) => isPrefixMatch(r, token))) {
        add(token, MATCH_WEIGHT.related);
      }
    }
    found = [...best].map(([token, quality]) => ({ token, quality }));
    this.matchCache.set(word, found);
    return found;
  }

  private addFile(file: IndexedFile, index: number): void {
    const add = (text: string, weight: number, symbol?: string) => {
      for (const token of codeWords(text)) {
        let files = this.postings.get(token);
        if (!files) {
          files = new Map();
          this.postings.set(token, files);
        }
        const posting = files.get(index) ?? { weight: 0 };
        posting.weight = Math.max(posting.weight, weight);
        if (symbol) {
          (posting.symbols ??= new Set()).add(symbol);
        }
        files.set(index, posting);
      }
    };

    const segments = file.path.split('/');
    const name = segments.pop() ?? '';
    add(name.replace(/\.[^.]+$/, ''), FIELD_WEIGHT.fileName);
    segments.forEach((folder) => add(folder, FIELD_WEIGHT.folder));
    for (const symbol of file.symbols) {
      add(
        symbol.name,
        symbol.exported ? FIELD_WEIGHT.exportedSymbol : FIELD_WEIGHT.symbol,
        symbol.name,
      );
      if (symbol.signature) {
        add(symbol.signature, FIELD_WEIGHT.signature);
      }
    }
    for (const commit of file.recentCommits ?? []) {
      add(commit.message, FIELD_WEIGHT.commit);
    }
  }
}

/** True if one word starts the other and the shorter has at least 4 letters: `auth` ~ `authentication`. */
function isPrefixMatch(a: string, b: string): boolean {
  const [short, long] = a.length <= b.length ? [a, b] : [b, a];
  return short.length >= MIN_PREFIX && short !== long && long.startsWith(short);
}

/** Shortlists one task against a list of indexed files. For many tasks, build a `Shortlister` once. */
export function shortlistFiles(
  task: TaskText,
  files: readonly IndexedFile[],
  options?: ShortlistOptions,
): Candidate[] {
  return new Shortlister(files).shortlist(task, options);
}
