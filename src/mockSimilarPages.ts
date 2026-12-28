/** Browser-mock similar pages: the TypeScript stand-in for the native
 *  `similar_pages` command, over the mock graph's small fixture sets. The
 *  native implementation (`crates/tine-graph-features/src/similar.rs`) is the
 *  source of truth for thresholds and relations; this mirror keeps the browser
 *  preview and screenshot harness showing the same four groups. */
import type { BlockDto, PageInventory, PageKind, PageRead, SimilarPage, SimilarPages } from "./types";

const MIN_CONTENT_CHARS = 8;
const NEAR_THRESHOLD = 0.6;
const TOPIC_THRESHOLD = 0.3;
const TOPIC_MIN_SHARED_TERMS = 2;
const NAME_THRESHOLD = 0.72;
const MAX_NAME = 8;
const MAX_NEAR = 8;
const MAX_TOPIC = 5;
const MAX_TERMS = 96;

const STOP = new Set((
  "an and are as at be been but by can could did do does for from had has have he her his how if in into is it its " +
  "me my no not of on or our she so that the their them then there these they this to was we were what when where " +
  "which who will with would you your"
).split(" "));
const CJK_STOP = new Set([
  "我们", "这个", "那个", "一个", "可以", "没有", "就是", "如果", "因为", "所以", "但是", "然后", "还是", "以及",
  "或者", "不是", "这些", "那些", "什么", "怎么", "如何", "已经",
]);

interface Profile {
  name: string;
  kind: PageKind;
  key: string;
  body: string;
  bodyChars: number;
  blocks: Map<string, number>;
  blockChars: number;
  termCounts: [string, number][];
  vector: Map<string, number>;
}

function normalize(text: string): string {
  return text.toLowerCase().replace(/\s+/g, " ").trim();
}

interface NameProfile {
  name: string;
  kind: PageKind;
  key: string;
  core: string[];
  substantive: boolean;
}

function trimNameSeparators(text: string): string {
  return text.replace(/[\s\-_\u2014\u2013\u00b7~:\uff1a]+$/u, "");
}

