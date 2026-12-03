/** Library store – CRUD/search/bulk helpers for library_items per user */

import Database from "better-sqlite3";
import crypto from "crypto";
import { nowSql } from "../common/date";

export interface LibraryItem {
  id: string;
  created_at: string;
  updated_at: string;
  title: string;
  author: string;
  duration: number;
  bvid: string;
  link: string;
  summary: string;
  transcript: string;
  subtitle_count: number;
  category: string;
  tags: string[];
  notes: string;
  mode: string;
  pic: string;
  article: string;
  subtitle_segments?: SubtitleSegmentData[];
  chapters?: ChapterData[];
  snippet?: string;
  highlights?: string[];
}

export interface SubtitleSegmentData {
  from: number;
  to: number;
  content: string;
}

export interface ChapterData {
  from: number;
  to: number;
  title: string;
  detail?: string;
}

export interface TagInfo {
  name: string;
  count: number;
  color: string;
  description: string;
}

export interface Snippet {
  id: string;
  user_id: number;
  library_item_id: string;
  content: string;
  source_text: string;
  timestamp_sec: number | null;
  tags: string[];
  created_at: string;
  updated_at: string;
}

export function loadLibrary(db: Database.Database, userId: number): LibraryItem[] {
  const rows = db.prepare("SELECT * FROM library_items WHERE user_id = ? ORDER BY updated_at DESC").all(userId) as any[];
  return rows.map(rowToItem);
}

export interface LibraryQueryOptions {
  q?: string;
  category?: string;
  tag?: string;
  page?: number;
  pageSize?: number;
  sort?: string;
}

export interface LibraryQueryResult {
  items: LibraryItem[];
  total: number;
  page: number;
  pageSize: number;
  categories: string[];
  tags: string[];
}

// Heavy columns (transcript/article, plus the JSON blob of subtitle segments)
// are only needed by the detail endpoint and in-memory search. List reads skip
// them so a page of 20 items doesn't drag megabytes through SQLite + JSON.
const LEAN_LIST_COLUMNS =
  "id, created_at, updated_at, title, author, duration, bvid, link, summary, subtitle_count, category, tags, notes, mode, pic, chapters_json";

export function queryLibrary(db: Database.Database, userId: number, options: LibraryQueryOptions = {}): LibraryQueryResult {
  const page = Math.max(1, Number(options.page || 1));
  const pageSize = Math.min(100, Math.max(1, Number(options.pageSize || 20)));
  const q = String(options.q || "").trim();
  const category = String(options.category || "").trim();
  const tag = String(options.tag || "").trim().toLowerCase();
  const sort = String(options.sort || "updated_desc");

  // Facets come from light column reads, not full rows.
  const categories = (
    db.prepare("SELECT DISTINCT category FROM library_items WHERE user_id = ? AND category != '' ORDER BY category").all(userId) as Array<{ category: string }>
  ).map((r) => r.category);
  const tagRows = db.prepare("SELECT tags FROM library_items WHERE user_id = ?").all(userId) as Array<{ tags: string }>;
  const tags = [...new Set(tagRows.flatMap((r) => parseTags(r.tags || "[]")))];

  if (!q) {
    // Browse path: filter/sort/paginate in SQL instead of loading every row.
    const where: string[] = ["user_id = @userId"];
    const params: Record<string, unknown> = { userId };
    if (category) {
      where.push("category = @category");
      params.category = category;
    }
    if (tag) {
      // tags is a JSON array string; match the quoted tag case-insensitively.
      where.push("LOWER(tags) LIKE @tagLike ESCAPE '\\'");
      params.tagLike = `%"${escapeLike(tag)}"%`;
    }
    const whereSql = where.join(" AND ");
    const total = (db.prepare(`SELECT COUNT(*) AS c FROM library_items WHERE ${whereSql}`).get(params) as { c: number }).c;
    const rows = db
      .prepare(`SELECT ${LEAN_LIST_COLUMNS} FROM library_items WHERE ${whereSql} ORDER BY ${sortToOrderBy(sort)} LIMIT @limit OFFSET @offset`)
      .all({ ...params, limit: pageSize, offset: (page - 1) * pageSize }) as any[];
    return { items: rows.map(rowToItem), total, page, pageSize, categories, tags };
  }

  // Search path: FTS returns at most 500 candidate ids; hydrate only those
  // rows (lean columns) instead of loading every item's transcript/article.
  let filtered = searchViaFts(db, userId, q);
  if (filtered === null || !filtered.length) {
    // No FTS index, or a query the trigram tokenizer can't match (terms under
    // 3 chars): fall back to a SQL LIKE scan that still avoids full rows.
    const scan = searchBySubstring(db, userId, q, { category, tag, sort, page, pageSize });
    return { ...scan, categories, tags };
  }
  if (category) filtered = filtered.filter((i) => i.category === category);
  if (tag) filtered = filtered.filter((i) => (i.tags || []).some((t) => t.toLowerCase() === tag));
  filtered = [...filtered].sort((a, b) => {
    if (sort === "updated_asc") return String(a.updated_at || a.created_at).localeCompare(String(b.updated_at || b.created_at));
    if (sort === "title_asc") return a.title.localeCompare(b.title, "zh-Hans-CN");
    if (sort === "duration_desc") return (b.duration || 0) - (a.duration || 0);
    return 0; // preserve FTS bm25 order
  });
  const total = filtered.length;
  const start = (page - 1) * pageSize;
  return { items: filtered.slice(start, start + pageSize), total, page, pageSize, categories, tags };
}

