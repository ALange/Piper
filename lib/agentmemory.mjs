/**
 * Agent memory: durable notes a chat writes, reads and searches through its bridge socket, never
 * through the container's own filesystem (that is what keeps writing and reading safe without needing
 * a throwaway container the way profile/workspace files do — the gateway itself owns the data and is
 * the only thing that ever touches it).
 *
 * The scope a chat's memory lives under is the same scope id everything else uses (lib/agents.mjs): a
 * key's own id for its main endpoint, an agent's own scope id (or, when the agent was made with memory
 * "shared", its key's id instead) for a named agent. Because every chat of the same key, or the same
 * agent, already resolves to the same scope id, "shared across its own chats" needs no extra code —
 * the one real choice is whether a named agent's memory also folds into its key's.
 *
 * Searching (`lookup`) matches names and content by word (FTS5, falling back to a plain substring
 * scan on a build without it) by default. Once EMBEDDING_API_KEY is set, it also ranks by meaning,
 * reusing the exact same shared endpoint and the brute-force cosine-scan approach lib/notebooks.mjs's
 * own Q&A already uses — a memory is at most MEMORY_MAX_ENTRIES notes, smaller than most notebooks, so
 * the same approach is more than fast enough here too. This is deliberately not gated on
 * NOTEBOOK_ENABLED or named after that feature: embeddings are shared, operator-configured
 * infrastructure, not something memory borrows from Notebooks specifically, and memory keeps working
 * this way even with Notebooks (an experimental feature) switched off entirely. A word/substring hit
 * is never outranked by a semantic one: literal search is the floor this can only add to, never take
 * away from, and nothing changes at all for an operator who has not set that key. A note's embedding
 * is computed lazily, batched, the first time a search needs it and finds it missing (a new note, or
 * an edited one — `write` clears the old vector on every edit so a stale one is never scored) — not
 * on every write, so writing a note never waits on an API call.
 */
import { config, db, FTS5_AVAILABLE, ftsQuery } from "./settings.mjs";
import { AGENT_SEP, memoryScopeOf } from "./agents.mjs";
import { cosine, embedTexts, fromBlob, toBlob } from "./notebooks.mjs";

const PREVIEW_CHARS = 160;
// Not user-tunable: an operator has no real basis to pick this, and it only ever affects whether a
// semantic-only match (no literal overlap at all) is worth surfacing -- a literal hit is always kept
// regardless, so getting it slightly wrong costs relevance, never correctness.
const SEMANTIC_THRESHOLD = 0.25;

let embedFn = embedTexts;
/** Replace what computes embeddings (tests, so no real API call runs); no argument restores the real one. */
export const setMemoryEmbedder = (fn) => void (embedFn = fn ?? embedTexts);

/** Whether semantic search is worth attempting at all -- the same condition embedTexts itself uses to
 * decide whether to send an Authorization header, so this never fires a call that would just fail for
 * lack of one. A key-less self-hosted embeddings endpoint needs some value here too, even a placeholder,
 * to opt in -- simpler and cheaper than guessing wrong on every single lookup otherwise. */
function embeddingsConfigured() {
	return Boolean(String(config.EMBEDDING_API_KEY ?? "").trim());
}

/** The query's own vector, or null for "not configured" or "that call just failed" -- either way,
 * lookup falls back to plain substring search, never refuses the search itself over this. */
async function embedQuery(text) {
	if (!embeddingsConfigured()) return null;
	try {
		const [vec] = await embedFn([text]);
		return vec?.length ? vec : null;
	} catch {
		return null;
	}
}

/** Embed every note of `scope` still missing a vector, one batched call covering all of them (a new
 * note, an edited one, or every note the first time this ever runs for an older memory). Best effort:
 * a failed call here is retried on the next lookup, same tolerance lib/notebooks.mjs's own embedSource
 * has for a source that fails to embed -- the notes themselves are already written either way. */
async function backfillEmbeddings(scope) {
	const missing = db.prepare("SELECT id, name, value FROM memory_entries WHERE scope = ? AND embedding IS NULL").all(scope);
	if (!missing.length) return;
	let vectors;
	try {
		vectors = await embedFn(missing.map((m) => `${m.name}\n${m.value}`));
	} catch {
		return;
	}
	const update = db.prepare("UPDATE memory_entries SET embedding = ? WHERE id = ?");
	missing.forEach((m, i) => {
		if (vectors[i]?.length) update.run(toBlob(vectors[i]), m.id);
	});
}

