/**
 * The approval page's risk flags (ADR-0023): pattern matches that point the
 * owner's reading at lines worth a second look. They never block, and a
 * hook with none is not thereby safe; the owner's reading is the control.
 */

export type RiskKind =
  | "network"
  | "pipe-to-shell"
  | "credentials"
  | "write-outside-outputs"
  | "sudo";

export const RISK_LABELS: Record<RiskKind, string> = {
  network: "Network call",
  "pipe-to-shell": "Download run by a shell",
  credentials: "Reads keys or tokens",
  "write-outside-outputs": "Writes outside its outputs",
  sudo: "sudo",
};

export type RiskFlag = {
  kind: RiskKind;
  /** The file, or null for the entry's argv. */
  path: string | null;
  /** 1-based; 1 for argv. */
  line: number;
  text: string;
  /** What matched, for the flag's sentence. */
  match: string;
};

const NETWORK = /(?<![\w./-])(curl|wget|nc|ncat|ssh|scp)(?![\w-])|\bfetch\(/;
const PIPE_TO_SHELL =
  /\b(curl|wget)\b[^\n|]*\|\s*(sudo\s+)?(sh|bash|zsh|dash|ksh|python3?|node|perl|ruby)\b|\b(sh|bash|zsh)\s+-c\s+["']?\$\(\s*(curl|wget)\b|\b(sh|bash|zsh)\s+<\(\s*(curl|wget)\b/;
const CREDENTIALS =
  /(~|\$HOME|\$\{HOME\}|homedir\(\))\/?(\.ssh|\.aws|\.gnupg|\.config\/[^\s/"'`]+\/)|(?<![\w.])\.env(\.[\w-]+)?(?![\w-])|\.netrc\b|\.npmrc\b|\.pypirc\b|\bid_(rsa|ed25519|ecdsa)\b|\bcredentials(\.json)?\b|\b[\w.-]*token[\w.-]*\.(json|txt)\b|\bsecurity\s+(find|dump)-|\bkeychain\b/i;
const SUDO = /(?<![\w-])sudo(?![\w-])/;
/** A shell redirection or `tee`, and the path it writes. */
const SHELL_WRITES =
  /(?:(?<![<>&\d=-])>>?|\btee(?:\s+-a)?)\s*(["']?)([^\s;&|)"']+)\1/g;
/** `fs.writeFileSync("x")` and its kin, with a literal path. */
const JS_WRITES =
  /\b(?:writeFile|writeFileSync|appendFile|appendFileSync|createWriteStream)\(\s*(["'`])([^"'`]+)\1/g;
/** Python's `open("x", "w")`, with a literal path. */
const PY_WRITES = /\bopen\(\s*(["'])([^"']+)\1\s*,\s*["'][wax]/g;

type Language = "shell" | "js" | "python";

/** What a file is written in, by extension and then shebang; shell by default. */
export function languageOf(path: string | null, text: string): Language {
  if (path === null) return "shell";
  if (/\.(m?js|cjs|ts|mts)$/.test(path)) return "js";
  if (/\.py$/.test(path)) return "python";
  const shebang = /^#!.*\b(node|deno|bun|python3?)\b/.exec(text);
  if (shebang) return /python/.test(shebang[1]) ? "python" : "js";
  return "shell";
}

const WRITE_PATTERNS: Record<Language, RegExp> = {
  shell: SHELL_WRITES,
  js: JS_WRITES,
  python: PY_WRITES,
};

function normalise(path: string): string {
  return path.replace(/^\.\//, "").replace(/\/+$/, "");
}

/** Targets a hook may write without declaring them. */
function allowedTarget(target: string, outputs: ReadonlySet<string>): boolean {
  const path = normalise(target);
  return (
    outputs.has(path) ||
    path.startsWith(".git/") ||
    path.startsWith("/dev/") ||
    /^\$\{?VALISE_HOOK_REPORT\}?$/.test(path) ||
    /^&?\d$/.test(path)
  );
}

function lineFlags(
  text: string,
  path: string | null,
  line: number,
  outputs: ReadonlySet<string>,
  language: Language,
): RiskFlag[] {
  const flags: RiskFlag[] = [];
  const flag = (kind: RiskKind, match: string) =>
    flags.push({ kind, path, line, text: text.slice(0, 400), match });
  const pipe = PIPE_TO_SHELL.exec(text);
  if (pipe) flag("pipe-to-shell", pipe[0]);
  else {
    const network = NETWORK.exec(text);
    if (network) flag("network", network[0]);
  }
  const credentials = CREDENTIALS.exec(text);
  if (credentials) flag("credentials", credentials[0]);
  const sudo = SUDO.exec(text);
  if (sudo) flag("sudo", sudo[0]);
  for (const match of text.matchAll(WRITE_PATTERNS[language])) {
    const target = match[2];
    if (target && !allowedTarget(target, outputs)) {
      flag("write-outside-outputs", target);
      break;
    }
  }
  return flags;
}

/** Every flag in an entry's argv and files, in reading order. */
export function riskFlags(
  argv: readonly string[],
  outputs: readonly string[],
  files: readonly { path: string; text: string | null }[],
): RiskFlag[] {
  const declared = new Set(outputs.map(normalise));
  const flags = lineFlags(argv.join(" "), null, 1, declared, "shell");
  for (const file of files) {
    if (file.text === null) continue;
    const language = languageOf(file.path, file.text);
    file.text.split(/\r?\n/).forEach((text, index) => {
      flags.push(...lineFlags(text, file.path, index + 1, declared, language));
    });
  }
  return flags;
}
