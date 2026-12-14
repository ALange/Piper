/**
 * Signal messenger integration: a signal-cli daemon run as a supervised subprocess for Piper's own,
 * single registered phone number (SIGNAL_PHONE_NUMBER), the allow-list of other numbers it will carry
 * a conversation with (the `signal_contacts` table -- linked by an agent's own piper_signal_* tool,
 * see lib/agentsignal.mjs), and routing an inbound message from a linked number to the right
 * key/agent's chat, exactly the way lib/jobs.mjs routes a webhook trigger to a job.
 *
 * A number not in signal_contacts, or disabled, is never routed anywhere: its message is simply
 * discarded -- even when its own envelope carries no number at all (resolveByAccountId only ever
 * matches such a message back to one of these same already-linked, already-enabled numbers, via
 * signal-cli's own account-id lookup; it never discovers or trusts a new one). There is no
 * reply-to-confirm handshake -- a number becomes active the moment
 * lib/agentsignal.mjs's enable() runs (trust-on-enable); the brakes on that are its own caps, not this
 * module's.
 *
 * A Signal GROUP works the same way but through its own allow-list (`signal_groups`, linked by
 * piper_signal_link_group) and its own rule: unlike a 1:1 number, a linked group only ever replies
 * when the bot is actually @-mentioned in a message, never on every message in the group. Each
 * linked group gets its own session, independent of that scope's 1:1 conversation and of every other
 * group -- see signalClientSessionId's own doc comment.
 *
 * signal-cli itself is not managed by Piper: the phone number must already be registered and verified
 * with signal-cli, outside Piper, before SIGNAL_ENABLED is turned on. This module only ever drives an
 * already-registered account's `jsonRpc` mode (reads JSON-RPC requests on stdin, writes responses and
 * notifications on stdout) -- not `daemon`, which is for its dbus/socket/tcp/http service modes and
 * does not accept a `--json-rpc` flag at all, despite the name suggesting otherwise.
 *
 * A Signal conversation has no "+ New chat" the way every other surface does -- the same session gets
 * resumed for as long as the number stays linked, however long that is. Two things bound how much
 * context that session ever carries: Pi's own auto-compaction (lib/compaction.mjs keeps it correctly
 * tuned, bounding any one session's *size*), and this module's own rotation, past
 * SIGNAL_SESSION_MAX_AGE_DAYS, which bounds a session's *age* -- a short handoff note is pulled from
 * the old session before it ends, so the fresh one that replaces it doesn't start from nothing. The
 * agent's own piper_signal_reset tool (lib/agentsignal.mjs) does the same ending, on request, any
 * time -- Signal's equivalent of a web chat's "+ New chat" button.
 *
 * An inbound attachment is handled the same way the client portal's own attach button already splits
 * one: an image goes to the model inline (vision); anything else is copied into the chat's own
 * workspace (uploads/<name>) for the agent to read itself, the file already sitting on disk wherever
 * signal-cli itself saved it after downloading it. Outbound, the agent's own piper_signal_send_file
 * tool (lib/agentsignal.mjs) sends a file from that same workspace back as a real attachment, to one
 * of its own linked numbers only -- never an arbitrary one.
 */