function sortToOrderBy(sort: string): string {
  switch (sort) {
    case "updated_asc":
      return "updated_at ASC";
    case "title_asc":
      return "title COLLATE NOCASE ASC";
    case "duration_desc":
      return "duration DESC";
    default:
      return "updated_at DESC";
  }
}

function escapeLike(s: string): string {
  return s.replace(/[\\%_]/g, (c) => "\\" + c);
}

const FTS_CANDIDATE_LIMIT = 500;

/** FTS candidates hydrated with lean columns. null = FTS unusable. */
function searchViaFts(db: Database.Database, userId: number, q: string): LibraryItem[] | null {
  let rows: Array<{ id: string; snippet?: string }>;
  try {
    const ftsQuery = toFtsQuery(q);
    if (!ftsQuery) return null;
    rows = db.prepare(
      `SELECT id, snippet(library_items_fts, -1, '<mark>', '</mark>', '…', 18) AS snippet
       FROM library_items_fts
       WHERE user_id = ? AND library_items_fts MATCH ?
       ORDER BY bm25(library_items_fts)
       LIMIT ${FTS_CANDIDATE_LIMIT}`
    ).all(String(userId), ftsQuery) as Array<{ id: string; snippet?: string }>;
  } catch {
    return null;
  }
  if (!rows.length) return [];
  const byId = loadLeanItems(db, userId, rows.map((r) => r.id));
  const qLower = q.toLowerCase();
  return rows
    .map((row) => {
      const item = byId.get(row.id);
      if (!item) return null;
      // snippet(-1) auto-selects the column containing the hit, so transcript /
      // article matches stay highlighted without reading their full text here.
      const raw = row.snippet?.includes("<mark>") ? row.snippet : makeSnippet(item, qLower);
      return { ...item, snippet: cleanSnippet(raw), highlights: [q] };
    })
    .filter(Boolean) as LibraryItem[];
}

function loadLeanItems(db: Database.Database, userId: number, ids: string[]): Map<string, LibraryItem> {
  const byId = new Map<string, LibraryItem>();
  if (!ids.length) return byId;
  const rows = db
    .prepare(`SELECT ${LEAN_LIST_COLUMNS} FROM library_items WHERE user_id = ? AND id IN (${ids.map(() => "?").join(",")})`)
    .all(userId, ...ids) as any[];
  for (const row of rows) byId.set(row.id, rowToItem(row));
  return byId;
}

interface SubstringSearchOptions {
  category: string;
  tag: string;
  sort: string;
  page: number;
  pageSize: number;
}

