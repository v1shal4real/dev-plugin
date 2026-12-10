/**
 * Built-in rules for what the indexer always leaves out, whatever .gitignore
 * says (spec: UC2 and 9.1). No vscode imports, so the rules are easy to test.
 */

/** Why a file or folder was left out of the walk. */
export type SkipReason = 'gitignore' | 'excluded' | 'secret' | 'binary' | 'tooLarge' | 'symlink';

/** Folders never walked: dependencies, build output, caches and version control. */
export const EXCLUDED_FOLDERS: ReadonlySet<string> = new Set([
  '.git',
  '.hg',
  '.svn',
  'node_modules',
  'bower_components',
  'dist',
  'build',
  'out',
  'coverage',
  '.next',
  '.nuxt',
  '.vscode-test',
  '__pycache__',
  '.venv',
  'venv',
  '.tox',
  '.mypy_cache',
  '.pytest_cache',
]);

/** Lockfiles: generated, large and of no use for finding code. */
const LOCKFILES: ReadonlySet<string> = new Set([
  'package-lock.json',
  'npm-shrinkwrap.json',
  'yarn.lock',
  'pnpm-lock.yaml',
  'bun.lockb',
  'composer.lock',
  'gemfile.lock',
  'poetry.lock',
  'pipfile.lock',
  'cargo.lock',
  'go.sum',
]);

/**
 * Secret files, matched on the lowercased file name. `.env*` covers `.env`,
 * `.env.local` and `.env.example` alike: better to miss an example than leak a key.
 */
const SECRET_PATTERNS: readonly RegExp[] = [
  /^\.env($|\.)/,
  /\.(pem|key|p12|pfx|jks|keystore|crt|cer|der|asc|gpg|ppk|ovpn|kdbx)$/,
  /^id_(rsa|dsa|ecdsa|ed25519)(\.pub)?$/,
  /^credentials($|\.)/,
  /\.credentials$/,
  /^secrets?\./,
  /^\.(npmrc|pypirc|netrc|htpasswd|git-credentials)$/,
  /^service[-_]?account.*\.json$/,
];

/** Extensions of files that are not text: images, media, archives, binaries, fonts, documents. */
const BINARY_EXTENSIONS: ReadonlySet<string> = new Set(
  [
    ...['png', 'jpg', 'jpeg', 'gif', 'bmp', 'ico', 'icns', 'webp', 'avif', 'tif', 'tiff', 'psd'],
    ...['mp3', 'mp4', 'm4a', 'wav', 'ogg', 'flac', 'mov', 'avi', 'mkv', 'webm'],
    ...['zip', 'gz', 'tgz', 'bz2', 'xz', '7z', 'rar', 'tar', 'jar', 'war', 'vsix'],
    ...['exe', 'dll', 'so', 'dylib', 'a', 'lib', 'o', 'obj', 'class', 'pyc', 'pyo', 'wasm', 'bin'],
    ...['ttf', 'otf', 'woff', 'woff2', 'eot'],
    ...['pdf', 'doc', 'docx', 'xls', 'xlsx', 'ppt', 'pptx', 'odt', 'ods'],
    ...['sqlite', 'sqlite3', 'db', 'dat', 'map'],
  ].map((ext) => `.${ext}`),
);

function extensionOf(name: string): string {
  const dot = name.lastIndexOf('.');
  return dot > 0 ? name.slice(dot).toLowerCase() : '';
}

export function isSecretFile(name: string): boolean {
  const lower = name.toLowerCase();
  return SECRET_PATTERNS.some((pattern) => pattern.test(lower));
}

export function hasBinaryExtension(name: string): boolean {
  return BINARY_EXTENSIONS.has(extensionOf(name));
}

/** True if the first 8 KB contain a null byte, which text files never do. */
export function looksBinary(content: Uint8Array): boolean {
  return content.subarray(0, 8192).includes(0);
}

/** Why a folder is never walked, by its name alone. */
export function folderExclusion(name: string): SkipReason | undefined {
  return EXCLUDED_FOLDERS.has(name) ? 'excluded' : undefined;
}

/** Why a file is left out, by its name alone. Secrets are checked first. */
export function fileExclusion(name: string): SkipReason | undefined {
  if (isSecretFile(name)) {
    return 'secret';
  }
  const lower = name.toLowerCase();
  if (LOCKFILES.has(lower) || /\.min\.[a-z0-9]+$/.test(lower)) {
    return 'excluded';
  }
  if (hasBinaryExtension(name)) {
    return 'binary';
  }
  return undefined;
}