import { spawn } from "node:child_process";
import { createInterface } from "node:readline";
import { createReadStream, readdirSync, readFileSync, statSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import crypto from "node:crypto";
import { config, db } from "./settings.mjs";
import { credentialFor, runAgentTurn } from "./agentrun.mjs";
import { audit, auditOnce } from "./audit.mjs";
import { alert, recovered } from "./alerts.mjs";
import { ensureWorkspace, filesStream, treeSize } from "./profiles.mjs";
import { scopedSessionId, steerSession } from "./chat.mjs";
import { chatIdHash, chatStore, sessions } from "./sessions.mjs";
import { agents } from "./agents.mjs";
import { containerDefaultModel } from "./containerpi.mjs";
import { hostDefaultModel } from "./runner.mjs";

// A short, common-case extension -> MIME type guess for an outbound file, since signal-cli's data URI
// attachment needs one declared (node has no bundled mime database). Unknown extensions still send
// fine, just as generic bytes.
const EXT_MIME = {
	pdf: "application/pdf", png: "image/png", jpg: "image/jpeg", jpeg: "image/jpeg", gif: "image/gif",
	webp: "image/webp", svg: "image/svg+xml", txt: "text/plain", csv: "text/csv", json: "application/json",
	zip: "application/zip", mp3: "audio/mpeg", mp4: "video/mp4", mov: "video/quicktime", doc: "application/msword",
	docx: "application/vnd.openxmlformats-officedocument.wordprocessingml.document", xls: "application/vnd.ms-excel",
	xlsx: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet", html: "text/html", xml: "application/xml",
};
const mimeFromName = (name) => EXT_MIME[String(name ?? "").split(".").pop()?.toLowerCase()] ?? "application/octet-stream";

const MAX_TEXT = 4000;
const RPC_TIMEOUT_MS = 15_000;
const MAX_RESTART_DELAY_MS = 30_000;
const UNKNOWN_SENDER_AUDIT_WINDOW_MS = 60 * 60_000;
const DAY_MS = 86_400_000;
// signal-cli can occasionally redeliver a message it already delivered once -- most commonly right
// after our own daemon reconnects (spawnDaemon's restart-on-exit), less often from Signal's own
// multi-device sync. The envelope's own timestamp is the message's stable identity in the protocol
// (every redelivery of the "same" message carries the same one), so a small recently-seen set of
// them is enough to catch this without needing a real content hash. Bounded (not time-based): a
// redelivery lands within moments of the original, so a fixed recent-history cap is simpler than a
// timer and just as effective.
const RECENT_SIGNAL_MESSAGES_MAX = 200;
const recentSignalMessageKeys = new Set();
/** True if (sender, timestamp) was already handled -- and remembers it either way. */
function seenSignalMessage(sender, timestamp) {
	const key = `${sender}:${timestamp}`;
	if (recentSignalMessageKeys.has(key)) return true;
	recentSignalMessageKeys.add(key);
	if (recentSignalMessageKeys.size > RECENT_SIGNAL_MESSAGES_MAX) {
		// Sets iterate insertion order -- the first key is the oldest.
		recentSignalMessageKeys.delete(recentSignalMessageKeys.values().next().value);
	}
	return false;
}
const HANDOFF_PROMPT =
	"This Signal conversation is being rotated to keep its context from growing without bound. In 3-5 short bullet points, note what's worth remembering for whoever picks this up next -- ongoing tasks, preferences, open questions. Be concise: this is a brief handoff note, not a full summary.";

const clip = (text, n) => (String(text).length > n ? `${String(text).slice(0, n)}\n… (cut at ${n} characters)` : String(text));

/** `text`, broken into pieces each at most `n` chars, on a paragraph/line/word boundary where one is
 * findable -- never a mid-sentence cut just because a reply ran long. Falls back to a hard slice only
 * for a single unbroken run (a URL, a blob) longer than `n` itself, which stays rare enough not to
 * need its own heuristic. Used instead of clip() for an outbound reply, since signal-cli has no
 * message-length limit of its own to respect -- several whole messages beat one truncated one. */
function splitForSignal(text, n) {
	const str = String(text);
	if (str.length <= n) return [str];
	const parts = [];
	let rest = str;
	while (rest.length > n) {
		let cut = rest.lastIndexOf("\n\n", n);
		if (cut < n * 0.5) cut = rest.lastIndexOf("\n", n);
		if (cut < n * 0.5) cut = rest.lastIndexOf(" ", n);
		if (cut < n * 0.5) cut = n; // nothing reasonable to break on -- hard slice
		parts.push(rest.slice(0, cut).trimEnd());
		rest = rest.slice(cut).trimStart();
	}
	if (rest) parts.push(rest);
	return parts;
}

const PHONE_RE = /^\+[1-9]\d{7,14}$/;
/** A phone number in the +E.164 form signal-cli expects, or null when it doesn't look like one. */
export function normalizePhoneNumber(raw) {
	const trimmed = String(raw ?? "").trim().replace(/[\s()-]/g, "");
	return PHONE_RE.test(trimmed) ? trimmed : null;
}

// ---------------------------------------------------------------------------------------------
// The allow-list (signal_contacts)
// ---------------------------------------------------------------------------------------------

const contactView = (row) => ({
	id: row.id,
	phoneNumber: row.phone_number,
	keyId: row.key_id,
	agentId: row.agent_id ?? null,
	enabled: Boolean(row.enabled),
	createdAt: Number(row.created_at),
	lastMessageAt: row.last_message_at === null || row.last_message_at === undefined ? null : Number(row.last_message_at),
});

export const getContact = (id) => {
	const row = db.prepare("SELECT * FROM signal_contacts WHERE id = ?").get(String(id));
	return row ? contactView(row) : null;
};
export const getContactByNumber = (phoneNumber) => {
	const row = db.prepare("SELECT * FROM signal_contacts WHERE phone_number = ?").get(phoneNumber);
	return row ? contactView(row) : null;
};
/** Every number linked to one scope: an agent's own, or -- with no agent -- a key's agentless ones. */
export const contactsOf = ({ keyId, agentId = null }) =>
	db.prepare("SELECT * FROM signal_contacts WHERE key_id = ? AND agent_id IS ? ORDER BY created_at DESC").all(keyId, agentId ?? null).map(contactView);
/** Every number linked to any of one key's agents, plus its own agentless ones -- the client portal's
 * own view (lib/portal.mjs), scoped to the key making the request rather than one agent at a time. */
export const contactsForKey = (keyId) =>
	db.prepare("SELECT * FROM signal_contacts WHERE key_id = ? ORDER BY created_at DESC").all(keyId).map(contactView);
/** How many numbers have been newly linked, gateway-wide, in the trailing 24 hours -- the operator-wide brake. */
export const newContactsToday = (now = Date.now()) => Number(db.prepare("SELECT COUNT(*) AS c FROM signal_contacts WHERE created_at > ?").get(now - 86_400_000).c);
/** Every linked number, any scope -- the dashboard's own view, not an agent's. */
export const listAllContacts = () => db.prepare("SELECT * FROM signal_contacts ORDER BY created_at DESC").all().map(contactView);

/** Link a number to a scope (insert, or reactivate if it was linked here before and later disabled).
 * Caller (lib/agentsignal.mjs) has already checked the caps and the "linked elsewhere" conflict. */
export function linkContact({ keyId, agentId = null, phoneNumber }) {
	const existing = db.prepare("SELECT * FROM signal_contacts WHERE phone_number = ?").get(phoneNumber);
	if (existing) {
		db.prepare("UPDATE signal_contacts SET enabled = 1 WHERE id = ?").run(existing.id);
		return getContact(existing.id);
	}
	const id = `sg${crypto.randomBytes(6).toString("hex")}`;
	db.prepare("INSERT INTO signal_contacts (id, phone_number, key_id, agent_id, enabled, created_at) VALUES (?, ?, ?, ?, 1, ?)").run(id, phoneNumber, keyId, agentId, Date.now());
	return getContact(id);
}
export function setContactEnabled(id, enabled) {
	db.prepare("UPDATE signal_contacts SET enabled = ? WHERE id = ?").run(enabled ? 1 : 0, id);
}
export function removeContact(id) {
	db.prepare("DELETE FROM signal_contacts WHERE id = ?").run(id);
}
/** Disable every number linked to a key -- its own agentless ones and every one of its agents' --
 * so a message from any of them can never again reach a credential that's gone. credentialFor()
 * rejects a revoked/expired key before it ever looks at which agent was named, so a key being
 * deleted or revoked must disable all of its contacts, not just the agentless ones. Disables rather
 * than deletes, same as setContactEnabled elsewhere: the dashboard's Signal panel can still show what
 * was linked, and an operator who reinstates the key can re-enable it there. Returns how many rows
 * changed. */
export function disableContactsForKey(keyId) {
	const rows = db.prepare("SELECT id FROM signal_contacts WHERE key_id = ? AND enabled = 1").all(keyId);
	for (const row of rows) setContactEnabled(row.id, false);
	return rows.length;
}
/** Disable one agent's own linked numbers only (not its key's agentless ones) -- called when the
 * agent itself is deleted or switched off. */
export function disableContactsForAgent(keyId, agentId) {
	const rows = db.prepare("SELECT id FROM signal_contacts WHERE key_id = ? AND agent_id = ? AND enabled = 1").all(keyId, agentId);
	for (const row of rows) setContactEnabled(row.id, false);
	return rows.length;
}
function touchContact(id) {
	db.prepare("UPDATE signal_contacts SET last_message_at = ? WHERE id = ?").run(Date.now(), id);
}

// ---------------------------------------------------------------------------------------------
// The allow-list for GROUPS (signal_groups) -- the same idea as signal_contacts above, but a group
// only ever replies when the bot is actually @mentioned in it (see handleReceiveInner), never on
// every message the way a 1:1 number does.
// ---------------------------------------------------------------------------------------------

const groupView = (row) => ({
	id: row.id,
	groupId: row.group_id,
	name: row.name ?? null,
	keyId: row.key_id,
	agentId: row.agent_id ?? null,
	enabled: Boolean(row.enabled),
	createdAt: Number(row.created_at),
	lastMessageAt: row.last_message_at === null || row.last_message_at === undefined ? null : Number(row.last_message_at),
});

export const getGroup = (id) => {
	const row = db.prepare("SELECT * FROM signal_groups WHERE id = ?").get(String(id));
	return row ? groupView(row) : null;
};
export const getGroupByGroupId = (groupId) => {
	const row = db.prepare("SELECT * FROM signal_groups WHERE group_id = ?").get(groupId);
	return row ? groupView(row) : null;
};
/** Every group linked to one scope: an agent's own, or -- with no agent -- a key's agentless ones. */
export const groupsOf = ({ keyId, agentId = null }) =>
	db.prepare("SELECT * FROM signal_groups WHERE key_id = ? AND agent_id IS ? ORDER BY created_at DESC").all(keyId, agentId ?? null).map(groupView);
/** Every group linked to any of one key's agents, plus its own agentless ones. */
export const groupsForKey = (keyId) => db.prepare("SELECT * FROM signal_groups WHERE key_id = ? ORDER BY created_at DESC").all(keyId).map(groupView);
/** How many groups have been newly linked, gateway-wide, in the trailing 24 hours. */
export const newGroupsToday = (now = Date.now()) => Number(db.prepare("SELECT COUNT(*) AS c FROM signal_groups WHERE created_at > ?").get(now - 86_400_000).c);
/** Every linked group, any scope -- the dashboard's own view. */
export const listAllGroups = () => db.prepare("SELECT * FROM signal_groups ORDER BY created_at DESC").all().map(groupView);

/** Link a group to a scope (insert, or reactivate if it was linked here before and later disabled).
 * Caller (lib/agentsignal.mjs) has already checked the caps, the "linked elsewhere" conflict, and
 * that the bot is actually a current member of this group. */
export function linkGroup({ keyId, agentId = null, groupId, name }) {
	const existing = db.prepare("SELECT * FROM signal_groups WHERE group_id = ?").get(groupId);
	if (existing) {
		db.prepare("UPDATE signal_groups SET enabled = 1, name = COALESCE(?, name) WHERE id = ?").run(name ?? null, existing.id);
		return getGroup(existing.id);
	}
	const id = `sgr${crypto.randomBytes(6).toString("hex")}`;
	db.prepare("INSERT INTO signal_groups (id, group_id, name, key_id, agent_id, enabled, created_at) VALUES (?, ?, ?, ?, ?, 1, ?)").run(id, groupId, name ?? null, keyId, agentId, Date.now());
	return getGroup(id);
}
export function setGroupEnabled(id, enabled) {
	db.prepare("UPDATE signal_groups SET enabled = ? WHERE id = ?").run(enabled ? 1 : 0, id);
}
export function removeGroup(id) {
	db.prepare("DELETE FROM signal_groups WHERE id = ?").run(id);
}
/** Disable every group linked to a key -- its own agentless ones and every one of its agents' --
 * same reasoning as disableContactsForKey. Returns how many rows changed. */
export function disableGroupsForKey(keyId) {
	const rows = db.prepare("SELECT id FROM signal_groups WHERE key_id = ? AND enabled = 1").all(keyId);
	for (const row of rows) setGroupEnabled(row.id, false);
	return rows.length;
}
/** Disable one agent's own linked groups only -- called when the agent itself is deleted or switched off. */
export function disableGroupsForAgent(keyId, agentId) {
	const rows = db.prepare("SELECT id FROM signal_groups WHERE key_id = ? AND agent_id = ? AND enabled = 1").all(keyId, agentId);
	for (const row of rows) setGroupEnabled(row.id, false);
	return rows.length;
}
function touchGroup(id) {
	db.prepare("UPDATE signal_groups SET last_message_at = ? WHERE id = ?").run(Date.now(), id);
}

// ---------------------------------------------------------------------------------------------
// The daemon: spawn, JSON-RPC, respawn on exit
// ---------------------------------------------------------------------------------------------

let spawnFn = spawn;
/** Swap the child_process spawn used for the daemon, for tests (a fake signal-cli, never a real one). */
export function setSignalSpawn(fn) {
	spawnFn = fn ?? spawn;
}

let runTurn = runAgentTurn;
/** Swap the function used to run an agent's turn for an inbound message, for tests. */
export function setSignalRunner(fn) {
	runTurn = fn ?? runAgentTurn;
}

let child = null;
let rl = null;
let restartTimer = null;
let restarts = 0;
let stopping = false;
let lastError = null;
let nextRpcId = 1;
const pending = new Map();

/** What the dashboard's Signal panel shows. */
export function signalStatus() {
	return {
		enabled: Boolean(config.SIGNAL_ENABLED),
		phoneNumber: String(config.SIGNAL_PHONE_NUMBER ?? "").trim() || null,
		running: Boolean(child),
		lastError,
		contacts: Number(db.prepare("SELECT COUNT(*) AS c FROM signal_contacts WHERE enabled = 1").get().c),
		groups: Number(db.prepare("SELECT COUNT(*) AS c FROM signal_groups WHERE enabled = 1").get().c),
	};
}

function rpcArgs() {
	const number = String(config.SIGNAL_PHONE_NUMBER ?? "").trim();
	const dataDir = String(config.SIGNAL_CLI_DATA_DIR ?? "").trim();
	const args = [];
	if (dataDir) args.push("--config", dataDir);
	args.push("-a", number, "jsonRpc");
	return args;
}

// How long a (re)spawn has to stay up before it counts as "running again" for the alert below --
// well under the first restart backoff step, so a daemon that's actually crash-looping never reads
// as recovered in between its own restarts.
const DAEMON_SETTLED_MS = 10_000;

function spawnDaemon() {
	const bin = String(config.SIGNAL_CLI_PATH ?? "").trim() || "signal-cli";
	const proc = spawnFn(bin, rpcArgs(), { stdio: ["pipe", "pipe", "pipe"] });
	child = proc;
	lastError = null;
	rl = createInterface({ input: proc.stdout });
	rl.on("line", handleLine);
	proc.stderr?.on("data", (chunk) => process.stderr.write(`signal-cli: ${chunk}`));
	proc.on("error", (err) => {
		lastError = err?.message ?? String(err);
	});
	const settledTimer = setTimeout(() => {
		if (child === proc) {
			restarts = 0;
			void recovered("signal_daemon", "the signal-cli daemon is running again");
		}
	}, DAEMON_SETTLED_MS);
	settledTimer.unref?.();
	proc.on("exit", (code, signal) => {
		clearTimeout(settledTimer);
		rl?.close();
		rl = null;
		child = null;
		for (const { reject } of pending.values()) reject(new Error("the signal-cli daemon stopped"));
		pending.clear();
		if (stopping) return;
		lastError = `signal-cli exited (code ${code ?? "?"}, signal ${signal ?? "none"})`;
		restarts += 1;
		void alert("signal_daemon", `the signal-cli daemon keeps exiting (${lastError}); check SIGNAL_CLI_PATH / SIGNAL_CLI_DATA_DIR and the installed signal-cli version`, { restarts, lastError });
		const delay = Math.min(MAX_RESTART_DELAY_MS, 1000 * 2 ** Math.min(restarts, 5));
		restartTimer = setTimeout(spawnDaemon, delay);
		restartTimer.unref?.();
	});
}

/** No-op when SIGNAL_ENABLED is off, SIGNAL_PHONE_NUMBER is unset, or already running. */
export function startSignal() {
	if (!config.SIGNAL_ENABLED || child) return;
	if (!String(config.SIGNAL_PHONE_NUMBER ?? "").trim()) {
		lastError = "SIGNAL_PHONE_NUMBER is not set";
		return;
	}
	stopping = false;
	restarts = 0;
	spawnDaemon();
}

export function stopSignal() {
	stopping = true;
	if (restartTimer) {
		clearTimeout(restartTimer);
		restartTimer = null;
	}
	for (const { reject } of pending.values()) reject(new Error("the signal-cli daemon is stopping"));
	pending.clear();
	rl?.close();
	rl = null;
	if (child) {
		child.kill();
		child = null;
	}
}

function sendRpc(method, params) {
	return new Promise((resolve, reject) => {
		if (!child?.stdin?.writable) return reject(new Error("the signal-cli daemon is not running"));
		const id = String(nextRpcId++);
		const timer = setTimeout(() => {
			if (pending.delete(id)) reject(new Error("signal-cli did not answer in time"));
		}, RPC_TIMEOUT_MS);
		timer.unref?.();
		pending.set(id, { resolve, reject, timer });
		child.stdin.write(`${JSON.stringify({ jsonrpc: "2.0", method, params, id })}\n`);
	});
}

function handleLine(line) {
	let msg;
	try {
		msg = JSON.parse(line);
	} catch {
		return; // a non-JSON line (signal-cli's own banner, etc.) -- ignore
	}
	if (msg?.id !== undefined && pending.has(String(msg.id))) {
		const { resolve, reject, timer } = pending.get(String(msg.id));
		clearTimeout(timer);
		pending.delete(String(msg.id));
		if (msg.error) reject(new Error(msg.error.message ?? "signal-cli reported an error"));
		else resolve(msg.result);
		return;
	}
	if (msg?.method === "receive") {
		// handleReceive() already catches everything it can throw (see its own wrapper below); this is
		// a backstop against any future unguarded throw doing the same -- an unhandled rejection here
		// would otherwise crash the whole gateway process, not just drop this one message.
		void handleReceive(msg.params).catch((err) => audit("signal.message.failed", "unknown", String(err?.message ?? err).slice(0, 300), { actor: "system" }));
	}
}

/** Send a message to a linked number, split across several messages rather than truncated if it runs
 * past MAX_TEXT -- signal-cli has no length limit of its own to respect, and several whole messages
 * beat one cut off mid-sentence. Used both for the enable-tool's welcome message and for a reply. */
export async function sendSignalMessage(phoneNumber, text) {
	for (const part of splitForSignal(text, MAX_TEXT)) await sendRpc("send", { recipient: [phoneNumber], message: part });
}

/** Same as sendSignalMessage, but to a linked GROUP instead of a phone number -- signal-cli's "send"
 * RPC takes a groupId param instead of a recipient array. */
export async function sendSignalGroupMessage(groupId, text) {
	for (const part of splitForSignal(text, MAX_TEXT)) await sendRpc("send", { groupId, message: part });
}

/** The groups the bot is currently a member of, live from signal-cli itself -- not from our own
 * signal_groups table, which only ever records what someone has *linked*. Used both to offer
 * not-yet-linked groups for linking, and to flag a linked group the bot is no longer actually in
 * (removed from it) rather than that just going silent with no indication anywhere. */
export async function listSignalGroups() {
	const result = await sendRpc("listGroups", {});
	const list = Array.isArray(result) ? result : Array.isArray(result?.groups) ? result.groups : [];
	// Defensive field reading: signal-cli's own JSON-RPC field names for this aren't pinned down
	// anywhere in this codebase to copy from, so this reads either of the plausible shapes rather
	// than assuming one -- verify against the real daemon's actual listGroups response once, same as
	// any other signal-cli detail this module had to confirm by hand (see the module doc comment).
	return list.map((g) => ({ groupId: String(g.id ?? g.groupId ?? ""), name: g.name ?? g.title ?? null })).filter((g) => g.groupId);
}

/** The one client session id a Signal conversation for this key/agent (and, for a group, this group
 * too) ever uses -- the single place this string is built, so handleReceive()'s own turns, a manual
 * piper_signal_reset, and rotation all agree on exactly which session they mean. A 1:1 conversation
 * and every linked group of the same scope each get their own, independent session -- a group
 * mention must never see, or leak into, that scope's private 1:1 conversation or another group's. */
export const signalClientSessionId = (keyId, agentId, groupId = null) => `signal:${keyId}:${agentId ?? ""}${groupId ? `:group:${groupId}` : ""}`;

/** How old (ms) the current session for this scope is, or null if there is none right now (never
 * started, or already ended). Reads the same persisted `chats` row SessionController itself resumes
 * from, without needing a live in-memory record -- a session idle long enough to have been reaped
 * from memory is still "that old" as far as rotation is concerned. */
function signalSessionAgeMs(keyId, agentId, groupId = null, now = Date.now()) {
	const credential = credentialFor(keyId, agentId);
	const scoped = scopedSessionId(credential, signalClientSessionId(keyId, agentId, groupId));
	const row = chatStore.get(chatIdHash(scoped));
	return row ? now - Number(row.created_at) : null;
}

/** How long (ms) since the current session for this scope last did anything, or null if there is
 * none right now. Same persisted row signalSessionAgeMs reads, just the other timestamp -- SIGNAL_
 * RESET_ON_IDLE below compares this against SESSION_IDLE_MS, the same gap that already hibernates
 * any other kind of session, rather than a separate Signal-only duration to keep in sync by hand. */
function signalSessionIdleMs(keyId, agentId, groupId = null, now = Date.now()) {
	const credential = credentialFor(keyId, agentId);
	const scoped = scopedSessionId(credential, signalClientSessionId(keyId, agentId, groupId));
	const row = chatStore.get(chatIdHash(scoped));
	return row ? now - Number(row.last_used_at) : null;
}

/** End a key's (and agent's) own Signal session for good, so the next message starts fresh. With a
 * groupId, ends that one linked group's own session instead of the scope's 1:1 one. Returns whether
 * there was one running to end. Shared by the manual piper_signal_reset/piper_signal_reset_group
 * tools (lib/agentsignal.mjs) and automatic rotation below -- same primitive lib/playground.mjs's own
 * endConversation uses for an ordinary Playground chat.
 *
 * Waits for the old session's own cleanup (killing its process, removing its container and bridge
 * socket) to actually finish, not just start -- every caller here goes on to let a fresh session
 * reuse this exact same id right after (idle-reset and rotation immediately, in this same function
 * call; the manual reset tools on the next message, which could arrive just as fast). Without that,
 * the old session's unawaited cleanup can finish after the new one's bridge socket already exists,
 * at the very same filename, and delete it out from under a process that is still very much alive.
 * Confirmed against production 2026-12-14. */
export async function closeSignalSession(keyId, agentId, groupId = null) {
	const credential = credentialFor(keyId, agentId);
	const scoped = scopedSessionId(credential, signalClientSessionId(keyId, agentId, groupId));
	// sessions.closeAndWait() itself now covers both a live session and one merely hibernated
	// (stopped, but still resumable from its stored row) -- the common case for an idle Signal
	// conversation, which would otherwise survive a reset/rotation and get silently resumed by the
	// next message.
	return sessions.closeAndWait(scoped);
}

/** Past SIGNAL_SESSION_MAX_AGE_DAYS, a conversation rotates to a fresh session rather than carrying
 * an ever-growing one forever: one short, purpose-built turn against the *old* session asks it for a
 * brief handoff note, which then ends -- the next real turn starts a new session with that note
 * prepended, so the fresh start isn't a blank one. The old session is only ever closed once that note
 * actually came back non-empty: closing it on a failed (or merely silent) handoff turn would trade
 * weeks of real context for nothing at all, which is a worse outcome than just trying again on the
 * next message past the threshold. Resolves to the handoff text, or "" when rotation was deferred.
 * `scope` is a contact or group row (either shape has its own keyId/agentId); `groupId` is set only
 * for a group's own session. */
async function rotateSignalSession(scope, label, groupId = null) {
	let handoff = "";
	try {
		const credential = credentialFor(scope.keyId, scope.agentId);
		const clientSessionId = signalClientSessionId(scope.keyId, scope.agentId, groupId);
		const result = await runTurn({ credential, clientSessionId, prompt: HANDOFF_PROMPT });
		handoff = String(result?.text ?? "").trim();
	} catch (err) {
		audit("signal.session.rotated", label, `handoff note failed, rotation deferred rather than closing with nothing to show for it: ${err?.message ?? err}`, { actor: "system" });
		return "";
	}
	if (!handoff) {
		audit("signal.session.rotated", label, "handoff note was empty, rotation deferred", { actor: "system" });
		return "";
	}
	await closeSignalSession(scope.keyId, scope.agentId, groupId);
	audit("signal.session.rotated", label, "rotated with a handoff note", { actor: "system" });
	return handoff;
}

/** Read a file out of a chat's own workspace, the same sandboxed, symlink-safe way the portal's own
 * download route does -- the workspace is writable by the agent's own container, so a raw read here
 * would need the same guard filesStream's helper already has. Resolves to the whole file as a Buffer. */
function readWorkspaceFile(scopeId, relPath) {
	return new Promise((resolve, reject) => {
		const chunks = [];
		let status = 200;
		let errorBody = "";
		const fakeRes = {
			headersSent: false,
			writeHead(code) { status = code; this.headersSent = true; },
			write(chunk) { chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk)); return true; },
			end(body) {
				if (body) errorBody = body;
				if (status !== 200) reject(new Error(errorBody || `could not read it (HTTP ${status})`));
				else resolve(Buffer.concat(chunks));
			},
			on() {}, once() {}, destroy() {},
		};
		filesStream(scopeId, "read", relPath, { req: null, res: fakeRes }).catch(reject);
	});
}