/**
 * LIKE fallback for queries the trigram tokenizer cannot match (<3-char terms)
 * or when the FTS table is missing. One scan for the count, one for the page,
 * and heavy text only for the ≤pageSize rows that need snippets.
 */
function searchBySubstring(
  db: Database.Database,
  userId: number,
  q: string,
  opts: SubstringSearchOptions
): { items: LibraryItem[]; total: number; page: number; pageSize: number } {
  const where: string[] = [
    "user_id = @userId",
    `(LOWER(title) LIKE @like ESCAPE '\\' OR LOWER(author) LIKE @like ESCAPE '\\' OR LOWER(summary) LIKE @like ESCAPE '\\'
      OR LOWER(transcript) LIKE @like ESCAPE '\\' OR LOWER(article) LIKE @like ESCAPE '\\' OR LOWER(category) LIKE @like ESCAPE '\\'
      OR LOWER(notes) LIKE @like ESCAPE '\\' OR LOWER(tags) LIKE @like ESCAPE '\\')`,
  ];
  const params: Record<string, unknown> = { userId, like: `%${escapeLike(q.toLowerCase())}%` };
  if (opts.category) {
    where.push("category = @category");
    params.category = opts.category;
  }
  if (opts.tag) {
    where.push("LOWER(tags) LIKE @tagLike ESCAPE '\\'");
    params.tagLike = `%"${escapeLike(opts.tag)}"%`;
  }
  const whereSql = where.join(" AND ");
  const total = (db.prepare(`SELECT COUNT(*) AS c FROM library_items WHERE ${whereSql}`).get(params) as { c: number }).c;
  if (!total) return { items: [], total: 0, page: opts.page, pageSize: opts.pageSize };

  const rows = db
    .prepare(`SELECT ${LEAN_LIST_COLUMNS} FROM library_items WHERE ${whereSql} ORDER BY ${sortToOrderBy(opts.sort)} LIMIT @limit OFFSET @offset`)
    .all({ ...params, limit: opts.pageSize, offset: (opts.page - 1) * opts.pageSize }) as any[];
  const items = rows.map(rowToItem);
  if (items.length) {
    const heavyRows = db
      .prepare(`SELECT id, title, summary, article, transcript, notes FROM library_items WHERE user_id = ? AND id IN (${items.map(() => "?").join(",")})`)
      .all(userId, ...items.map((i) => i.id)) as any[];
    const heavyById = new Map(heavyRows.map((r) => [r.id, r]));
    const qLower = q.toLowerCase();
    for (const item of items) {
      item.snippet = makeSnippet({ ...item, ...heavyById.get(item.id) }, qLower);
      item.highlights = [q];
    }
  }
  return { items, total, page: opts.page, pageSize: opts.pageSize };
}