function stripOneCopySuffix(text: string): string | null {
  const conflictParen = text.match(/^(.*?)\s*[（(][^（）()]*(?:冲突|副本|conflict|copy)[^（）()]*[）)]$/i);
  if (conflictParen) {
    const head = trimNameSeparators(conflictParen[1]);
    if (head) return head;
  }
  const plainConflict = text.lastIndexOf(" 冲突副本");
  if (plainConflict > 0) {
    const head = trimNameSeparators(text.slice(0, plainConflict));
    if (head) return head;
  }
  const counter = text.match(/^(.*?)\s*[（(]\s*(\d{1,3})\s*[）)]$/);
  if (counter) {
    const head = trimNameSeparators(counter[1]);
    if (head && /\p{L}/u.test(head)) return head;
  }
  const digit = text.match(/^(.*?[\s\-_#])(\d{1,3})$/);
  if (digit) {
    const head = trimNameSeparators(digit[1]);
    if (head && /\p{L}/u.test(head)) return head;
  }
  for (const marker of [" copy", "-copy", "_copy", " 副本", "-副本", "_副本", "副本"]) {
    if (text.endsWith(marker)) {
      const head = trimNameSeparators(text.slice(0, -marker.length));
      if (head && /\p{L}/u.test(head)) return head;
    }
  }
  return null;
}

function normalizeNameCore(name: string): string {
  let core = normalize(name);
  for (let i = 0; i < 16; i++) {
    const next = stripOneCopySuffix(core);
    if (next === null) break;
    core = next;
  }
  return core.trim();
}

function nameProfileOf(name: string, kind: PageKind): NameProfile {
  const core = normalizeNameCore(name);
  const corePoints = Array.from(core);
  return {
    name, kind, key: name.trim().toLowerCase(), core: corePoints,
    substantive: corePoints.filter((ch) => /\p{L}/u.test(ch)).length >= 2,
  };
}

function containsChars(longer: string[], shorter: string[]): boolean {
  if (shorter.length === 0 || shorter.length > longer.length) return false;
  for (let i = 0; i + shorter.length <= longer.length; i++) {
    let same = true;
    for (let j = 0; j < shorter.length; j++) {
      if (longer[i + j] !== shorter[j]) { same = false; break; }
    }
    if (same) return true;
  }
  return false;
}

function levenshteinChars(a: string[], b: string[]): number {
  let previous = Array.from({ length: b.length + 1 }, (_, i) => i);
  let current = new Array<number>(b.length + 1).fill(0);
  for (let i = 0; i < a.length; i++) {
    current[0] = i + 1;
    for (let j = 0; j < b.length; j++) {
      const substitution = previous[j] + (a[i] === b[j] ? 0 : 1);
      current[j + 1] = Math.min(previous[j + 1] + 1, current[j] + 1, substitution);
    }
    [previous, current] = [current, previous];
  }
  return previous[b.length];
}

function bigramDice(a: string[], b: string[]): number {
  if (a.length < 2 || b.length < 2) return 0;
  const left = new Map<string, number>();
  for (let i = 0; i + 1 < a.length; i++) {
    const key = `${a[i]}\0${a[i + 1]}`;
    left.set(key, (left.get(key) ?? 0) + 1);
  }
  let shared = 0;
  for (let i = 0; i + 1 < b.length; i++) {
    const key = `${b[i]}\0${b[i + 1]}`;
    const count = left.get(key) ?? 0;
    if (count > 0) {
      left.set(key, count - 1);
      shared += 1;
    }
  }
  return (2 * shared) / ((a.length - 1) + (b.length - 1));
}

function nameSimilarity(a: string[], b: string[]): number | null {
  if (a.length === 0 || b.length === 0) return null;
  if (a.length === b.length && a.every((ch, i) => ch === b[i])) return 1;
  const [shorter, longer] = a.length <= b.length ? [a, b] : [b, a];
  const ratio = shorter.length / longer.length;
  if (shorter.length >= 2 && containsChars(longer, shorter) && ratio >= 0.5) {
    return Math.min(0.95, 0.75 + 0.25 * ratio);
  }
  if (ratio < NAME_THRESHOLD) return null;
  const edit = 1 - levenshteinChars(a, b) / longer.length;
  const score = Math.max(edit, bigramDice(a, b));
  return score >= NAME_THRESHOLD ? score : null;
}

function chars(text: string): number {
  return Array.from(text).length;
}

function collectBlocks(blocks: BlockDto[], out: string[]): void {
  for (const block of blocks) {
    const text = normalize(block.raw);
    if (text) out.push(text);
    collectBlocks(block.children ?? [], out);
  }
}

function tokenize(text: string): string[] {
  const tokens: string[] = [];
  for (const word of text.match(/[a-z0-9]+/g) ?? []) {
    if (word.length >= 2 && !STOP.has(word)) tokens.push(word);
  }
  const cjk = text.match(/[\u3040-\u30ff\u3400-\u4dbf\u4e00-\u9fff\uf900-\ufaff]+/g) ?? [];
  for (const run of cjk) {
    const points = Array.from(run);
    if (points.length === 1) {
      if (!CJK_STOP.has(points[0])) tokens.push(points[0]);
    } else {
      for (let i = 0; i + 1 < points.length; i++) {
        const pair = points[i] + points[i + 1];
        if (!CJK_STOP.has(pair)) tokens.push(pair);
      }
    }
  }
  return tokens;
}

function profileOf(name: string, kind: PageKind, read: PageRead, ignoreBlank: boolean): Profile | null {
  const blocksText: string[] = [];
  collectBlocks(read.blocks ?? [], blocksText);
  const blank = blocksText.length === 0;
  if (blank && ignoreBlank) return null;
  const body = blocksText.join("\n");
  const bodyChars = chars(body);
  if (!blank && bodyChars < MIN_CONTENT_CHARS) return null;
  const blocks = new Map<string, number>();
  for (const text of blocksText) if (!blocks.has(text)) blocks.set(text, chars(text));
  let blockChars = 0;
  for (const len of blocks.values()) blockChars += len;
  const tokens = tokenize(body);
  const counts = new Map<string, number>();
  for (const token of tokens) counts.set(token, (counts.get(token) ?? 0) + 1);
  const termCounts = [...counts.entries()]
    .sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))
    .slice(0, MAX_TERMS);
  return {
    name, kind, key: name.trim().toLowerCase(), body, bodyChars, blocks, blockChars, termCounts,
    vector: new Map(),
  };
}

function nearScore(a: Profile, b: Profile): number {
  const [small, large] = a.blocks.size <= b.blocks.size ? [a.blocks, b.blocks] : [b.blocks, a.blocks];
  let common = 0;
  for (const [text, len] of small) if (large.has(text)) common += len;
  const total = a.blockChars + b.blockChars;
  return total > 0 ? (2 * common) / total : 0;
}

function cosine(a: Map<string, number>, b: Map<string, number>): [number, number] {
  let dot = 0, shared = 0;
  const [small, large] = a.size <= b.size ? [a, b] : [b, a];
  for (const [term, weight] of small) {
    const other = large.get(term);
    if (other === undefined) continue;
    dot += weight * other;
    shared += 1;
  }
  return [dot, shared];
}

/** Build the answer for `name` from the mock graph's inventory + page reads. */
export async function mockSimilarPages(
  reads: { pageInventory(): Promise<PageInventory>; getPage(name: string, kind: PageKind): Promise<PageRead | null> },
  name: string,
  ignoreBlank = true,
): Promise<SimilarPages> {
  const inventory = await reads.pageInventory();
  const profiles: Profile[] = [];
  const nameProfiles: NameProfile[] = [];
  for (const entry of inventory.entries) {
    if (entry.target.kind !== "existing" || entry.namespace_parent || entry.namespace_excluded) continue;
    const kind: PageKind = entry.is_journal ? "journal" : "page";
    nameProfiles.push(nameProfileOf(entry.name, kind));
    const read = await reads.getPage(entry.name, kind);
    if (!read) continue;
    const profile = profileOf(entry.name, kind, read, ignoreBlank);
    if (profile) profiles.push(profile);
  }
  const documentFrequency = new Map<string, number>();
  const pageCount = profiles.length as number;
  for (const profile of profiles) {
    for (const [term] of profile.termCounts) documentFrequency.set(term, (documentFrequency.get(term) ?? 0) + 1);
  }
  for (const profile of profiles) {
    let norm = 0;
    const weighted: [string, number][] = profile.termCounts.map(([term, tf]) => {
      const df = documentFrequency.get(term) ?? 0;
      const weight = (1 + Math.log(tf)) * (Math.log((pageCount + 1) / (df + 1)) + 1);
      norm += weight * weight;
      return [term, weight];
    });
    const divisor = Math.sqrt(norm) || 1;
    for (const [term, weight] of weighted) profile.vector.set(term, weight / divisor);
  }

  const key = name.trim().toLowerCase();
  const targets = profiles.filter((profile) => profile.key === key);
  const nameTargets = nameProfiles.filter((profile) => profile.key === key);
  if (targets.length === 0 && nameTargets.length === 0) return { name, items: [] };

  const near: { rank: number; score: number; profile: Profile }[] = [];
  const topic: { score: number; profile: Profile }[] = [];
  for (const candidate of profiles) {
    if (candidate.key === key) continue;
    let best: { rank: number; score: number; relation: "exact" | "near" | "topic" } | null = null;
    for (const target of targets) {
      let found: { rank: number; score: number; relation: "exact" | "near" | "topic" } | null = null;
      if (candidate.body === target.body) found = { rank: 0, score: 1, relation: "exact" };
      else {
        const near = nearScore(target, candidate);
        if (near >= NEAR_THRESHOLD) found = { rank: 1, score: near, relation: "near" };
        else {
          const [cos, shared] = cosine(target.vector, candidate.vector);
          if (shared >= TOPIC_MIN_SHARED_TERMS && cos >= TOPIC_THRESHOLD) {
            found = { rank: 2, score: cos, relation: "topic" };
          }
        }
      }
      if (found && (!best || found.rank < best.rank || (found.rank === best.rank && found.score > best.score))) {
        best = found;
      }
    }
    if (!best) continue;
    if (best.rank <= 1) near.push({ rank: best.rank, score: best.score, profile: candidate });
    else topic.push({ score: best.score, profile: candidate });
  }
  near.sort((a, b) => a.rank - b.rank || b.score - a.score || a.profile.name.localeCompare(b.profile.name));
  topic.sort((a, b) => b.score - a.score || a.profile.name.localeCompare(b.profile.name));

  const items: SimilarPage[] = [];
  const seen = new Set<string>();
  for (const entry of near.slice(0, MAX_NEAR)) {
    const id = `${entry.profile.name}\0${entry.profile.kind}`;
    if (seen.has(id)) continue;
    seen.add(id);
    items.push({
      name: entry.profile.name, kind: entry.profile.kind,
      relation: entry.rank === 0 ? "exact" : "near",
      score: Math.round(entry.score * 1000) / 1000,
    });
  }
  for (const entry of topic) {
    if (items.length >= MAX_NEAR + MAX_TOPIC) break;
    const id = `${entry.profile.name}\0${entry.profile.kind}`;
    if (seen.has(id)) continue;
    seen.add(id);
    items.push({
      name: entry.profile.name, kind: entry.profile.kind, relation: "topic",
      score: Math.round(entry.score * 1000) / 1000,
    });
  }
  if (nameTargets.some((target) => target.substantive)) {
    const targetCore = nameTargets[0].core;
    const matches: { score: number; profile: NameProfile }[] = [];
    for (const candidate of nameProfiles) {
      if (candidate.key === key || !candidate.substantive) continue;
      const id = `${candidate.name}\0${candidate.kind}`;
      if (seen.has(id)) continue;
      const score = nameSimilarity(targetCore, candidate.core);
      if (score !== null) matches.push({ score, profile: candidate });
    }
    matches.sort((a, b) =>
      b.score - a.score
      || a.profile.name.localeCompare(b.profile.name)
      || a.profile.kind.localeCompare(b.profile.kind));
    for (const match of matches.slice(0, MAX_NAME)) {
      const id = `${match.profile.name}\0${match.profile.kind}`;
      if (seen.has(id)) continue;
      seen.add(id);
      items.push({
        name: match.profile.name, kind: match.profile.kind, relation: "name",
        score: Math.round(match.score * 1000) / 1000,
      });
    }
  }
  return { name, items };
}