const MAX_SEND_FILE_BYTES = 64 * 1024 * 1024; // signal-cli's own data-URI attachment, not a huge upload path
/** Send a file from a chat's own workspace to a linked number, as a real Signal attachment (a data URI,
 * so no temp file needs writing or cleaning up on the host). `caption`, if given, is the message text
 * alongside it -- the same "send" call, just with an attachment too. */
export async function sendSignalFile(phoneNumber, scopeId, relPath, caption) {
	const bytes = await readWorkspaceFile(scopeId, relPath);
	if (bytes.length > MAX_SEND_FILE_BYTES) throw new Error(`that file is ${Math.round(bytes.length / 1024 / 1024)} MB, over the ${MAX_SEND_FILE_BYTES / 1024 / 1024} MB this can send`);
	const name = String(relPath).split("/").pop() || "file";
	// Plain RFC 2397 form only (no filename parameter -- it's not part of the spec, and signal-cli's own
	// parser is not guaranteed to accept a non-standard extension to it); the recipient sees whatever
	// name signal-cli itself generates for an attachment with no filename of its own.
	const dataUri = `data:${mimeFromName(name)};base64,${bytes.toString("base64")}`;
	await sendRpc("send", { recipient: [phoneNumber], ...(caption ? { message: clip(caption, MAX_TEXT) } : {}), attachment: [dataUri] });
}