function toFtsQuery(q: string): string {
  // trigram tokenizer does substring matching natively for >=3-char terms, so
  // we quote each term (phrase) and OR them together instead of using prefix "*".
  return q
    .split(/\s+/)
    .map((part) => part.replace(/["'`*:\-^~()]/g, "").trim())
    .filter(Boolean)
    .map((part) => `"${part}"`)
    .join(" OR ");
}

function cleanSnippet(snippet: string): string {
  return snippet.replace(/\s+/g, " ").trim();
}

function itemMatches(item: LibraryItem, q: string): boolean {
  return [item.title, item.author, item.summary, item.transcript, item.article, item.category, item.notes, ...(item.tags || [])]
    .join("\n")
    .toLowerCase()
    .includes(q);
}

function makeSnippet(item: LibraryItem, q: string): string {
  const haystack = [item.summary, item.article, item.transcript, item.notes, item.title].filter(Boolean).join("\n").replace(/\s+/g, " ");
  const lower = haystack.toLowerCase();
  const idx = q ? lower.indexOf(q) : -1;
  if (idx < 0) return haystack.slice(0, 180);
  const start = Math.max(0, idx - 70);
  const end = Math.min(haystack.length, idx + q.length + 110);
  const before = (start > 0 ? "…" : "") + haystack.slice(start, idx);
  const hit = haystack.slice(idx, idx + q.length);
  const after = haystack.slice(idx + q.length, end) + (end < haystack.length ? "…" : "");
  return before + "<mark>" + hit + "</mark>" + after;
}

export function findLibraryItem(db: Database.Database, userId: number, id: string): LibraryItem | null {
  const row = db.prepare("SELECT * FROM library_items WHERE id = ? AND user_id = ?").get(id, userId) as any;
  if (!row) return null;
  const item = rowToItem(row);
  // Attach real subtitle segments only on the detail endpoint — the list stays lean.
  item.subtitle_segments = parseSubtitleSegments(row.subtitle_segments);
  return item;
}

export function findLibraryItemByBvid(db: Database.Database, userId: number, bvid: string): LibraryItem | null {
  const row = db.prepare("SELECT * FROM library_items WHERE bvid = ? AND user_id = ?").get(bvid, userId) as any;
  return row ? rowToItem(row) : null;
}

function serializeSegments(segs?: SubtitleSegmentData[] | string | null): string {
  if (segs == null) return "";
  if (typeof segs === "string") return segs;
  return JSON.stringify(Array.isArray(segs) ? segs : []);
}

function parseSubtitleSegments(raw: string | null | undefined): SubtitleSegmentData[] | undefined {
  if (!raw) return undefined;
  try {
    const arr = JSON.parse(raw);
    return Array.isArray(arr) ? (arr as SubtitleSegmentData[]) : undefined;
  } catch {
    return undefined;
  }
}

function serializeChapters(chapters?: ChapterData[] | null): string {
  if (!chapters?.length) return "";
  return JSON.stringify(chapters);
}

function parseChapters(raw: string | null | undefined): ChapterData[] | undefined {
  if (!raw) return undefined;
  try {
    const arr = JSON.parse(raw);
    return Array.isArray(arr) ? (arr as ChapterData[]) : undefined;
  } catch {
    return undefined;
  }
}

export function saveLibraryItem(db: Database.Database, userId: number, data: Partial<LibraryItem> & { id?: string }): LibraryItem {
  const now = nowSql();
  const id = data.id || crypto.randomUUID();
  const existing = db.prepare("SELECT * FROM library_items WHERE id = ? AND user_id = ?").get(id, userId) as any;
  const tags = normalizeTags(data.tags || (existing ? parseTags(existing.tags || "[]") : []));

  if (existing) {
    db.prepare(
      `UPDATE library_items SET
        updated_at = ?, title = ?, author = ?, duration = ?, bvid = ?, link = ?,
        summary = ?, transcript = ?, subtitle_count = ?, category = ?, tags = ?,
        notes = ?, mode = ?, pic = ?, subtitle_segments = ?, chapters_json = ?, article = ?
       WHERE id = ? AND user_id = ?`
    ).run(
      now,
      data.title ?? existing.title ?? "",
      data.author ?? existing.author ?? "",
      data.duration ?? existing.duration ?? 0,
      data.bvid ?? existing.bvid ?? "",
      data.link ?? existing.link ?? "",
      data.summary ?? existing.summary ?? "",
      data.transcript ?? existing.transcript ?? "",
      data.subtitle_count ?? existing.subtitle_count ?? 0,
      data.category ?? existing.category ?? "待整理",
      JSON.stringify(tags),
      data.notes ?? existing.notes ?? "",
      data.mode ?? existing.mode ?? "brief",
      data.pic ?? existing.pic ?? "",
      serializeSegments(data.subtitle_segments ?? existing.subtitle_segments),
      data.chapters !== undefined ? serializeChapters(data.chapters) : existing.chapters_json,
      data.article ?? existing.article ?? "",
      id,
      userId
    );
  } else {
    db.prepare(
      `INSERT INTO library_items
        (id, user_id, created_at, updated_at, title, author, duration, bvid, link,
         summary, transcript, subtitle_count, category, tags, notes, mode, pic, subtitle_segments, chapters_json, article)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
    ).run(
      id,
      userId,
      now,
      now,
      data.title || "",
      data.author || "",
      data.duration ?? 0,
      data.bvid || "",
      data.link || "",
      data.summary || "",
      data.transcript || "",
      data.subtitle_count ?? 0,
      data.category || "待整理",
      JSON.stringify(tags),
      data.notes || "",
      data.mode || "brief",
      data.pic || "",
      serializeSegments(data.subtitle_segments),
      serializeChapters(data.chapters),
      data.article || ""
    );
  }

  const item = findLibraryItem(db, userId, id)!;
  syncLibraryFtsItem(db, userId, item);
  return item;
}

/**
 * Update just a saved item's article text (used when the user (re)generates an
 * article). Unlike saveLibraryItem this touches only article + updated_at, so a
 * heavy article write can't clobber notes/tags/subtitles or re-index embeddings.
 */
export function updateLibraryArticle(db: Database.Database, userId: number, id: string, article: string): boolean {
  const info = db
    .prepare("UPDATE library_items SET article = ?, updated_at = ? WHERE id = ? AND user_id = ?")
    .run(String(article || "").trim(), nowSql(), id, userId);
  if (info.changes > 0) {
    // article is part of the FTS index, so keep the searchable copy in sync.
    const item = findLibraryItem(db, userId, id);
    if (item) syncLibraryFtsItem(db, userId, item);
  }
  return info.changes > 0;
}

export function deleteLibraryItem(db: Database.Database, userId: number, id: string): boolean {
  const info = db.prepare("DELETE FROM library_items WHERE id = ? AND user_id = ?").run(id, userId);
  if (info.changes > 0) deleteLibraryFtsItem(db, userId, id);
  return info.changes > 0;
}

export function reindexLibraryFts(db: Database.Database, userId: number): number {
  const items = loadLibrary(db, userId);
  try {
    db.prepare("DELETE FROM library_items_fts WHERE user_id = ?").run(String(userId));
    const tx = db.transaction((rows: LibraryItem[]) => rows.forEach((item) => syncLibraryFtsItem(db, userId, item)));
    tx(items);
  } catch {
    return 0;
  }
  return items.length;
}

export function syncLibraryFtsItem(db: Database.Database, userId: number, item: LibraryItem): void {
  try {
    db.prepare("DELETE FROM library_items_fts WHERE id = ? AND user_id = ?").run(item.id, String(userId));
    db.prepare(
      `INSERT INTO library_items_fts (id, user_id, title, author, summary, transcript, category, tags, notes, article)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
    ).run(item.id, String(userId), item.title || "", item.author || "", item.summary || "", item.transcript || "", item.category || "", (item.tags || []).join(" "), item.notes || "", item.article || "");
  } catch { /* FTS5 unavailable */ }
}

export function deleteLibraryFtsItem(db: Database.Database, userId: number, id: string): void {
  try { db.prepare("DELETE FROM library_items_fts WHERE id = ? AND user_id = ?").run(id, String(userId)); } catch { /* ignore */ }
}

export function listTags(db: Database.Database, userId: number): TagInfo[] {
  const counts = new Map<string, number>();
  // Only the tags column is needed to count; full rows (transcripts, articles)
  // would make this scale with library size.
  const rows = db.prepare("SELECT tags FROM library_items WHERE user_id = ?").all(userId) as Array<{ tags: string }>;
  for (const row of rows) {
    for (const tag of parseTags(row.tags || "[]")) counts.set(tag, (counts.get(tag) || 0) + 1);
  }
  const metaRows = db.prepare("SELECT tag_name, color, description FROM tag_metadata WHERE user_id = ?").all(userId) as any[];
  const meta = new Map(metaRows.map((r) => [r.tag_name, r]));
  return [...counts.entries()]
    .sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0], "zh-Hans-CN"))
    .map(([name, count]) => ({ name, count, color: meta.get(name)?.color || "#0ea5e9", description: meta.get(name)?.description || "" }));
}