const toNote = (r) => ({ name: r.name, preview: r.value.length > PREVIEW_CHARS ? `${r.value.slice(0, PREVIEW_CHARS)}…` : r.value, updatedAt: Number(r.updated_at) });

/** Whether this chat may use memory at all, now. */
export function mayRemember(record) {
	return Boolean(config.AGENT_MEMORY_ENABLED) && Boolean(record?.scopeId ?? record?.keyId);
}

/** The scope this chat's memory resolves to: its key's, or its agent's own or shared. */
export function memoryScopeFor(record) {
	const scopeId = record?.scopeId ?? record?.keyId ?? null;
	return scopeId ? memoryScopeOf(scopeId) : null;
}

/**
 * What the bridge hands to a chat's socket: `{write, read, lookup}`, bound to this chat's scope so a
 * tool call can never name another key's or agent's memory. Errors carry a message for the calling
 * agent to read, the same convention as lib/agentschedule.mjs and lib/delegate.mjs.
 */
export function memoryFor(record) {
	const scope = memoryScopeFor(record);
	const require = () => {
		if (!mayRemember(record) || !scope) throw new Error("this chat may not use memory");
	};
	return {
		write({ name, value } = {}) {
			require();
			const key = String(name ?? "").trim();
			if (!key) throw new Error("name a note to remember");
			const nameCap = Number(config.MEMORY_MAX_NAME_BYTES ?? 100);
			if (Buffer.byteLength(key) > nameCap) throw new Error(`that name is over the ${nameCap}-byte limit (MEMORY_MAX_NAME_BYTES)`);
			const text = String(value ?? "");
			if (!text.trim()) throw new Error("there is nothing to remember: the value is empty");
			const valueCap = Number(config.MEMORY_MAX_VALUE_BYTES ?? 4000);
			if (Buffer.byteLength(text) > valueCap) throw new Error(`that note is over the ${valueCap}-byte limit (MEMORY_MAX_VALUE_BYTES)`);
			const existing = db.prepare("SELECT id FROM memory_entries WHERE scope = ? AND name = ?").get(scope, key);
			if (!existing) {
				const cap = Number(config.MEMORY_MAX_ENTRIES ?? 200);
				const count = Number(db.prepare("SELECT COUNT(*) AS n FROM memory_entries WHERE scope = ?").get(scope).n);
				if (count >= cap) throw new Error(`this memory already has ${cap} notes, the most allowed (MEMORY_MAX_ENTRIES); update an existing one by name, or ask the operator to clear some (Memory)`);
			}
			const now = Date.now();
			// An edit clears the old embedding (never just leaves a stale one scored against a value that
			// is no longer there) -- backfillEmbeddings picks it back up, batched, next time a search needs it.
			if (existing) db.prepare("UPDATE memory_entries SET value = ?, updated_at = ?, embedding = NULL WHERE id = ?").run(text, now, existing.id);
			else db.prepare("INSERT INTO memory_entries (scope, name, value, created_at, updated_at) VALUES (?, ?, ?, ?, ?)").run(scope, key, text, now, now);
			return { name: key, updated: Boolean(existing) };
		},
		read({ name } = {}) {
			require();
			const key = String(name ?? "").trim();
			if (!key) throw new Error("name the note to recall");
			const row = db.prepare("SELECT value, updated_at FROM memory_entries WHERE scope = ? AND name = ?").get(scope, key);
			if (!row) throw new Error(`there is no note called "${key}"`);
			return { name: key, value: row.value, updatedAt: Number(row.updated_at) };
		},
		async lookup({ query } = {}) {
			require();
			const q = String(query ?? "").trim();
			const limit = Math.max(1, Math.min(200, Number(config.MEMORY_LOOKUP_LIMIT ?? 20)));
			if (!q) return db.prepare("SELECT name, value, updated_at FROM memory_entries WHERE scope = ? ORDER BY updated_at DESC LIMIT ?").all(scope, limit).map(toNote);
			// FTS5 over a plain substring scan: faster past a few hundred notes, and finds a query's
			// words regardless of order (a LIKE scan only ever finds the exact phrase typed). Ranked by
			// relevance (bm25) rather than recency, which a plain substring match has no way to do at
			// all. Falls back to the LIKE scan if this build has no FTS5, or a query this can't express.
			const substring = () => {
				if (FTS5_AVAILABLE) {
					try {
						return db
							.prepare(
								"SELECT m.name, m.value, m.updated_at FROM memory_entries m JOIN memory_entries_fts f ON f.rowid = m.id " +
									"WHERE m.scope = ? AND memory_entries_fts MATCH ? ORDER BY bm25(memory_entries_fts) LIMIT ?",
							)
							.all(scope, ftsQuery(q), limit)
							.map(toNote);
					} catch {
						/* fall through to the plain LIKE scan below */
					}
				}
				return db.prepare("SELECT name, value, updated_at FROM memory_entries WHERE scope = ? AND (name LIKE ? OR value LIKE ?) ORDER BY updated_at DESC LIMIT ?").all(scope, `%${q}%`, `%${q}%`, limit).map(toNote);
			};
			const queryVec = await embedQuery(q);
			if (!queryVec) return substring(); // not configured, or the call just failed -- plain substring search either way
			await backfillEmbeddings(scope);
			const lower = q.toLowerCase();
			const scored = db
				.prepare("SELECT name, value, updated_at, embedding FROM memory_entries WHERE scope = ?")
				.all(scope)
				.map((r) => {
					const literal = r.name.toLowerCase().includes(lower) || r.value.toLowerCase().includes(lower);
					const sim = r.embedding ? cosine(queryVec, fromBlob(r.embedding)) : -1;
					// A literal hit is never outranked by a semantic score -- this can only add relevance a
					// plain substring search would have missed, never cost it any a substring search already found.
					return { r, score: literal ? Math.max(sim, 1) : sim };
				})
				.filter((s) => s.score >= SEMANTIC_THRESHOLD)
				.sort((a, b) => b.score - a.score || b.r.updated_at - a.r.updated_at)
				.slice(0, limit);
			return scored.map((s) => toNote(s.r));
		},
	};
}