/** Same as sendSignalFile, but to a linked GROUP instead of a phone number. */
export async function sendSignalGroupFile(groupId, scopeId, relPath, caption) {
	const bytes = await readWorkspaceFile(scopeId, relPath);
	if (bytes.length > MAX_SEND_FILE_BYTES) throw new Error(`that file is ${Math.round(bytes.length / 1024 / 1024)} MB, over the ${MAX_SEND_FILE_BYTES / 1024 / 1024} MB this can send`);
	const name = String(relPath).split("/").pop() || "file";
	const dataUri = `data:${mimeFromName(name)};base64,${bytes.toString("base64")}`;
	await sendRpc("send", { groupId, ...(caption ? { message: clip(caption, MAX_TEXT) } : {}), attachment: [dataUri] });
}

/** Where signal-cli itself already saved a downloaded attachment, if it did. signal-cli names the file
 * `<sanitized id><extension>` under `<its data dir>/attachments/` (the extension comes from the
 * original filename or a guess from the content type, which isn't worth replicating here) -- so this
 * matches by the id prefix instead of predicting the exact name. */
function attachmentFile(id) {
	const dataDir = String(config.SIGNAL_CLI_DATA_DIR ?? "").trim() || join(homedir(), ".local", "share", "signal-cli");
	const dir = join(dataDir, "attachments");
	const safeId = String(id ?? "").replace(/[^A-Za-z0-9_.-]/g, "_");
	if (!safeId) return null;
	let names;
	try {
		names = readdirSync(dir);
	} catch {
		return null; // no attachments directory yet, or SIGNAL_CLI_DATA_DIR is wrong
	}
	const name = names.find((n) => n.startsWith(safeId));
	return name ? join(dir, name) : null;
}