export function updateTagMetadata(db: Database.Database, userId: number, tagName: string, color = "#0ea5e9", description = ""): void {
  const name = cleanTag(tagName);
  if (!name) return;
  db.prepare(
    `INSERT INTO tag_metadata (user_id, tag_name, color, description, updated_at)
     VALUES (?, ?, ?, ?, ?)
     ON CONFLICT(user_id, tag_name) DO UPDATE SET color = excluded.color, description = excluded.description, updated_at = excluded.updated_at`
  ).run(userId, name, color || "#0ea5e9", description || "", nowSql());
}

export function renameTag(db: Database.Database, userId: number, from: string, to: string): number {
  const fromTag = cleanTag(from).toLowerCase();
  const toTag = cleanTag(to);
  if (!fromTag || !toTag) return 0;
  return mutateItemTags(db, userId, (tags) => {
    if (!tags.some((t) => t.toLowerCase() === fromTag)) return null;
    return tags.map((t) => (t.toLowerCase() === fromTag ? toTag : t));
  });
}

export function mergeTags(db: Database.Database, userId: number, from: string, to: string): number {
  return renameTag(db, userId, from, to);
}

export function deleteTag(db: Database.Database, userId: number, tag: string): number {
  const target = cleanTag(tag).toLowerCase();
  if (!target) return 0;
  return mutateItemTags(db, userId, (tags) => {
    if (!tags.some((t) => t.toLowerCase() === target)) return null;
    return tags.filter((t) => t.toLowerCase() !== target);
  });
}

