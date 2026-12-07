import { type Dirent, promises as fs } from 'node:fs';
import path from 'node:path';

/** Maps a canonical `provider/model` string (as stored in the repo) to this machine's value. */
export type ModelRemap = Record<string, string>;

/** Directory names whose markdown files carry a `model:` frontmatter key. */
export const MODEL_REMAP_DIR_NAMES: ReadonlySet<string> = new Set([
  'agent',
  'agents',
  'command',
  'commands',
  'mode',
  'modes',
]);

const MODEL_KEYS: ReadonlySet<string> = new Set(['model', 'small_model']);
const FRONTMATTER = /^(---[ \t]*\r?\n)([\s\S]*?)(\r?\n---[ \t]*(?:\r?\n|$))/;
const MODEL_LINE = /^(model:[ \t]*)(["']?)([^\r\n"']+?)(["']?)([ \t]*)$/gm;

export function isEmptyRemap(remap: ModelRemap | undefined): boolean {
  return !remap || Object.keys(remap).length === 0;
}

/**
 * Reverses a remap so local values can be turned back into canonical ones on push.
 * A local value that two canonical values map to is ambiguous and is left out.
 */
export function invertModelRemap(remap: ModelRemap | undefined): ModelRemap {
  const inverse: ModelRemap = {};
  const ambiguous = new Set<string>();
  for (const [canonical, local] of Object.entries(remap ?? {})) {
    if (hasOwn(inverse, local)) {
      ambiguous.add(local);
      continue;
    }
    inverse[local] = canonical;
  }
  for (const local of ambiguous) {
    delete inverse[local];
  }
  return inverse;
}

/** Remaps one model string. A trailing `#variant` is kept when only the base model is mapped. */
export function remapModelString(value: string, remap: ModelRemap): string {
  if (hasOwn(remap, value)) return remap[value] as string;
  const hashIndex = value.lastIndexOf('#');
  if (hashIndex <= 0) return value;
  const base = value.slice(0, hashIndex);
  if (!hasOwn(remap, base)) return value;
  return `${remap[base]}${value.slice(hashIndex)}`;
}

function isMappedModel(value: string, remap: ModelRemap): boolean {
  if (hasOwn(remap, value)) return true;
  const hashIndex = value.lastIndexOf('#');
  return hashIndex > 0 && hasOwn(remap, value.slice(0, hashIndex));
}

/** The provider of a `provider/model` string: everything before the first `/`. */
export function providerOfModel(value: string): string {
  const slash = value.indexOf('/');
  return slash === -1 ? value : value.slice(0, slash);
}

/**
 * Applies the remap and then the optional provider allow-list to one model string. A mapped value
 * is kept as is (the mapping is explicit). An unmapped value whose provider is not allowed
 * returns `null`, meaning the model should be dropped. An empty allow-list never drops anything.
 */
export function applyModelPolicy(
  value: string,
  remap: ModelRemap,
  allowedProviders: readonly string[] = []
): string | null {
  if (isMappedModel(value, remap)) return remapModelString(value, remap);
  if (allowedProviders.length === 0) return value;
  return allowedProviders.includes(providerOfModel(value)) ? value : null;
}

const DROPPED_LINE = '\u0000opencode-synced-dropped\u0000';

/**
 * Remaps the `model:` key of a markdown file's leading frontmatter block, and drops the line when
 * its provider is not in `allowedProviders`.
 */
export function remapFrontmatterModel(
  content: string,
  remap: ModelRemap,
  allowedProviders: readonly string[] = []
): string {
  if (isEmptyRemap(remap) && allowedProviders.length === 0) return content;
  const match = FRONTMATTER.exec(content);
  if (!match) return content;
  const [whole, open, body, close] = match as unknown as [string, string, string, string];
  let rewritten = body.replace(
    MODEL_LINE,
    (_line, key: string, openQuote: string, value: string, closeQuote: string, tail: string) => {
      const next = applyModelPolicy(value, remap, allowedProviders);
      if (next === null) return DROPPED_LINE;
      return `${key}${openQuote}${next}${closeQuote}${tail}`;
    }
  );
  if (rewritten.includes(DROPPED_LINE)) {
    rewritten = rewritten
      .split('\n')
      .filter((line) => !line.startsWith(DROPPED_LINE))
      .join('\n');
  }
  if (rewritten === body) return content;
  return `${open}${rewritten}${close}${content.slice(whole.length)}`;
}

/**
 * Remaps `model` and `small_model` string values anywhere in a parsed config document, and
 * removes those whose provider is not in `allowedProviders`.
 */
export function remapConfigModels<T>(
  value: T,
  remap: ModelRemap,
  allowedProviders: readonly string[] = []
): T {
  if (isEmptyRemap(remap) && allowedProviders.length === 0) return value;
  return remapNode(value, remap, allowedProviders) as T;
}

function remapNode(
  value: unknown,
  remap: ModelRemap,
  allowedProviders: readonly string[]
): unknown {
  if (Array.isArray(value)) {
    return value.map((item) => remapNode(item, remap, allowedProviders));
  }
  if (!value || typeof value !== 'object') return value;
  const result: Record<string, unknown> = {};
  for (const [key, child] of Object.entries(value)) {
    let remapped: unknown;
    if (MODEL_KEYS.has(key) && typeof child === 'string') {
      const next = applyModelPolicy(child, remap, allowedProviders);
      if (next === null) continue;
      remapped = next;
    } else {
      remapped = remapNode(child, remap, allowedProviders);
    }
    Object.defineProperty(result, key, {
      value: remapped,
      enumerable: true,
      writable: true,
      configurable: true,
    });
  }
  return result;
}

/** Rewrites the `model:` frontmatter key of every markdown file below `directory`. */
export async function remapMarkdownDirectory(
  directory: string,
  remap: ModelRemap,
  allowedProviders: readonly string[] = []
): Promise<void> {
  if (isEmptyRemap(remap) && allowedProviders.length === 0) return;
  let entries: Dirent[];
  try {
    entries = await fs.readdir(directory, { withFileTypes: true });
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return;
    throw error;
  }
  for (const entry of entries) {
    const entryPath = path.join(directory, entry.name);
    if (entry.isDirectory()) {
      await remapMarkdownDirectory(entryPath, remap, allowedProviders);
      continue;
    }
    if (!entry.isFile() || !entry.name.endsWith('.md')) continue;
    const content = await fs.readFile(entryPath, 'utf8');
    const rewritten = remapFrontmatterModel(content, remap, allowedProviders);
    if (rewritten !== content) {
      await fs.writeFile(entryPath, rewritten, 'utf8');
    }
  }
}

function hasOwn(target: object, key: string): boolean {
  return Object.hasOwn(target, key);
}