/** One inbound image attachment, read from disk as `{type, data, mimeType}` for runAgentTurn's `images`
 * -- or null when it isn't an image, isn't found, or is over SIGNAL_IMAGE_MAX_BYTES. Images go to the
 * model inline (vision), the same split the portal's own attach button makes between an image and any
 * other file (lib/portal.mjs's checkedImages / addImageFile vs. addDocFile). */
function readImageAttachment(att) {
	const mimeType = String(att?.contentType ?? "");
	if (!mimeType.startsWith("image/")) return null;
	const file = attachmentFile(att?.id);
	if (!file) return null;
	try {
		const cap = Number(config.SIGNAL_IMAGE_MAX_BYTES ?? 8 * 1024 * 1024);
		if (statSync(file).size > cap) return null;
		return { type: "image", data: readFileSync(file).toString("base64"), mimeType };
	} catch {
		return null;
	}
}

const UPLOAD_NAME_MAX = 180;
/** A Signal-supplied filename, made safe for a workspace path: no separators, no leading dots, capped
 * length -- nothing upstream sanitizes this, unlike a browser's own File.name. */
function safeUploadName(filename, fallback) {
	const cleaned = String(filename ?? "")
		.replace(/[\u0000-\u001f]/g, "")
		.replace(/[/\\]/g, "_")
		.replace(/^\.+/, "")
		.trim();
	return (cleaned || fallback).slice(0, UPLOAD_NAME_MAX);
}

/** A non-image attachment, copied into the chat's own workspace under uploads/, the same place and the
 * same way the client portal's "doc" attach already does (PUT /api/files/uploads/<name>) -- so the
 * agent discovers and reads it itself, over its normal filesystem access, rather than it being sent
 * inline. Resolves to the note to put in the prompt (`[Attached: uploads/<name> -- read it from your
 * workspace]`, matching portal.html's own wording exactly) or an explanation of why it could not be
 * copied in. Reuses filesStream -- the same sandboxed, symlink-safe helper the portal's upload route
 * runs -- rather than writing into a chat's own workspace directly: it's attacker-writable (the agent's
 * own container has it mounted read-write), so a raw write here would need to re-implement that
 * helper's symlink-walk guard itself to stay as safe.
 */