export function bulkAddTags(db: Database.Database, userId: number, ids: string[], tags: string[]): number {
  const add = normalizeTags(tags);
  if (!add.length) return 0;
  return mutateSelectedItems(db, userId, ids, (item) => ({ tags: normalizeTags([...item.tags, ...add]) }));
}

export function bulkRemoveTags(db: Database.Database, userId: number, ids: string[], tags: string[]): number {
  const remove = new Set(normalizeTags(tags).map((t) => t.toLowerCase()));
  if (!remove.size) return 0;
  return mutateSelectedItems(db, userId, ids, (item) => ({ tags: item.tags.filter((t) => !remove.has(t.toLowerCase())) }));
}

export function bulkSetCategory(db: Database.Database, userId: number, ids: string[], category: string): number {
  const cat = String(category || "待整理").trim() || "待整理";
  return mutateSelectedItems(db, userId, ids, () => ({ category: cat }));
}

export function bulkDeleteItems(db: Database.Database, userId: number, ids: string[]): number {
  const cleanIds = safeIds(ids);
  if (!cleanIds.length) return 0;
  const tx = db.transaction((values: string[]) => {
    let changes = 0;
    for (const id of values) {
      changes += db.prepare("DELETE FROM library_items WHERE id = ? AND user_id = ?").run(id, userId).changes;
      deleteLibraryFtsItem(db, userId, id);
    }
    return changes;
  });
  return tx(cleanIds) as number;
}

/**
 * Tag-only bulk rewrite: reads id+tags (not full rows), updates the tags column
 * and the FTS tags column in place, instead of re-saving every item.
 */
function mutateItemTags(db: Database.Database, userId: number, mutate: (tags: string[]) => string[] | null): number {
  const rows = db.prepare("SELECT id, tags FROM library_items WHERE user_id = ?").all(userId) as Array<{ id: string; tags: string }>;
  const now = nowSql();
  const update = db.prepare("UPDATE library_items SET tags = ?, updated_at = ? WHERE id = ? AND user_id = ?");
  let changed = 0;
  const tx = db.transaction(() => {
    for (const row of rows) {
      const next = mutate(parseTags(row.tags || "[]"));
      if (!next) continue;
      const tags = normalizeTags(next);
      if (update.run(JSON.stringify(tags), now, row.id, userId).changes === 0) continue;
      if (!syncLibraryFtsTags(db, userId, row.id, tags)) {
        // FTS row was missing; repair it with a full re-index of this item.
        const item = findLibraryItem(db, userId, row.id);
        if (item) syncLibraryFtsItem(db, userId, item);
      }
      changed += 1;
    }
  });
  tx();
  return changed;
}

function syncLibraryFtsTags(db: Database.Database, userId: number, id: string, tags: string[]): boolean {
  try {
    return db.prepare("UPDATE library_items_fts SET tags = ? WHERE id = ? AND user_id = ?").run(tags.join(" "), id, String(userId)).changes > 0;
  } catch {
    return false;
  }
}

