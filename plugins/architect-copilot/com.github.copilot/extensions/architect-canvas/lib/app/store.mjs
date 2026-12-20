// @ts-check
// Persistence for architecture designs. Durable artifacts live in the repository under
// docs/architecture/<slug>/ (the folder name is the design id); version snapshots are per-session
// scratch data under the session workspace. All paths are derived from validated slugs.
import { EventEmitter } from "node:events";
import { existsSync, statSync, watch } from "node:fs";
import { mkdir, readdir, readFile, rename, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";

export const DESIGNS_DIR = path.join("docs", "architecture");
export const POLICIES_FILE = "policies.json";

/** Artifact names a design folder may contain. */
export const ARTIFACTS = /** @type {const} */ ({
  model: "model.json",
  drawio: "architecture.drawio",
  drawioSvg: "architecture.drawio.svg",
  png: "architecture.png",
  svg: "architecture.svg",
  design: "design.md",
  assessment: "assessment.md",
  sequence: "sequence.md",
});
/** @type {Set<string>} */
const ARTIFACT_FILES = new Set(Object.values(ARTIFACTS));
const SLUG_RE = /^[a-z0-9](?:[a-z0-9-]{0,62}[a-z0-9])?$/;

/** @param {unknown} slug */
export function isValidSlug(slug) {
  return typeof slug === "string" && SLUG_RE.test(slug);
}

/** @param {unknown} slug */
export function assertSlug(slug) {
  if (!isValidSlug(slug)) {
    throw new Error(`Invalid design slug ${JSON.stringify(slug)}: use 1-64 lowercase letters, digits and hyphens (no leading or trailing hyphen).`);
  }
  return /** @type {string} */ (slug);
}

/**
 * Walk up from `start` to the nearest directory containing `.git`; fall back to `start`.
 * @param {string} start
 */
export function resolveRepoRoot(start) {
  let dir = path.resolve(start);
  for (let i = 0; i < 64; i++) {
    if (existsSync(path.join(dir, ".git"))) return dir;
    const parent = path.dirname(dir);
    if (parent === dir) break;
    dir = parent;
  }
  return path.resolve(start);
}

/** @type {Map<string, Promise<unknown>>} */
const fileLocks = new Map();

/**
 * Run `fn` after every earlier store operation on the same file has settled. Windows cannot replace
 * a file that is open, so a rename over a file that another request is reading fails with EPERM;
 * every store read and write of a path goes through this lock. Keys are case-folded because
 * Windows and macOS paths are case-insensitive (on Linux this only over-serializes).
 * @template T
 * @param {string} file
 * @param {() => Promise<T>} fn
 * @returns {Promise<T>}
 */
export function withFileLock(file, fn) {
  const key = path.resolve(file).toLowerCase();
  const run = (fileLocks.get(key) ?? Promise.resolve()).then(fn);
  const tail = run.catch(() => undefined);
  fileLocks.set(key, tail);
  void tail.then(() => {
    if (fileLocks.get(key) === tail) fileLocks.delete(key);
  });
  return run;
}

const RETRYABLE_RENAME = new Set(["EPERM", "EACCES", "EBUSY"]);

/**
 * Rename with bounded backoff for files held open outside this process (antivirus, editors, git).
 * @param {string} from
 * @param {string} to
 */
async function renameWithRetry(from, to) {
  let delay = 10;
  for (let attempt = 1; ; attempt++) {
    try {
      await rename(from, to);
      return;
    } catch (error) {
      const code = /** @type {NodeJS.ErrnoException} */ (error).code ?? "";
      if (attempt >= 8 || !RETRYABLE_RENAME.has(code)) throw error;
      await new Promise((resolve) => setTimeout(resolve, delay));
      delay = Math.min(delay * 2, 250);
    }
  }
}

/**
 * @param {string} file
 * @param {string | Buffer} content
 */
function writeAtomic(file, content) {
  return withFileLock(file, async () => {
    await mkdir(path.dirname(file), { recursive: true });
    const tmp = `${file}.tmp-${process.pid}-${Math.random().toString(36).slice(2)}`;
    try {
      await writeFile(tmp, content);
      await renameWithRetry(tmp, file);
    } catch (error) {
      await rm(tmp, { force: true }).catch(() => undefined);
      throw error;
    }
  });
}

/**
 * @param {string} file
 * @returns {Promise<string | null>}
 */
function readText(file) {
  return withFileLock(file, async () => {
    try {
      return await readFile(file, "utf8");
    } catch (error) {
      if (/** @type {NodeJS.ErrnoException} */ (error).code === "ENOENT") return null;
      throw error;
    }
  });
}

/** policies.json exists but cannot be used; callers must not treat it as "no policies". */
export class PolicyFileError extends Error {}

export class DesignStore extends EventEmitter {
  /**
   * @param {{ root: string, scratchDir?: string }} options
   */
  constructor(options) {
    super();
    this.setMaxListeners(100);
    this.root = path.resolve(options.root);
    this.scratchDir = options.scratchDir ? path.resolve(options.scratchDir) : path.join(os.tmpdir(), "architect-copilot");
    /** @type {Map<string, { watcher: import("node:fs").FSWatcher, refs: number }>} */
    this.watchers = new Map();
  }

  get designsDir() {
    return path.join(this.root, DESIGNS_DIR);
  }

  /** @param {string} slug */
  designDir(slug) {
    return path.join(this.designsDir, assertSlug(slug));
  }

  /**
   * @param {string} slug
   * @param {string} name
   */
  artifactPath(slug, name) {
    if (!ARTIFACT_FILES.has(name)) throw new Error(`Unknown artifact ${name}`);
    return path.join(this.designDir(slug), name);
  }

  /**
   * Repository-relative path with forward slashes (for messages and links).
   * @param {string} absolute
   */
  relative(absolute) {
    return path.relative(this.root, absolute).split(path.sep).join("/");
  }

  /** @param {string} slug */
  async exists(slug) {
    return existsSync(this.artifactPath(slug, ARTIFACTS.model));
  }

  /** @param {string} slug @returns {Promise<any | null>} */
  async readModel(slug) {
    const text = await readText(this.artifactPath(slug, ARTIFACTS.model));
    if (text == null) return null;
    try {
      return JSON.parse(text);
    } catch (error) {
      throw new Error(`docs/architecture/${slug}/model.json is not valid JSON: ${/** @type {Error} */ (error).message}`);
    }
  }

  /**
   * @param {any} model
   * @param {{ kinds?: string[], origin?: string }} [meta]
   */
  async writeModel(model, meta = {}) {
    const slug = assertSlug(model.slug);
    await writeAtomic(this.artifactPath(slug, ARTIFACTS.model), `${JSON.stringify(model, null, 2)}\n`);
    this.emit("change", { slug, kinds: meta.kinds ?? ["model"], origin: meta.origin });
  }

  /**
   * @param {string} slug
   * @param {string} name
   */
  async readArtifact(slug, name) {
    return readText(this.artifactPath(slug, name));
  }

  /**
   * @param {string} slug
   * @param {string} name
   * @param {string | Buffer} content
   * @param {{ emit?: boolean, origin?: string }} [options]
   */
  async writeArtifact(slug, name, content, options = {}) {
    const file = this.artifactPath(slug, name);
    await writeAtomic(file, content);
    if (options.emit !== false) this.emit("change", { slug, kinds: [name], origin: options.origin });
    return file;
  }

  /** @param {string} slug */
  async artifactStatus(slug) {
    /** @type {Record<string, string | null>} */
    const out = {};
    for (const [key, name] of Object.entries(ARTIFACTS)) {
      const file = this.artifactPath(slug, name);
      out[key] = existsSync(file) ? this.relative(file) : null;
    }
    return out;
  }

  /** @returns {Promise<any[]>} Models of every design folder, newest first. */
  async list() {
    /** @type {import("node:fs").Dirent[]} */
    let entries = [];
    try {
      entries = await readdir(this.designsDir, { withFileTypes: true });
    } catch {
      return [];
    }
    const models = [];
    for (const entry of entries) {
      if (!entry.isDirectory() || !isValidSlug(entry.name)) continue;
      try {
        const model = await this.readModel(entry.name);
        if (model) models.push(model);
      } catch {
        // Ignore unreadable designs in listings.
      }
    }
    return models.sort((a, b) => String(b.updatedAt ?? "").localeCompare(String(a.updatedAt ?? "")));
  }

  /**
   * @param {string} repo
   * @param {number} number
   */
  async findByIssue(repo, number) {
    const models = await this.list();
    return (
      models.find(
        (m) => m.source?.type === "issue" && Number(m.source.number) === Number(number) && String(m.source.repo ?? "").toLowerCase() === repo.toLowerCase(),
      ) ?? null
    );
  }

  /**
   * Team governance policies. A missing file means no policies; an unreadable one (including an
   * empty file, which is not valid JSON) throws
   * PolicyFileError so assessments never silently skip the team's rules.
   */
  async readPolicies() {
    const result = await this.readPoliciesResult();
    if (result.error) throw new PolicyFileError(result.error);
    return result.policies;
  }

  /**
   * Like readPolicies, but reports an unreadable file as `error` (a fixed message without
   * exception details) instead of throwing.
   * @returns {Promise<{ policies: any[], error: string | null }>}
   */
  async readPoliciesResult() {
    const file = path.join(this.designsDir, POLICIES_FILE);
    const text = await readText(file);
    if (text === null) return { policies: [], error: null };
    const name = this.relative(file);
    let parsed;
    let valid = true;
    try {
      parsed = JSON.parse(text);
    } catch {
      valid = false;
    }
    if (!valid) return { policies: [], error: `${name} is not valid JSON. Fix or delete the file.` };
    const list = Array.isArray(parsed) ? parsed : parsed && typeof parsed === "object" && Array.isArray(parsed.policies) ? parsed.policies : null;
    if (!list) return { policies: [], error: `${name} must be a JSON array of policies or an object with a "policies" array. Fix or delete the file.` };
    return { policies: list, error: null };
  }

  /** @param {any[]} policies */
  async writePolicies(policies) {
    const file = path.join(this.designsDir, POLICIES_FILE);
    await writeAtomic(file, `${JSON.stringify({ policies }, null, 2)}\n`);
    this.emit("policies", { policies });
    return file;
  }

  /** @param {string} slug */
  versionsDir(slug) {
    return path.join(this.scratchDir, assertSlug(slug), "versions");
  }

  /**
   * @param {string} slug
   * @param {{ version: number, [key: string]: unknown }} snapshot
   */
  async saveVersion(slug, snapshot) {
    await writeAtomic(path.join(this.versionsDir(slug), `v${snapshot.version}.json`), JSON.stringify(snapshot));
  }

  /** @param {string} slug @returns {Promise<Array<{ version: number, by?: string, summary?: string[], createdAt?: string }>>} */
  async listVersions(slug) {
    let files = [];
    try {
      files = await readdir(this.versionsDir(slug));
    } catch {
      return [];
    }
    const out = [];
    for (const file of files) {
      const match = /^v(\d+)\.json$/.exec(file);
      if (!match) continue;
      try {
        const snap = JSON.parse((await readText(path.join(this.versionsDir(slug), file))) ?? "");
        out.push({ version: Number(match[1]), by: snap.by, summary: snap.summary, createdAt: snap.createdAt });
      } catch {
        // Skip corrupt snapshots.
      }
    }
    return out.sort((a, b) => b.version - a.version);
  }

  /**
   * @param {string} slug
   * @param {number} version
   */
  async readVersion(slug, version) {
    if (!Number.isInteger(version) || version < 0) return null;
    const text = await readText(path.join(this.versionsDir(slug), `v${version}.json`));
    return text ? JSON.parse(text) : null;
  }

  /**
   * Watch a design folder for files written outside the extension (e.g. design.md written by the
   * agent's file tools). Returns an unsubscribe function.
   * @param {string} slug
   */
  watchDesign(slug) {
    const existing = this.watchers.get(slug);
    if (existing) {
      existing.refs += 1;
      return () => this.unwatch(slug);
    }
    const dir = this.designDir(slug);
    if (!existsSync(dir) || !statSync(dir).isDirectory()) return () => undefined;
    /** @type {Set<string>} */
    const pending = new Set();
    /** @type {NodeJS.Timeout | undefined} */
    let timer;
    try {
      const watcher = watch(dir, (_event, filename) => {
        const name = filename ? String(filename) : "";
        if (!ARTIFACT_FILES.has(name) || name === ARTIFACTS.model) return;
        pending.add(name);
        clearTimeout(timer);
        timer = setTimeout(() => {
          const kinds = [...pending];
          pending.clear();
          this.emit("change", { slug, kinds, origin: "fs" });
        }, 300);
      });
      watcher.on("error", () => this.unwatch(slug, true));
      this.watchers.set(slug, { watcher, refs: 1 });
    } catch {
      return () => undefined;
    }
    return () => this.unwatch(slug);
  }

  /**
   * @param {string} slug
   * @param {boolean} [force]
   */
  unwatch(slug, force = false) {
    const entry = this.watchers.get(slug);
    if (!entry) return;
    entry.refs -= 1;
    if (force || entry.refs <= 0) {
      entry.watcher.close();
      this.watchers.delete(slug);
    }
  }

  close() {
    for (const entry of this.watchers.values()) entry.watcher.close();
    this.watchers.clear();
  }
}