async function copyAttachmentToWorkspace(att, scopeId, index) {
	const file = attachmentFile(att?.id);
	if (!file) return `[Attachment ${index + 1} (${att?.filename || att?.contentType || "file"}) could not be read here]`;
	const name = safeUploadName(att?.filename, `attachment-${index + 1}`);
	const quota = Number(config.WORKSPACE_MAX_BYTES ?? 0) > 0 ? Math.max(0, Number(config.WORKSPACE_MAX_BYTES) - treeSize(ensureWorkspace(scopeId))) : 0;
	const limit = [Number(config.FILE_UPLOAD_MAX_BYTES ?? 0), quota].filter((n) => n > 0);
	const maxBytes = limit.length ? Math.min(...limit) : 0;
	let body = "";
	const fakeRes = { headersSent: false, writeHead() {}, end: (s) => { body = s ?? ""; }, destroy() {} };
	try {
		await filesStream(scopeId, "write", `uploads/${name}`, { req: createReadStream(file), res: fakeRes, maxBytes });
	} catch (err) {
		return `[Attachment ${index + 1} (${name}) could not be copied into the workspace: ${err?.message ?? err}]`;
	}
	let parsed = {};
	try {
		parsed = JSON.parse(body || "{}");
	} catch {
		/* a non-JSON body means success for this route (filesStream's write mode answers {ok:true} on success, an error body otherwise -- parse failures are treated as success) */
	}
	if (parsed?.error) return `[Attachment ${index + 1} (${name}) could not be copied into the workspace: ${parsed.error.message ?? parsed.error}]`;
	return `[Attached: uploads/${name} -- read it from your workspace]`;
}

/** While a turn runs, relay each piece of what the model actually SAYS (lib/livesession.mjs's
 * "assistant" items -- a tool-calling turn can produce several of these, one between each tool call,
 * distinct from its internal "thinking" narration) to Signal as its own message, the moment Pi closes
 * it off: right before the next tool call, when the next spoken segment starts, or when the turn
 * settles. Off by default (SIGNAL_PROGRESS_UPDATES) -- a chatty task can mean several messages instead
 * of the one final reply. `progress.sent` is set the moment anything is actually relayed, so
 * handleReceive knows not to also send its own final reply afterward and double up on what this
 * already covered, piece by piece. `progress.pending`, if set, is the last flush's own send promise --
 * handleReceive awaits it before checking `progress.sent`, since the LAST flush (at the turn settling)
 * races runTurn's own resolution otherwise: without waiting, handleReceive can check `progress.sent`
 * before that last send has actually resolved and set it, sending the full reply too, right alongside
 * the relayed segment that was going to cover the exact same text -- the single-segment case (the most
 * common one, no tool call splitting the reply at all) duplicates almost every time, not just rarely. */
function relayProgress(record, replyTo, label, progress) {
	if (!config.SIGNAL_PROGRESS_UPDATES) return;
	let pendingId = null;
	let pendingText = "";
	const flush = () => {
		const text = pendingText.trim();
		pendingId = null;
		pendingText = "";
		if (!text) return;
		// Only marked sent once the send actually succeeds -- marking it beforehand would, on a failed
		// send, suppress the final reply too (handleReceive only sends it when !progress.sent), losing
		// this segment's only copy rather than just repeating it.
		progress.pending = replyTo(text)
			.then(() => { progress.sent = true; })
			.catch((err) => audit("signal.message.failed", label, String(err?.message ?? err).slice(0, 300), { actor: "system" }));
	};
	const unsubscribe = record.live.subscribe((change) => {
		if (change.op === "add" && change.item.kind === "assistant") {
			flush(); // a brand new item id always means the previous spoken segment, if any, just closed
			pendingId = change.item.id;
			pendingText = change.item.text || "";
		} else if (change.op === "update" && change.item.id === pendingId) {
			pendingText = change.item.text || "";
		} else if (change.op === "add" && change.item.kind === "tool") {
			flush();
		} else if (change.op === "state" && change.state.working === false) {
			flush();
			unsubscribe();
		}
	});
}

/** The default model a brand-new session for this contact should start on, same resolution order a
 * freshly created container's own PIPER_DEFAULT_MODEL env var already uses (lib/containers.mjs's
 * agentDefaultModel / containerDefaultModel(hostDefaultModel())) -- an agent's own stored model, else
 * the operator's configured container/host default. Returns null when neither is set, same as those.
 * Passing this explicitly into runTurn's own `model` (instead of leaving every Signal turn on `null`,
 * as before) sets it through the host-side, synchronous resolveModel()+session.setModel() path
 * (lib/chat.mjs's applyRequestOptions) rather than relying on the one-shot, best-effort lookup
 * piper-bridge.mjs otherwise performs inside the container at session start -- a lookup that can race
 * or fail silently, stranding the session on Pi's own internal placeholder model ("unknown") for the
 * rest of its life. Signal sessions in particular are far more exposed to that race than a web chat's:
 * SIGNAL_RESET_ON_IDLE and age-based rotation both end a session outright and start a genuinely new
 * one on the next message, so a Signal conversation can hit that one-shot lookup many times over its
 * life where a web chat's session, rarely if ever recreated, only ever had to win it once. */
function defaultModelFor(contact) {
	const agent = contact.agentId ? agents.get(contact.agentId) : null;
	if (agent?.model) return agent.model;
	return containerDefaultModel(hostDefaultModel())?.model ?? null;
}

/** An inbound message notification: route it to the linked scope's chat, or discard it. Catches
 * everything handleReceiveInner() can throw -- a stale signal_contacts row pointing at a deleted or
 * revoked key/agent makes credentialFor() throw synchronously, outside any try/catch of its own, and
 * with no global unhandledRejection handler anywhere in this process that would otherwise crash the
 * whole gateway, not just drop this one Signal message. disableContactsForKey/disableContactsForAgent
 * (called from lib/dashboard.mjs and lib/agentservers.mjs on key/agent deletion or key revoke or agent
 * disable) keep that row from existing in the first place; this is the backstop for every other way a
 * credential could still go bad underneath an enabled contact. */
async function handleReceive(params) {
	try {
		await handleReceiveInner(params);
	} catch (err) {
		const envelope = params?.envelope;
		const groupId = envelope?.dataMessage?.groupInfo?.groupId ? String(envelope.dataMessage.groupInfo.groupId) : null;
		const label = groupId ? `group:${groupId}` : normalizePhoneNumber(envelope?.sourceNumber ?? envelope?.source) ?? "unknown";
		audit("signal.message.failed", label, String(err?.message ?? err).slice(0, 300), { actor: "system" });
	}
}