function mutateSelectedItems(db: Database.Database, userId: number, ids: string[], mutate: (item: LibraryItem) => Partial<LibraryItem> | null): number {
  const cleanIds = safeIds(ids);
  if (!cleanIds.length) return 0;
  let changed = 0;
  const tx = db.transaction(() => {
    for (const id of cleanIds) {
      const item = findLibraryItem(db, userId, id);
      if (!item) continue;
      const patch = mutate(item);
      if (!patch) continue;
      saveLibraryItem(db, userId, { ...item, ...patch, id });
      changed += 1;
    }
  });
  tx();
  return changed;
}

export function listSnippets(db: Database.Database, userId: number, libraryItemId?: string): Snippet[] {
  const rows = libraryItemId
    ? db.prepare("SELECT * FROM snippets WHERE user_id = ? AND library_item_id = ? ORDER BY updated_at DESC").all(userId, libraryItemId)
    : db.prepare("SELECT * FROM snippets WHERE user_id = ? ORDER BY updated_at DESC").all(userId);
  return (rows as any[]).map(rowToSnippet);
}

export function createSnippet(db: Database.Database, userId: number, data: Partial<Snippet>): Snippet {
  const id = data.id || crypto.randomUUID();
  const now = nowSql();
  db.prepare(
    `INSERT INTO snippets (id, user_id, library_item_id, content, source_text, timestamp_sec, tags, created_at, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`
  ).run(id, userId, data.library_item_id || "", data.content || "", data.source_text || "", data.timestamp_sec ?? null, JSON.stringify(normalizeTags(data.tags || [])), now, now);
  return listSnippets(db, userId).find((s) => s.id === id)!;
}

export function updateSnippet(db: Database.Database, userId: number, id: string, data: Partial<Snippet>): Snippet | null {
  const existing = db.prepare("SELECT * FROM snippets WHERE id = ? AND user_id = ?").get(id, userId) as any;
  if (!existing) return null;
  db.prepare(
    `UPDATE snippets SET content = ?, source_text = ?, timestamp_sec = ?, tags = ?, updated_at = ? WHERE id = ? AND user_id = ?`
  ).run(
    data.content ?? existing.content ?? "",
    data.source_text ?? existing.source_text ?? "",
    data.timestamp_sec ?? existing.timestamp_sec ?? null,
    JSON.stringify(normalizeTags(data.tags || parseTags(existing.tags || "[]"))),
    nowSql(),
    id,
    userId
  );
  return rowToSnippet(db.prepare("SELECT * FROM snippets WHERE id = ? AND user_id = ?").get(id, userId));
}

export function deleteSnippet(db: Database.Database, userId: number, id: string): boolean {
  return db.prepare("DELETE FROM snippets WHERE id = ? AND user_id = ?").run(id, userId).changes > 0;
}

function rowToItem(row: any): LibraryItem {
  return {
    id: row.id,
    created_at: row.created_at,
    updated_at: row.updated_at,
    title: row.title,
    author: row.author,
    duration: row.duration,
    bvid: row.bvid,
    link: row.link,
    summary: row.summary,
    transcript: row.transcript || "",
    subtitle_count: row.subtitle_count,
    category: row.category,
    tags: parseTags(row.tags),
    notes: row.notes,
    mode: row.mode,
    pic: row.pic || "",
    article: row.article || "",
    chapters: parseChapters(row.chapters_json),
  };
}

function rowToSnippet(row: any): Snippet {
  return {
    id: row.id,
    user_id: row.user_id,
    library_item_id: row.library_item_id,
    content: row.content,
    source_text: row.source_text,
    timestamp_sec: row.timestamp_sec ?? null,
    tags: parseTags(row.tags || "[]"),
    created_at: row.created_at,
    updated_at: row.updated_at,
  };
}