/** Every scope with at least one note, for the dashboard: {scope, entries, bytes, updatedAt}. */
export function memoryOverview() {
	return db
		.prepare("SELECT scope, COUNT(*) AS entries, SUM(LENGTH(name) + LENGTH(value)) AS bytes, MAX(updated_at) AS updated_at FROM memory_entries GROUP BY scope ORDER BY updated_at DESC")
		.all()
		.map((r) => ({ scope: r.scope, entries: Number(r.entries), bytes: Number(r.bytes) || 0, updatedAt: Number(r.updated_at) }));
}

/** One scope's notes, for the dashboard. */
export function memoryEntries(scope) {
	return db
		.prepare("SELECT name, value, created_at, updated_at FROM memory_entries WHERE scope = ? ORDER BY updated_at DESC")
		.all(scope)
		.map((r) => ({ name: r.name, value: r.value, createdAt: Number(r.created_at), updatedAt: Number(r.updated_at) }));
}

/** Remove one note. Returns whether there was one. */
export function deleteMemoryEntry(scope, name) {
	return Boolean(db.prepare("DELETE FROM memory_entries WHERE scope = ? AND name = ?").run(scope, name).changes);
}

/** Remove every note of a scope. Returns how many. */
export function clearMemory(scope) {
	return Number(db.prepare("DELETE FROM memory_entries WHERE scope = ?").run(scope).changes);
}

/**
 * Remove every note of a scope (an agent that is gone), or of a key and every agent of it (the key
 * itself is gone) — the same two cases lib/jobs.mjs's deleteJobsOf and lib/teams.mjs's
 * deleteTeamsOfKey clean up for jobs and teams.
 */
export function deleteMemoryOf({ scope = null, keyId = null } = {}) {
	if (scope) return clearMemory(scope);
	if (keyId) return Number(db.prepare("DELETE FROM memory_entries WHERE scope = ? OR scope LIKE ?").run(keyId, `${keyId}${AGENT_SEP}%`).changes);
	return 0;
}