/**
 * This envelope's sender as an already-linked, enabled contact's phone number -- even when the
 * envelope itself carries none. signal-cli identifies a sender by their Signal account id first;
 * `sourceNumber` is only filled in once it separately knows their number too, which for someone's
 * first message before that's shared (Signal's own Phone Number Privacy can delay or withhold it)
 * it may not be yet.
 *
 * Resolved by asking signal-cli's own `getUserStatus` for the account id of every number already
 * linked here, and matching this envelope's id against those -- never the other direction: this
 * never looks up or trusts a number that is not already linked and enabled, so it changes nothing
 * about who may ever reach an agent (that is still, and only ever, `signal_contacts`, checked exactly
 * as before a few lines below this), only whether a message genuinely from one of them still gets
 * through when its own envelope happens to omit the number. Verify signal-cli's exact getUserStatus
 * response shape against the real daemon once, same as every other detail here not pinned down
 * anywhere else to copy from (see the module doc comment); reads defensively meanwhile, the same
 * caution listSignalGroups already needs. Returns null on no match, no enabled contacts, or any
 * signal-cli error -- the caller's own discard-and-log path covers all three alike.
 */
async function resolveByAccountId(id) {
	if (!id) return null;
	const numbers = listAllContacts().filter((c) => c.enabled).map((c) => c.phoneNumber);
	if (!numbers.length) return null;
	let result;
	try {
		result = await sendRpc("getUserStatus", { recipient: numbers });
	} catch {
		return null;
	}
	const list = Array.isArray(result) ? result : Array.isArray(result?.results) ? result.results : Array.isArray(result?.userStatuses) ? result.userStatuses : [];
	for (const row of list) {
		const uuid = String(row?.uuid ?? row?.aci ?? row?.ACI ?? "");
		if (uuid && uuid === String(id)) return normalizePhoneNumber(row?.number ?? row?.recipient);
	}
	return null;
}

/** Build the one `target` shape the rest of handleReceiveInner runs on, for either a 1:1 contact or
 * a linked group -- same {keyId, agentId, sessionId, label, scopeRow, groupId, replyTo}, so every
 * step after this (redelivery dedup for a contact, steering, idle-reset, rotation, fresh-session
 * model pin, progress relay, the final reply and its failure fallback) is written once and behaves
 * identically for both, rather than twice and liable to quietly drift apart. Resolves to null when
 * the message should simply be discarded (unlinked, disabled, or -- for a group -- not actually
 * mentioning the bot). */
async function resolveSignalTarget(envelope, dataMessage) {
	const groupId = dataMessage?.groupInfo && typeof dataMessage.groupInfo === "object" ? String(dataMessage.groupInfo.groupId ?? "") || null : null;
	if (groupId) {
		const group = getGroupByGroupId(groupId);
		if (!group || !group.enabled) {
			auditOnce(`signal:unknown-group:${groupId}`, UNKNOWN_SENDER_AUDIT_WINDOW_MS, "signal.message.discarded", `group:${groupId}`, "a message from an unlinked group was discarded", { actor: "system" });
			return null;
		}
		// Only answer when actually @mentioned -- a linked group stays quiet on ordinary chatter,
		// unlike a 1:1 number, which answers every message. signal-cli represents a mention as a
		// placeholder character (U+FFFC) in dataMessage.message plus a parallel dataMessage.mentions
		// array; field names read defensively, the same caution listSignalGroups needs, since the
		// exact shape isn't pinned down anywhere in this codebase to copy from.
		const mentions = Array.isArray(dataMessage.mentions) ? dataMessage.mentions : [];
		const botNumber = normalizePhoneNumber(config.SIGNAL_PHONE_NUMBER);
		const mentioned = mentions.some((m) => normalizePhoneNumber(m?.author ?? m?.authorNumber ?? m?.number) === botNumber);
		if (!mentioned) {
			auditOnce(`signal:group-no-mention:${groupId}`, UNKNOWN_SENDER_AUDIT_WINDOW_MS, "signal.group.message.ignored", `group:${groupId}`, "a group message that did not mention the bot was ignored", { actor: "system" });
			return null;
		}
		touchGroup(group.id);
		return {
			keyId: group.keyId,
			agentId: group.agentId,
			sessionId: signalClientSessionId(group.keyId, group.agentId, groupId),
			label: `group:${groupId}`,
			scopeRow: group,
			groupId,
			// Stripped of every mention placeholder -- no per-mention name resolution attempted, just
			// keeping a stray glyph out of the prompt.
			cleanText: typeof dataMessage.message === "string" ? dataMessage.message.replace(/￼/gu, "").trim() : "",
			replyTo: (t) => sendSignalGroupMessage(groupId, t),
		};
	}
	let sender = normalizePhoneNumber(envelope.sourceNumber ?? envelope.source);
	if (!sender) {
		// signal-cli identifies a sender by UUID first; sourceNumber is only ever filled in once it
		// actually knows their phone number too -- which, for someone messaging the bot for the first
		// time without having shared their number (Signal's own Phone Number Privacy), it may not yet.
		// Try to resolve it back to one of this gateway's own already-linked numbers (resolveByAccountId
		// -- never a new one) before giving up on it entirely.
		const id = String(envelope.sourceUuid ?? envelope.source ?? "");
		sender = id ? await resolveByAccountId(id) : null;
		if (sender) audit("signal.message.resolved_by_account_id", sender, "the message itself carried no phone number; matched to this linked contact via signal-cli's own account lookup", { actor: "system" });
		if (!sender) {
			// There is nothing here to match against signal_contacts at all, so the message cannot be
			// routed -- but that is worth knowing about, unlike every other discard above and below this,
			// which was silently swallowed before this (confirmed 2026-12-10: a contact's first message
			// after linking vanished with no trace anywhere, because this was the one branch that didn't).
			const label = id || "unknown";
			auditOnce(`signal:no-number:${label}`, UNKNOWN_SENDER_AUDIT_WINDOW_MS, "signal.message.discarded", label, "a message arrived with no phone number for its sender (signal-cli does not have one on file for them yet) and could not be matched to a linked number", { actor: "system" });
			return null;
		}
	}
	// A redelivery of a message already handled (see seenSignalMessage's own comment) must never be
	// answered twice -- only checked when there's a real timestamp to key on, since treating every
	// timestamp-less message as colliding on the same "undefined" key would wrongly discard every
	// message after the first one from a sender whose envelopes happen to lack it. Not applied to a
	// group message above: redelivery there is rarer in practice and, since a group only replies on
	// a mention at all, a stray repeat is a much smaller cost than it is on a 1:1 number.
	if (typeof envelope.timestamp === "number" && seenSignalMessage(sender, envelope.timestamp)) {
		audit("signal.message.duplicate", sender, "a redelivery of an already-handled message was discarded", { actor: "system" });
		return null;
	}
	const contact = getContactByNumber(sender);
	if (!contact || !contact.enabled) {
		auditOnce(`signal:unknown:${sender}`, UNKNOWN_SENDER_AUDIT_WINDOW_MS, "signal.message.discarded", sender, "a message from an unlinked number was discarded", { actor: "system" });
		return null;
	}
	touchContact(contact.id);
	return {
		keyId: contact.keyId,
		agentId: contact.agentId,
		sessionId: signalClientSessionId(contact.keyId, contact.agentId),
		label: sender,
		scopeRow: contact,
		groupId: null,
		cleanText: typeof dataMessage.message === "string" ? dataMessage.message.trim() : "",
		replyTo: (t) => sendSignalMessage(sender, t),
	};
}