function parseTags(raw: string): string[] {
  try {
    const parsed = JSON.parse(raw);
    if (Array.isArray(parsed)) return normalizeTags(parsed);
  } catch { /* fallback */ }
  return normalizeTags(String(raw || "").split(/[,，\s#]+/));
}

function normalizeTags(tags: unknown[]): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const tag of tags) {
    const cleaned = cleanTag(String(tag || ""));
    if (!cleaned) continue;
    const key = cleaned.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(cleaned);
  }
  return out.slice(0, 30);
}

function cleanTag(tag: string): string {
  return tag.trim().replace(/^#+/, "").replace(/[\r\n\t]/g, " ").replace(/\s+/g, " ").slice(0, 32);
}

function safeIds(ids: string[]): string[] {
  return [...new Set((Array.isArray(ids) ? ids : []).map(String).map((s) => s.trim()).filter(Boolean))].slice(0, 100);
}

export interface AskCitation {
  index: number;
  itemId: string;
  title: string;
  bvid: string;
  link: string;
  time: number;
  text: string;
}

function chunkText(text: string, size = 200): string[] {
  const out: string[] = [];
  const clean = String(text || "").trim();
  for (let i = 0; i < clean.length; i += size) {
    out.push(clean.slice(i, i + size));
  }
  return out;
}

/**
 * Search the whole library for segments relevant to a natural-language question.
 * Used by the "ask your knowledge base" endpoint (RAG). Returns top-matching
 * segments with video + timestamp so answers can cite where they came from.
 */
export function searchLibraryForAsk(db: Database.Database, userId: number, question: string, limit = 6): AskCitation[] {
  const qWords = question
    .toLowerCase()
    .split(/[^\p{L}\p{N}]+/u)
    .filter((w) => w.length > 0);

  // 1. Candidate items via FTS (trigram), fall back to a substring scan.
  let ids: string[] = [];
  try {
    const ftsQuery = toFtsQuery(question);
    if (ftsQuery) {
      ids = (db.prepare("SELECT id FROM library_items_fts WHERE user_id = ? AND library_items_fts MATCH ? LIMIT 40").all(String(userId), ftsQuery) as Array<{ id: string }>).map((r) => r.id);
    }
  } catch {
    ids = [];
  }
  if (!ids.length) {
    ids = loadLibrary(db, userId)
      .filter((i) => itemMatches(i, question.toLowerCase()))
      .map((i) => i.id)
      .slice(0, 20);
  }

  // 2. Score segments by keyword overlap.
  type Scored = { itemId: string; title: string; bvid: string; link: string; time: number; text: string; score: number };
  const hits: Scored[] = [];
  for (const id of ids) {
    const row = db.prepare("SELECT id, title, bvid, link, subtitle_segments, transcript FROM library_items WHERE id = ? AND user_id = ?").get(id, userId) as any;
    if (!row) continue;
    const segs = parseSubtitleSegments(row.subtitle_segments);
    if (segs && segs.length) {
      for (const s of segs) {
        const text = String(s.content || "").trim();
        if (!text) continue;
        const lower = text.toLowerCase();
        const score = qWords.reduce((n, w) => n + (lower.includes(w) ? 1 : 0), 0);
        if (score > 0) hits.push({ itemId: row.id, title: row.title || "", bvid: row.bvid || "", link: row.link || "", time: Math.max(0, Number(s.from) || 0), text: text.slice(0, 200), score });
      }
    } else if (row.transcript) {
      for (const chunk of chunkText(row.transcript)) {
        const lower = chunk.toLowerCase();
        const score = qWords.reduce((n, w) => n + (lower.includes(w) ? 1 : 0), 0);
        if (score > 0) hits.push({ itemId: row.id, title: row.title || "", bvid: row.bvid || "", link: row.link || "", time: 0, text: chunk.slice(0, 200), score });
      }
    }
  }

  // 3. Dedupe by item+time, sort by score, cap.
  hits.sort((a, b) => b.score - a.score || a.time - b.time);
  const seen = new Set<string>();
  const out: AskCitation[] = [];
  for (const h of hits) {
    const key = h.itemId + ":" + h.time;
    if (seen.has(key)) continue;
    seen.add(key);
    out.push({ index: out.length + 1, itemId: h.itemId, title: h.title, bvid: h.bvid, link: h.link, time: h.time, text: h.text });
    if (out.length >= limit) break;
  }
  return out;
}