async function handleReceiveInner(params) {
	const envelope = params?.envelope;
	const dataMessage = envelope?.dataMessage;
	const text = typeof dataMessage?.message === "string" ? dataMessage.message.trim() : "";
	const attachments = Array.isArray(dataMessage?.attachments) ? dataMessage.attachments : [];
	if (!envelope || (!text && !attachments.length)) return; // receipts, typing indicators, etc.
	const target = await resolveSignalTarget(envelope, dataMessage);
	if (!target) return;
	// signalTarget locks this one turn's outbound sends (lib/agentsignal.mjs) to the exact channel
	// that triggered it -- an agent linked to several groups/numbers must never use answering one to
	// disclose into another, whether by its own confusion or a prompt injection inside the message.
	const credential = credentialFor(target.keyId, target.agentId, { signalTarget: target.groupId ? { groupId: target.groupId } : { phoneNumber: target.label } });
	const scopeId = credential.scopeId ?? credential.id;
	const clientSessionId = target.sessionId;
	// Images go to the model inline; anything else is copied into the chat's own workspace, same split
	// as the client portal's own attach button, so the agent can read it itself from there.
	const images = [];
	const notes = [];
	for (let i = 0; i < attachments.length; i++) {
		const image = readImageAttachment(attachments[i]);
		if (image) images.push(image);
		else notes.push(await copyAttachmentToWorkspace(attachments[i], scopeId, i));
	}
	let prompt = [target.cleanText, notes.join("\n\n")].filter(Boolean).join("\n\n") || (images.length ? "(an image, no caption)" : "");
	if (!prompt) return;
	// A message that arrives while the last one is still being answered is folded into that same turn
	// (Pi's own "steer") instead of queued behind it -- a reply to the SECOND message, waiting for the
	// FIRST'S container/turn to finish first, is the exact "I can't say anything until it's done
	// thinking" problem steering exists to avoid. The in-flight call below's own eventual reply already
	// covers this one too, so there is nothing more to send from here.
	const scoped = scopedSessionId(credential, clientSessionId);
	const record = sessions.recordById(scoped);
	if (record && record.inflight > 0) {
		const { steered } = await steerSession(record, prompt, { images });
		if (steered) {
			audit("signal.session.steer", target.label, "a message was sent in while the last one was still being answered", { actor: "system" });
			return;
		}
	}
	// SIGNAL_RESET_ON_IDLE: a gap since the last message longer than SESSION_IDLE_MS -- the same idle
	// timeout that already hibernates any other kind of session -- starts this one completely fresh
	// instead of resuming, forgetting everything before it on purpose. Unlike rotation below, this is
	// never asked for a handoff note: a web chat gone idle that long has nothing carrying it forward
	// either, and a Signal conversation is the one channel with nothing else that ever ends it this
	// way. SESSION_IDLE_MS = 0 means sessions never idle-hibernate at all, so this is skipped then too
	// -- every message would otherwise look "idle" forever.
	const idleResetMs = Number(config.SESSION_IDLE_MS ?? 0);
	if (config.SIGNAL_RESET_ON_IDLE && idleResetMs > 0) {
		const idle = signalSessionIdleMs(target.keyId, target.agentId, target.groupId);
		if (idle !== null && idle > idleResetMs) {
			await closeSignalSession(target.keyId, target.agentId, target.groupId);
			audit("signal.session.idle_reset", target.label, `idle ${Math.round(idle / 60_000)}m (over SESSION_IDLE_MS), starting fresh`, { actor: "system" });
		}
	}
	// Past SIGNAL_SESSION_MAX_AGE_DAYS, the session that would otherwise answer this message rotates
	// to a fresh one first -- see rotateSignalSession(). Only reached once nothing was running to steer
	// into: a session that's actively mid-turn right now is plainly not the stale one this guards
	// against. Pi's own compaction (lib/compaction.mjs) bounds a session's *size* either way; this
	// bounds its *age*, which compaction alone never does. A session the idle-reset above already
	// ended has nothing left to rotate -- signalSessionAgeMs() reads the same (now-gone) row and
	// correctly comes back null, so this is naturally a no-op for it.
	let handoff = "";
	const maxAgeDays = Number(config.SIGNAL_SESSION_MAX_AGE_DAYS ?? 0);
	if (maxAgeDays > 0) {
		const age = signalSessionAgeMs(target.keyId, target.agentId, target.groupId);
		if (age !== null && age > maxAgeDays * DAY_MS) handoff = await rotateSignalSession(target.scopeRow, target.label, target.groupId);
	}
	if (handoff) prompt = `This is a new conversation, continuing from an earlier one. Handoff notes from before:\n${handoff}\n\nTheir message:\n${prompt}`;
	// A session with nothing on record right here is genuinely new -- never run before, or just ended
	// by the idle-reset or rotation above -- and is exactly the case defaultModelFor() exists for: pin
	// its model through the robust host-side path instead of leaving it to the in-container lookup's own
	// race. An existing (resumed) session already has a model one way or another and is left alone.
	const freshSession = !sessions.recordById(scoped);
	try {
		const progress = { sent: false, pending: null };
		const model = freshSession ? defaultModelFor(target.scopeRow) : null;
		// A person is on the other end: their exchanges count for self-improvement (lib/selfimprove.mjs).
		const result = await runTurn({ credential, clientSessionId, prompt, images, model, transcript: true, onSession: (record) => relayProgress(record, target.replyTo, target.label, progress) });
		// The turn settling and its last relayed segment's own send race each other -- wait for that
		// send to actually finish (and so for progress.sent to be set, if it's going to be) before
		// deciding whether a final reply is still needed. Without this, the single-segment case (no
		// tool call splitting the reply at all, the common one) would check progress.sent too early and
		// send the exact same text a second time, almost every time, rather than rarely.
		if (progress.pending) await progress.pending;
		const reply = String(result?.text ?? "").trim();
		// Already covered, piece by piece, by relayProgress above -- sending this too would repeat it
		// all over again (result.text is every spoken segment of the turn, glued together).
		if (reply && !progress.sent) await target.replyTo(reply);
	} catch (err) {
		const detail = String(err?.message ?? err).slice(0, 300);
		audit("signal.message.failed", target.label, detail, { actor: "system" });
		await alert("signal_turn_failed", `a Signal reply to ${target.label} failed: ${detail}`, { label: target.label, keyId: target.keyId, agentId: target.agentId });
		try {
			// A best-effort "something went wrong" beats total silence on a real-time chat surface,
			// where silence reads as "ignored" rather than "failed." Never retry the turn itself here --
			// it may already have had partial side effects -- and a second failure sending even this
			// must not throw or audit again: the user already got nothing, twice logging that fact helps
			// no one.
			await target.replyTo("Sorry, something went wrong answering that. Please try again in a moment.");
		} catch {
			/* nothing more to do */
		}
	}
}
