/** Settings: the database, the settings spec and the live `config` every other module reads. */
import { chmodSync } from "node:fs";
import { dirname, join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { fileURLToPath } from "node:url";
import { parseContainerEnv, parseContainerMounts, validTimeZone } from "./paths.mjs";
import { parseAllow } from "./containerpi.mjs";

export const GATEWAY_DIR = dirname(dirname(fileURLToPath(import.meta.url)));

// Gateway settings live in SQLite via node:sqlite (built in, no dependency). GATEWAY_DB is the
// one thing that must stay an environment variable, because the database cannot record where it
// lives. Every other knob is seeded from its environment variable on first run, then the stored
// row is authoritative — so editing it in the dashboard sticks and the env var stops mattering.

export const GATEWAY_DB = process.env.GATEWAY_DB ?? fileURLToPath(new URL("../gateway.db", import.meta.url));

export const SETTINGS_SPEC = [
	{ key: "HOST", group: "Network", type: "text", def: "127.0.0.1", restart: true,
	  help: "Bind address. 0.0.0.0 exposes the gateway on your network." },
	{ key: "PORT", group: "Network", type: "int", def: 8787, min: 1, max: 65535, restart: true,
	  help: "Listen port." },
	{ key: "PORTAL_ENABLED", group: "Portal", type: "bool", def: false, restart: true,
	  help: "A standalone web page, on its own port (PORTAL_PORT), where a key holder logs in with their own API key and chats with their own agents and browses their own workspace files — nothing else in the gateway. Off by default: it opens a new port." },
	{ key: "PORTAL_PORT", group: "Portal", type: "int", def: 8788, min: 1, max: 65535, restart: true,
	  help: "The client portal's listen port, when PORTAL_ENABLED is on. Shares HOST with the gateway's own port." },
	{ key: "PORTAL_HISTORY_MAX_BYTES", group: "Portal", type: "int", def: 32 * 1024 * 1024, min: 10_000,
	  help: "The most one key's whole chat history (every conversation it has kept) may take as stored JSON. A chat with large file contents, generated/edited images, or several long conversations can add up; the portal now warns in the UI when this is hit instead of silently failing to save." },
	{ key: "PORTAL_ATTACHMENT_MAX_BYTES", group: "Portal", type: "int", def: 8 * 1024 * 1024, min: 10_000,
	  help: "The most one image attached to a portal chat message may take, decoded. A document attached instead goes through the ordinary workspace upload limit (FILE_UPLOAD_MAX_BYTES), not this one." },
	{ key: "PORTAL_SESSION_MS", group: "Portal", type: "duration", def: 30 * 24 * 60 * 60 * 1000, min: 0,
	  help: "How long a portal password sign-in lasts. 0 keeps it until the browser closes. Changing or removing that key's own portal password ends every session of its own regardless." },
	{ key: "GATEWAY_API_KEY", group: "Security", type: "secret", def: "", sensitive: true,
	  help: "When set, every request must send Authorization: Bearer <key>." },
	{ key: "DASHBOARD_SESSION_MS", group: "Access Control", type: "duration", def: 12 * 60 * 60 * 1000, min: 0,
	  help: "How long a dashboard sign-in lasts. 0 keeps it until the browser closes. Changing the password ends every session regardless." },
	{ key: "MAX_SESSIONS", group: "Sessions", type: "int", def: 128, min: 1, max: 100000,
	  help: "Cap on live agents. Past it, the least-recently-used session is disposed." },
	{ key: "SESSION_MAX_LIFETIME_MS", group: "Sessions", type: "duration", def: 86400000, min: 0,
	  help: "The longest one Pi process runs before it is stopped, counted from when it started (a resumed chat counts again from its resume). Stopping frees the memory and keeps the container, so the next message resumes the chat where it was. It does not end the chat: see CHAT_KEEP_MS." },
	{ key: "SESSION_IDLE_MS", group: "Sessions", type: "duration", def: 600000, min: 0,
	  help: "Stop a running chat after this long without a request. Its container is stopped, not removed, so what was installed in it survives and the next message resumes it." },
	{ key: "CHAT_KEEP_MS", group: "Sessions", type: "duration", def: 30 * 24 * 60 * 60 * 1000, min: 0,
	  help: "How long a stopped chat's container and Pi session are kept after its last message. Past it the chat ends: the container is removed with everything installed in it (the workspace stays). 0 keeps them for ever." },
	{ key: "ONE_SHOT_TTL_MS", group: "Sessions", type: "duration", def: 120000, min: 0,
	  help: "End a session used exactly once and then quiet this long (titles, summaries). Its container is removed. 0 disables it." },
	{ key: "BODY_LIMIT", group: "Limits", type: "int", def: 32 * 1024 * 1024, min: 1024,
	  help: "Largest accepted request body, in bytes." },
	{ key: "MAX_IMAGE_BYTES", group: "Limits", type: "int", def: 20 * 1024 * 1024, min: 1024,
	  help: "Largest image the gateway will fetch and forward, in bytes." },
	{ key: "ALLOW_IMAGE_URLS", group: "Limits", type: "bool", def: false,
	  help: "Let clients send http(s) image URLs for the gateway to fetch. Off means data: URIs only. When on, addresses on loopback, private, link-local and metadata ranges are still refused." },
	{ key: "PI_AGENT_PACKAGE", group: "Agent", type: "text", def: "", restart: true,
	  help: "Path to the pi-coding-agent package when it cannot be resolved automatically." },
	{ key: "PROFILE_ROOT", group: "Agent", type: "text", def: join(GATEWAY_DIR, "profiles"),
	  help: "Each API key gets a persistent Pi profile (skills, extensions, prompts, settings) under this root, mounted at /profile in its chats' containers." },
	{ key: "PROFILE_TEMPLATE", group: "Agent", type: "text", def: "",
	  help: "A directory copied into a key's profile the first time it is created, e.g. a curated set of skills. Empty starts profiles with only your default model." },
	{ key: "SHARED_ROOT", group: "Agent", type: "text", def: join(GATEWAY_DIR, "shared"),
	  help: "Folder of shared bundles. Each subfolder is a bundle laid out like a Pi package — skills/, extensions/, prompts/ — mounted read-only into the containers of the keys it is granted to. Users cannot change a bundle, but see edits to it on their next /reload." },
	{ key: "SHARED_BUNDLES", group: "Agent", type: "text", def: "base",
	  help: "Bundles and library extensions every key gets unless it has its own list: comma-separated names, * for all of them, or empty for none. A key's own list is set on the Extensions page (Access tab) or the API keys page, and an agent can have its own on top of its key's." },
	{ key: "IMAGE_AUTO_PRUNE", group: "Containers", type: "bool", def: true,
	  help: "Keep Docker's disk use down on its own: after an image build, and every few hours, remove the images that nothing uses (a rebuild's superseded builds and the saved states of containers that are gone). It never touches an image a container or key uses, the default image, or a container itself; the Images tab's clean up lists the bigger options for you to choose." },
	{ key: "PLAYGROUND_ENABLED", group: "Agent", type: "bool", def: true,
	  help: "Allow the dashboard's Playground: a chat with any key's agent from the dashboard. It runs real sessions as that key or agent (their limits and spend apply, and the agent can use its tools), so it needs a dashboard password. Off refuses it." },
	{ key: "EXTENSIONS_ENABLED", group: "Agent", type: "bool", def: true,
	  help: "Allow installing Pi extensions from the dashboard onto this host (Extensions page, Library tab), for granting to keys and agents. The install runs the host's npm or git with install scripts off by default; the code itself only runs in containers. Needs a dashboard password. Off refuses installs and updates." },
	{ key: "EXTENSIONS_ROOT", group: "Agent", type: "text", def: join(GATEWAY_DIR, "extensions"),
	  help: "Where the extension library lives: one subfolder per installed package, mounted read-only into the containers of the keys and agents it is granted to. Backed up with the rest." },
	{ key: "EXTENSION_MAX_BYTES", group: "Limits", type: "int", def: 200 * 1024 * 1024, min: 1024 * 1024,
	  help: "The most one library extension (with its dependencies) may take on disk, in bytes. A bigger install is removed again." },
	{ key: "FILE_UPLOAD_MAX_BYTES", group: "Limits", type: "int", def: 1024 * 1024 * 1024, min: 0,
	  help: "Largest single file that can be uploaded into a key's workspace over /v1/piper/files or the dashboard, in bytes. 0 means no limit beyond the workspace's own." },
	{ key: "WORKSPACE_MAX_BYTES", group: "Limits", type: "int", def: 0, min: 0,
	  help: "Largest a key's workspace may grow to, in bytes. Past it, new chats get the workspace read-only until it is trimmed. 0 means no limit." },
	{ key: "EXTERNAL_HISTORY_MESSAGE_MAX_BYTES", group: "Limits", type: "int", def: 32 * 1024, min: 1024,
	  help: "The most one prior message in a conversation may take (as UTF-8 bytes) when chatting with an external OpenAI-compatible model from the client portal or the dashboard Playground. Those chats have no server-side session, so the whole conversation is resent on every turn -- a long reply or a large pasted block can hit this on a long-running chat." },
	{ key: "PROFILE_MAX_BYTES", group: "Agent", type: "int", def: 100 * 1024 * 1024, min: 0,
	  help: "Largest a key's profile may grow to, in bytes. Uploads past it are refused, and a profile already over it is mounted read-only until it is trimmed. 0 means no limit." },
	{ key: "CONTAINER_IMAGE", group: "Containers", type: "text", def: "piper-agent",
	  help: "The image every chat's container starts from, built with ./piper.sh image. Changing it recreates a chat's container on its next start; what the agent installed in the old one is lost, its workspace, profile and session are not." },
	{ key: "CONTAINER_NETWORK", group: "Containers", type: "enum", options: ["internet", "none", "open"], def: "internet",
	  help: "What a container can reach. internet: the internet, but not this machine (so not the gateway or dashboard), not your LAN, not cloud metadata addresses, and not other containers; the gateway installs the firewall rules for that, and refuses to start chats if it cannot. none: no network at all. open: the network with no rules, so a container can reach this machine and your LAN, which includes this dashboard; set a dashboard password first. Applies to a chat's next start." },
	{ key: "CONTAINER_ALLOW", group: "Containers", type: "text", def: "", validate: (text) => void parseAllow(text, { strict: true }),
	  help: "Private-network endpoints containers may reach even under internet, as host or host:port separated by spaces, e.g. 192.168.1.50:4000. The endpoints of the models in the container models.json are allowed automatically." },
	{ key: "CONTAINER_PI_DIR", group: "Containers", type: "text", def: join(GATEWAY_DIR, "container-pi"),
	  help: "Folder with the Pi configuration for containers: a models.json (models the containers' Pi calls directly, with their keys) and a settings.json (the default model). Separate from your own ~/.pi/agent. Edited on this page." },
	{ key: "CONTAINER_MOUNTS", group: "Containers", type: "text", def: "", validate: (text) => void parseContainerMounts(text, { strict: true }),
	  help: "Host folders to make visible, read-only, in every container, as host or host:container separated by spaces, e.g. /opt/tools. For tools that are not in the image. A folder that is or contains something protected (the gateway's folders, your ~/.pi/agent, /root's secrets, an engine socket) is refused. Applies to a chat's next start." },
	{ key: "CONTAINER_TZ", group: "Containers", type: "text", def: "", validate: (text) => void validTimeZone(text, { strict: true }),
	  help: "The timezone every container's clock and date commands use, as an IANA name like Europe/Warsaw. Empty leaves a container on UTC, the image's own default. Needs the image rebuilt with ./piper.sh image (it installs tzdata) and, like CONTAINER_NETWORK, applies to a chat's next start -- a container already running keeps whatever it started with." },
	{ key: "KEY_MAX_SESSIONS", group: "Limits", type: "int", def: 16, min: 0,
	  help: "Live sessions one API key may hold at once. Past it, that key's least recently used idle session is closed; if all are busy the request is refused with 429. 0 means no limit. A key can override it on the API keys page." },
	{ key: "KEY_DAILY_SPEND_USD", group: "Limits", type: "float", def: 0, min: 0,
	  help: "Most one API key may spend per local day, in US dollars, counted from the gateway's own metering. Checked before every model call, so a long agent run stops when it crosses the line. 0 means no limit. A key can override it. GATEWAY_API_KEY is exempt." },
	{ key: "KEY_ALLOWED_MODELS", group: "Limits", type: "text", def: "", validate: (text) => void parseModelPatterns(text),
	  help: "Models every API key may use, as provider/model patterns separated by commas, with * matching anything: local-openai/*, github-copilot/gpt-5-mini. Empty allows every model. A key can have its own list, set in its detail view on the Profiles page. GATEWAY_API_KEY may always use every model." },
	{ key: "CONTAINER_MEMORY_MB", group: "Limits", type: "int", def: 2048, min: 0,
	  help: "Memory for one chat's container, everything in it included, with no swap. Past it the kernel kills processes in that container only. 0 means no limit." },
	{ key: "CONTAINER_PIDS", group: "Limits", type: "int", def: 512, min: 0,
	  help: "Processes and threads one chat's container may run at once, so a fork bomb stays inside it. 0 means no limit." },
	{ key: "CONTAINER_CPUS", group: "Limits", type: "float", def: 2, min: 0,
	  help: "CPU cores one chat's container may use, e.g. 0.5 or 2. 0 means no limit." },
	{ key: "STREAM_KEEPALIVE_MS", group: "Sessions", type: "duration", def: 15000, min: 0,
	  help: "How often a streamed reply sends an SSE comment line (invisible to clients) while the agent works. A long silent wait, such as an orchestrator waiting on a colleague for minutes, otherwise lets a proxy or client time out and drop the connection, and a dropped connection stops the whole turn including the colleague. 0 turns it off." },
	{ key: "STREAM_TOOL_ACTIVITY", group: "Sessions", type: "bool", def: false,
	  help: "Show what the agent is doing — each tool it runs, with its command or file — in the reply's reasoning stream (reasoning_content), which clients such as Open WebUI show as \"Thinking\". Off keeps reasoning to the model's own thoughts. Applies from the next request." },
	{ key: "SPEED_HISTORY_DAYS", group: "Logging", type: "int", def: 14, min: 0,
	  help: "How many days of model speed (prompt processing and generation, in tokens per second, per model) the Overview keeps. Only model names, token counts and times are stored, never the conversation. 0 keeps no history; the live figures per session still work." },
	{ key: "ACCESS_LOG", group: "Logging", type: "bool", def: true,
	  help: "Write one line per request to stderr." },
	{ key: "FALLBACK_MODEL", group: "Fallback", type: "model", def: "",
	  help: "provider/model to switch a session to when the active model fails with a quota or exhausted-retry error, e.g. opencode-go/deepseek-v4.1-flash. Empty disables fallback. Validated against the live catalogue." },
	{ key: "FALLBACK_MODE", group: "Fallback", type: "enum", options: ["session", "request", "cooldown"], def: "session",
	  help: "session: stay on the fallback until the session ends. request: try the primary again on the next request. cooldown: retry the primary once the cooldown below has passed." },
	{ key: "FALLBACK_COOLDOWN_MS", group: "Fallback", type: "duration", def: 300000, min: 0,
	  help: "How long to stay on the fallback before retrying the primary, in cooldown mode." },
	{ key: "CONTAINER_DISK_MB", group: "Containers", type: "int", def: 0, min: 0,
	  help: "Warn when one chat's container has written more than this to its own filesystem (what the agent installed and downloaded). It is a warning only; the workspace and profile have their own limits. 0 turns it off." },
	{ key: "DISK_FREE_WARN_MB", group: "Containers", type: "int", def: 5120, min: 0,
	  help: "Warn, on the dashboard and by alert, when the disk Docker keeps its data on has less than this much free. 0 turns it off." },
	{ key: "ALERT_WEBHOOK_URL", group: "Containers", type: "text", def: "", sensitive: true, validate: (text) => void parseWebhookUrl(text),
	  help: "A URL that gets a JSON POST when something needs a person: Docker unreachable, the firewall rules missing, low disk, a container killed for memory, a gateway that stopped answering (the watchdog installed by deploy.sh --systemd). The body has text and content fields, so Slack and Discord webhooks work as they are. Empty turns alerts off." },
	{ key: "TERMINAL_ENABLED", group: "Containers", type: "bool", def: true,
	  help: "Allow the dashboard's terminal: an interactive root shell in a running container (Containers → Terminal, or the terminal button on a container's row). It needs a dashboard password and every open and close is recorded in the audit log. Off refuses all terminals." },
	{ key: "TERMINAL_IDLE_MS", group: "Containers", type: "duration", def: 15 * 60 * 1000, min: 0,
	  help: "Close a terminal after this long without anything typed. 0 never closes an idle terminal." },
	{ key: "TERMINAL_MAX_SESSIONS", group: "Containers", type: "int", def: 4, min: 1, max: 64,
	  help: "How many terminals may be open at once, in all." },
	{ key: "LIVE_VIEW_ENABLED", group: "Containers", type: "bool", def: true,
	  help: "Allow the dashboard's live view of a running chat (what the agent is saying and doing, with an interrupt button and a transcript download). It shows conversations, so it needs a dashboard password; every watch and interrupt is recorded in the audit log. Off refuses all of it." },
	{ key: "SPAWN_TIMEOUT_MS", group: "Containers", type: "duration", def: 60_000, min: 1000,
	  help: "How long Pi may take to start in its container and answer its first command. A chat whose container is slow to start (a cold image pull, a loaded host) fails with a clear message once this passes, instead of hanging." },
	{ key: "PI_COMMAND_TIMEOUT_MS", group: "Containers", type: "duration", def: 30_000, min: 0,
	  help: "How long Pi may take to acknowledge one RPC command (get the state, abort, switch model) once it has already started. This is a protocol round-trip, not the time an agent's own turn may run, so it can stay short; Pi that does not answer in time is treated as stuck, which frees the chat for the next request instead of leaving it stuck too. 0 turns this off." },
	{ key: "PI_IDLE_TIMEOUT_MS", group: "Containers", type: "duration", def: 20 * 60 * 1000, min: 0,
	  help: "While a turn is running or a command is waiting, Pi must write something (even an unrelated event) within this long or it is treated as wedged and the chat fails over, freeing its slot. A real long-running tool call almost always produces some activity well before this; raise it for workloads that go fully silent for a long stretch. 0 turns this off (not recommended: a wedged Pi then pins its session forever)." },
	{ key: "EXPORT_MAX_BYTES", group: "Agent", type: "int", def: 20 * 1024 * 1024, min: 1024 * 1024, max: 64 * 1024 * 1024,
	  help: "The most an agent's exported profile (instructions, settings, skills, extensions, prompts) or an imported bundle may hold, in bytes. Larger ones are refused." },
	{ key: "TEMPLATE_MAX_BYTES", group: "Agent", type: "int", def: 5 * 1024 * 1024, min: 64 * 1024, max: 32 * 1024 * 1024,
	  help: "The most a saved agent template may hold, in bytes. A template is a copy of an agent's profile kept in the database." },
	{ key: "DELEGATE_ENABLED", group: "Agent", type: "bool", def: true,
	  help: "Let agents that are switched to delegate hand work to the other agents of the same key (the piper_delegate tool). Off removes the tools and refuses every hand-off. A hand-off is a whole turn on the other agent, counted against the key like any chat." },
	{ key: "DELEGATE_MAX_DEPTH", group: "Agent", type: "int", def: 3, min: 1, max: 8,
	  help: "How many hand-offs may be chained: an agent delegating to one that delegates again counts 2. An agent is never asked to work for itself or for anyone already in the chain." },
	{ key: "DELEGATE_PROGRESS", group: "Agent", type: "enum", options: ["off", "tools", "full"], def: "full",
	  help: "Show what a colleague is doing while an agent waits for it, in the waiting agent's reasoning stream (what Open WebUI shows as \"Thinking\"). tools: each tool the colleague runs, when it starts and fails, and its final status. full: also a sign of life when it is quiet for a while (and, with DELEGATE_MESSAGES = thinking, the first line of each message). A colleague's own colleagues show indented. off: the reply stays silent until the colleague answers." },
	{ key: "DELEGATE_MESSAGES", group: "Agent", type: "enum", options: ["chat", "thinking", "off"], def: "chat",
	  help: "What a colleague writes while an agent waits for it. chat: each finished message appears in the waiting agent's reply as \"(name): message\", so the person reads the colleague as it works (a colleague's own colleagues as \"(name › other): …\"). thinking: only the first line of each message, in the reasoning stream with the tool calls. off: not shown. An agent can override this for itself (Endpoints → edit). Tool calls always go to the reasoning stream (DELEGATE_PROGRESS). Jobs and hand-offs never put them in their result." },
	{ key: "DELEGATE_TIMEOUT_MS", group: "Agent", type: "duration", def: 10 * 60 * 1000, min: 10_000,
	  help: "How long one hand-off may take before the calling agent is told it timed out and the colleague's turn is stopped." },
	{ key: "TEAM_MAX_STEPS", group: "Agent", type: "int", def: 6, min: 1, max: 20,
	  help: "The most steps a team (a chain of agents on its own endpoint) may have." },
	{ key: "AGENT_MAX_PER_KEY", group: "Agent", type: "int", def: 50, min: 1, max: 1000,
	  help: "The most agent endpoints one key may have. Each opens its own listening port from AGENT_PORT_RANGE, so an unbounded number of them can exhaust it; raise this if a key genuinely needs more." },
	{ key: "TEAM_MAX_PER_KEY", group: "Agent", type: "int", def: 50, min: 1, max: 1000,
	  help: "The most teams one key may have, for the same reason as AGENT_MAX_PER_KEY: each opens its own port." },
	{ key: "AGENT_MEMORY_ENABLED", group: "Agent", type: "bool", def: true,
	  help: "Let a chat remember notes (piper_remember, piper_recall, piper_memories) that survive across its own chats and containers: a key's own chats share one set, and so does a named agent's (its own, or its key's, chosen when it is created). Off removes the tools and refuses every call; notes already written are kept, ready the moment this is back on." },
	{ key: "MEMORY_MAX_ENTRIES", group: "Agent", type: "int", def: 200, min: 1, max: 10_000,
	  help: "The most notes one memory (a key's, or a named agent's) may hold. A new name over the cap is refused; updating an existing one is always allowed, so an agent is never stuck — only the operator can clear old notes (Memory)." },
	{ key: "MEMORY_MAX_NAME_BYTES", group: "Agent", type: "int", def: 100, min: 1, max: 1000,
	  help: "The longest a note's name may be, in bytes. Over it, piper_remember is refused." },
	{ key: "MEMORY_MAX_VALUE_BYTES", group: "Agent", type: "int", def: 4000, min: 1, max: 65536,
	  help: "The longest one note's content may be, in bytes. Over it, piper_remember is refused." },
	{ key: "MEMORY_LOOKUP_LIMIT", group: "Agent", type: "int", def: 20, min: 1, max: 200,
	  help: "The most notes piper_memories returns for one search, newest first, so a broad query cannot dump a whole memory into context at once." },
	{ key: "COMPACT_AT_PERCENT", group: "Agent", type: "int", def: 0, min: 0, max: 95,
	  help: "Force every agent to auto-compact once its context reaches this percentage full, instead of Pi's own flat 16384-token reserve. 0 turns this off and leaves Pi's own default alone. Pi has one reserveTokens per profile, not one per model, so this is computed against the smallest context window among available models -- conservative: compaction fires no later than this percentage for any model that profile might use, never later. Written into every profile's settings.json; recomputed whenever this changes or the model catalogue reloads, so a model added later is covered too. A hand-set compaction value is overwritten while this is on." },
	{ key: "COMPACT_KEEP_RECENT_TOKENS", group: "Agent", type: "int", def: 0, min: 0,
	  help: "How much of the most recent conversation compaction always keeps verbatim (never summarized), in tokens. 0 leaves Pi's own default (20000) alone. Only takes effect together with COMPACT_AT_PERCENT &gt; 0 -- it's written into the same managed settings.json entry." },
	{ key: "KNOWLEDGE_ENABLED", group: "Knowledge", type: "bool", def: true,
	  help: "Let every chat search and read the knowledge base (piper_knowledge_search, piper_knowledge_read) — whatever has been gathered into it, by RSS or anything else that feeds it later. Read and search only: writing and deleting stay the operator's, on the Knowledge page. Off removes the tools and refuses every call; what is stored is kept." },
	{ key: "KNOWLEDGE_LOOKUP_LIMIT", group: "Knowledge", type: "int", def: 20, min: 1, max: 200,
	  help: "The most entries piper_knowledge_search returns for one search, newest first, so a broad query cannot dump the whole knowledge base into context at once." },
	{ key: "KNOWLEDGE_RETENTION_DAYS", group: "Knowledge", type: "int", def: 90, min: 0, max: 3650,
	  help: "How long a knowledge entry is kept before it is purged, in days. 0 keeps everything." },
	{ key: "RSS_ENABLED", group: "Knowledge", type: "bool", def: true,
	  help: "Poll RSS feeds and extract their articles into the knowledge base (Knowledge → Feeds). Off stops polling and extraction; it does not affect KNOWLEDGE_ENABLED, so agents can still read what has already been gathered." },
	{ key: "RSS_POLL_MIN_INTERVAL_MS", group: "Knowledge", type: "duration", def: 5 * 60 * 1000, min: 60_000,
	  help: "The least time between two polls of the same feed, whatever its own interval says. Stops a mistyped interval from hammering a site." },
	{ key: "RSS_MAX_FEEDS", group: "Knowledge", type: "int", def: 100, min: 1, max: 1000,
	  help: "The most RSS feeds that may be added." },
	{ key: "RSS_MAX_PARALLEL_EXTRACTIONS", group: "Knowledge", type: "int", def: 2, min: 1, max: 16,
	  help: "How many articles may be fetched and cleaned at once, in all. Each is a whole agent turn in its own container." },
	{ key: "RSS_EXTRACT_TIMEOUT_MS", group: "Knowledge", type: "duration", def: 5 * 60 * 1000, min: 10_000,
	  help: "How long one article's fetch-and-clean turn may take before it is stopped and marked failed." },
	{ key: "RSS_DEFAULT_AGENT", group: "Knowledge", type: "text", def: "",
	  help: "The agent that fetches and cleans articles for a feed that names none of its own: its id, from Agent endpoints. It needs a way to fetch a web page (an extension such as a web-access tool) — configure that on the agent itself, the same as any other agent." },
	{ key: "RSS_MAX_ARTICLE_BYTES", group: "Knowledge", type: "int", def: 50_000, min: 1000, max: 1_000_000,
	  help: "The most one extracted article's text may hold, in bytes. Longer is truncated, not refused: this is the pipeline's own output, not untrusted input." },
	{ key: "RSS_AUTO_UNBLOCK", group: "Knowledge", type: "bool", def: true,
	  help: "When a site seems to be blocking the fetch (a 403, Cloudflare, a CAPTCHA), let the agent try once more in the same turn — a cache, the Wayback Machine, a search for the same report elsewhere, or whatever else its tools allow — before an entry is marked blocked. Off marks it blocked on the first such reply instead." },
	{ key: "NOTEBOOK_ENABLED", group: "Notebook", type: "bool", def: true,
	  help: "The client portal's notebooks (upload or link sources, ask grounded questions with citations, generate summaries). Off hides the feature; nothing already stored is deleted." },
	{ key: "EMBEDDING_URL", group: "Embeddings", type: "text", def: "https://api.openai.com/v1/embeddings",
	  help: "An OpenAI-compatible embeddings endpoint, called directly by the gateway (not through a container) to turn text into vectors for similarity search — the one host-side exception, since it is a fixed, operator-configured address, not untrusted content. Shared infrastructure, not a Notebook-only setting: Notebooks' own grounded Q&A uses it, and so does agent memory's semantic search (piper_memories), once EMBEDDING_API_KEY is set — each independently of whether the other feature is even on." },
	{ key: "EMBEDDING_MODEL", group: "Embeddings", type: "text", def: "text-embedding-3-small",
	  help: "The embedding model named in each call to EMBEDDING_URL." },
	{ key: "EMBEDDING_API_KEY", group: "Embeddings", type: "secret", def: "", sensitive: true,
	  help: "Bearer credential for EMBEDDING_URL. Also what turns semantic memory search on: empty, piper_memories matches names and content literally; set, it also ranks by meaning — regardless of NOTEBOOK_ENABLED." },
	{ key: "NOTEBOOK_SOURCE_MAX_BYTES", group: "Notebook", type: "int", def: 20 * 1024 * 1024, min: 10_000,
	  help: "The most one uploaded source file may be." },
	{ key: "NOTEBOOK_MAX_SOURCES", group: "Notebook", type: "int", def: 50, min: 1, max: 1000,
	  help: "The most sources one notebook may hold, so extraction and embedding cost stays bounded." },
	{ key: "NOTEBOOK_EXTRACT_TIMEOUT_MS", group: "Notebook", type: "duration", def: 5 * 60 * 1000, min: 10_000,
	  help: "How long one source's read-and-clean turn may take before it is stopped and marked failed. A large or scanned PDF may need a tool install plus OCR inside its turn, which can take longer than a plain web page — raise this if extraction is timing out rather than failing with a clear error." },
	{ key: "PACKAGES_ENABLED", group: "Containers", type: "bool", def: true,
	  help: "Allow installing Pi packages and MCP servers into a key's or agent's profile from the dashboard (Profiles). They run third-party code in that agent's container, so it needs a dashboard password. Off refuses all of it." },
	{ key: "JOBS_ENABLED", group: "Jobs", type: "bool", def: true,
	  help: "Run jobs: scheduled and webhook-triggered runs of an agent, and asynchronous requests through POST /v1/piper/jobs. Off stops the scheduler and refuses new runs; what is queued stays." },
	{ key: "JOBS_MAX_PARALLEL", group: "Jobs", type: "int", def: 2, min: 1, max: 16,
	  help: "How many job runs may be going at once, in all. A run is a whole agent turn in its own container, so each uses memory and model quota." },
	{ key: "JOBS_MIN_INTERVAL_MS", group: "Jobs", type: "duration", def: 5 * 60 * 1000, min: 0,
	  help: "The least time between two webhook triggers of the same job (a faster one is answered 429). It stops a misbehaving caller from running an agent in a loop. 0 allows any rate." },
	{ key: "JOBS_MAX_PER_KEY", group: "Jobs", type: "int", def: 20, min: 1, max: 1000,
	  help: "How many runs one key may have waiting or running at once, counting its schedules, triggers and API submissions." },
	{ key: "JOBS_RESULT_DAYS", group: "Jobs", type: "int", def: 30, min: 1, max: 3650,
	  help: "How long a finished run and its result text are kept, in days." },
	{ key: "JOBS_MAX_FAILURES", group: "Jobs", type: "int", def: 3, min: 0, max: 100,
	  help: "How many scheduled runs of one job may fail in a row (error, timeout, or a key/agent that no longer works) before the job is switched off and the owner is told. Turning the job on again resets the count. 0 never switches a job off." },
	{ key: "JOBS_NOTIFY_ALERTS", group: "Jobs", type: "bool", def: true,
	  help: "Also send a job's result (when its notify setting asks for it) and every automatic switch-off to the alert webhook (Settings → Containers → Alerts). Results always wait in the chat inbox as well." },
	{ key: "AGENT_JOBS_DAILY_COST", group: "Jobs", type: "float", def: 1, min: 0,
	  help: "The most a schedule an agent made for itself may spend in any 24 hours (the cost the runs report). Over it, further scheduled runs are skipped and the owner is told once. 0 means no cap. The operator can set a different cap on a job; the agent cannot." },
	{ key: "AGENT_JOBS_ENABLED", group: "Jobs", type: "bool", def: true,
	  help: "Let an agent create, list, run and remove its own schedules through its chat, on top of the per-agent switch (like hand-offs). A task lives on the gateway, so it runs on its schedule whether or not any container is up: each run starts the agent's container again. Off removes the tools and refuses every call; schedules already made are paused, not deleted, and resume by themselves if this is switched back on." },
	{ key: "AGENT_JOBS_MAX_PER_AGENT", group: "Jobs", type: "int", def: 10, min: 1, max: 200,
	  help: "How many schedules one agent may create for itself. The cap is on the agent's own schedules only; the operator's Jobs page ones do not count and the agent cannot see or change them." },
	{ key: "PORTAL_JOBS_MAX_PER_KEY", group: "Jobs", type: "int", def: 20, min: 1, max: 200,
	  help: "How many jobs one key may create for itself from the client portal's own Jobs page. The cap is on jobs a key made there; the operator's Jobs page and an agent's own schedules do not count against it." },
	{ key: "KANBAN_ENABLED", group: "Kanban", type: "bool", def: true,
	  help: "Let a key create task cards from the client portal's task board, each run at once by the agent it names. Off hides the board's actions and refuses new cards and answers; cards already made stay visible." },
	{ key: "KANBAN_MAX_PARALLEL", group: "Kanban", type: "int", def: 2, min: 1, max: 16,
	  help: "How many task cards may be actively running (In Progress) at once, in all. A card is a whole agent turn in its own container, so each uses memory and model quota, the same role JOBS_MAX_PARALLEL plays for Jobs." },
	{ key: "KANBAN_MAX_PER_KEY", group: "Kanban", type: "int", def: 50, min: 1, max: 1000,
	  help: "How many task cards one key may have in total (any column, including Done) before it must delete some." },
	{ key: "KANBAN_RESULT_DAYS", group: "Kanban", type: "int", def: 30, min: 1, max: 3650,
	  help: "How long a Done card and its event timeline are kept before they are purged, in days." },
	{ key: "KANBAN_TIMEOUT_MS", group: "Kanban", type: "duration", def: 20 * 60 * 1000, min: 10_000, max: 2 * 60 * 60_000,
	  help: "How long one task card's turn may run before it is stopped and marked Done/error -- a card with no live user to notice a runaway task needs its own time limit, fixed gateway-wide rather than per-card." },
	{ key: "SELF_IMPROVE_ENABLED", group: "Self-improvement", type: "bool", def: true,
	  help: "Master switch for self-improvement: a key or agent whose own \"self-improve\" switch is on (API Keys page, an agent's edit panel -- off by default for every one) collects what it could learn from (thumbs in the client portal, moments in its conversations, failed task cards and job runs). On the portal's Improvements page a person picks which of those to reflect on; the run proposes memory notes, skills or AGENTS.md changes, and nothing is applied until approved there. Off stops collecting and reflecting and hides the feedback buttons; proposals already made stay." },
	{ key: "SELF_IMPROVE_AUTO_REFLECT", group: "Self-improvement", type: "bool", def: false,
	  help: "Also reflect on its own, every SELF_IMPROVE_INTERVAL_MS, on everything collected -- without anyone picking first (what it proposes still waits for approval). Off (the default): items only collect, and a run happens when a person starts one from the Improvements page." },
	{ key: "SELF_IMPROVE_INTERVAL_MS", group: "Self-improvement", type: "duration", def: 24 * 60 * 60 * 1000, min: 10 * 60_000, max: 30 * 24 * 60 * 60_000,
	  help: "With SELF_IMPROVE_AUTO_REFLECT on: how often each opted-in key or agent reflects on what it collected. A run with nothing new is skipped and costs nothing." },
	{ key: "SELF_IMPROVE_TIMEOUT_MS", group: "Self-improvement", type: "duration", def: 10 * 60 * 1000, min: 30_000, max: 60 * 60_000,
	  help: "How long one reflection run may take before it is stopped." },
	{ key: "SELF_IMPROVE_MAX_PROPOSALS", group: "Self-improvement", type: "int", def: 5, min: 1, max: 20,
	  help: "The most improvements one reflection run may propose." },
	{ key: "SELF_IMPROVE_FROM_CHATS", group: "Self-improvement", type: "bool", def: true,
	  help: "Also learn from conversations, not just from thumbs: for a key or agent with self-improvement on, each exchange a person has with it (the API, the portal, Signal -- never jobs, task cards or hand-offs) is kept for SELF_IMPROVE_TRANSCRIPT_DAYS, and each reflection run picks out the moments worth learning from -- a correction (\"no, I meant…\"), the same request asked again, failing tools, thanks -- without asking the model, then reflects on just those. Off keeps no conversations at all." },
	{ key: "SELF_IMPROVE_TRANSCRIPT_DAYS", group: "Self-improvement", type: "int", def: 7, min: 1, max: 90,
	  help: "How long the conversations kept for self-improvement are kept, in days, used or not." },
	{ key: "SELF_IMPROVE_MAX_PENDING", group: "Self-improvement", type: "int", def: 20, min: 1, max: 200,
	  help: "A key or agent with this many proposals still waiting for a decision does not reflect again until some are approved or rejected -- so an unattended agent cannot pile up runs (and their cost) nobody is reviewing." },
	{ key: "SIGNAL_ENABLED", group: "Signal", type: "bool", def: false, restart: true,
	  help: "Run a signal-cli daemon for SIGNAL_PHONE_NUMBER so an agent (or a plain key, with its own can_signal switch) can link a phone number and carry on a Signal conversation with it. Off runs no daemon and refuses every call. Needs signal-cli installed and that number already registered and verified on the host -- see DEPLOYMENT.md." },
	{ key: "SIGNAL_CLI_PATH", group: "Signal", type: "text", def: "signal-cli",
	  help: "The signal-cli executable to run. Blank-defaults to whatever \"signal-cli\" resolves to on PATH." },
	{ key: "SIGNAL_PHONE_NUMBER", group: "Signal", type: "text", def: "", restart: true,
	  help: "Piper's own Signal number, in +E.164 form (e.g. +15551234567). Must already be registered and verified with signal-cli outside Piper; Piper only ever drives an already-registered account's daemon mode, it never registers or verifies one." },
	{ key: "SIGNAL_CLI_DATA_DIR", group: "Signal", type: "text", def: "", restart: true,
	  help: "signal-cli's own config/data directory (its --config), if not the default (~/.local/share/signal-cli). Blank uses signal-cli's own default." },
	{ key: "SIGNAL_MAX_CONTACTS_PER_SCOPE", group: "Signal", type: "int", def: 5, min: 1, max: 100,
	  help: "How many phone numbers one agent (or one key with no agent) may link for itself." },
	{ key: "SIGNAL_MAX_NEW_CONTACTS_PER_DAY", group: "Signal", type: "int", def: 20, min: 1, max: 1000,
	  help: "How many new phone numbers may be linked, gateway-wide, in any 24 hours -- a brake on Piper's own Signal number being used to message a lot of strangers in a short time, however it happens." },
	{ key: "SIGNAL_MAX_GROUPS_PER_SCOPE", group: "Signal", type: "int", def: 5, min: 1, max: 100,
	  help: "How many Signal groups one agent (or one key with no agent) may link for itself. Separate from SIGNAL_MAX_CONTACTS_PER_SCOPE, so linking groups can't silently eat into the numbers cap or vice versa." },
	{ key: "SIGNAL_MAX_NEW_GROUPS_PER_DAY", group: "Signal", type: "int", def: 20, min: 1, max: 1000,
	  help: "How many new Signal groups may be linked, gateway-wide, in any 24 hours -- the group equivalent of SIGNAL_MAX_NEW_CONTACTS_PER_DAY." },
	{ key: "SIGNAL_IMAGE_MAX_BYTES", group: "Signal", type: "int", def: 8 * 1024 * 1024, min: 10_000,
	  help: "The most one image attached to an inbound Signal message may take, as the file signal-cli already downloaded. A bigger one is left unread (the agent is told it arrived but was too large), not fetched partially." },
	{ key: "SIGNAL_SESSION_MAX_AGE_DAYS", group: "Signal", type: "int", def: 14, min: 0, max: 365,
	  help: "A Signal conversation never ends on its own the way a web chat does, so its session can live for months. Past this many days, the next message rotates it: a short handoff note (what's worth remembering, in a few bullet points) is pulled from the old session, which then ends, and a fresh one starts carrying that note forward. 0 turns rotation off -- Pi's own compaction (COMPACT_AT_PERCENT) still bounds any one session's size either way, this only bounds its age." },
	{ key: "SIGNAL_PROGRESS_UPDATES", group: "Signal", type: "bool", def: false,
	  help: "On a long, tool-calling task, send each piece of what the agent actually says -- not its internal \"thinking\", the spoken segments a turn can produce between tool calls -- to Signal as its own message as soon as it's done, instead of staying silent until the one final reply. Off by default: a chatty tool-calling task can mean several messages instead of one." },
	{ key: "SIGNAL_RESET_ON_IDLE", group: "Signal", type: "bool", def: true,
	  help: "A Signal conversation never gets a \"+ New chat\" the way a web chat does, so without this its context can only grow, turn after turn, for as long as the number stays linked. On, a gap since the last message longer than SESSION_IDLE_MS (the same idle timeout that already hibernates any other session) starts the next message completely fresh instead of resuming -- the same way a web chat that's gone idle that long would be gone anyway, except a Signal conversation otherwise has nothing that ever ends it that way. Off, only SIGNAL_SESSION_MAX_AGE_DAYS (which carries a short handoff note forward instead of forgetting outright) ever resets one." },
	{ key: "COMFYUI_ENABLED", group: "ComfyUI", type: "bool", def: false,
	  help: "Let an agent (or a plain key with no agent, via its own can_generate_image switch) generate or edit an image through a ComfyUI server, picked from the client portal's target dropdown like a model, with no agent and no Pi session behind it. Off hides every workflow and refuses every call. The workflows themselves are managed below, not here." },
	{ key: "COMFYUI_BASE_URL", group: "ComfyUI", type: "text", def: "http://192.168.1.18:8188/", validate: (text) => void parseComfyUiBaseUrl(text),
	  help: "Your ComfyUI server's address. A fixed, operator-configured address, like an external model's own endpoint -- it is never checked against the private/loopback blocklist that applies to a client-supplied image URL, since that blocklist exists for the opposite case (an untrusted address a request asked the gateway to fetch), not an address you configured yourself." },
	{ key: "COMFYUI_TIMEOUT_MS", group: "ComfyUI", type: "duration", def: 180_000, min: 10_000,
	  help: "How long one image may take -- submit, queue, sample and save all included -- before it is given up on as timed out." },
	{ key: "AGENT_PORT_RANGE", group: "Containers", type: "text", def: "", restart: true, validate: (text) => void parsePortRange(text),
	  help: "Where an agent endpoint's port is picked, as FROM-TO (e.g. 20000-29999), so a firewall can allow just that range. Blank lets the system choose any free port. A port is picked once, when the agent is created, and kept. Applies to agents created afterwards." },
	{ key: "AUDIT_AUTH", group: "Audit", type: "bool", def: true,
	  help: "Record dashboard sign-ins: successful and failed logins, sign-outs, the password being set, changed or cleared, with the address they came from." },
	{ key: "AUDIT_SETTINGS", group: "Audit", type: "bool", def: true,
	  help: "Record every settings change: which setting and old -> new. Secret ones (keys, webhook URL, environment variables) only say that they changed." },
	{ key: "AUDIT_KEYS", group: "Audit", type: "bool", def: true,
	  help: "Record API key create, revoke, delete and limit changes, profile locks and resets, sessions killed from the dashboard, and model reloads." },
	{ key: "AUDIT_OPERATIONS", group: "Audit", type: "bool", def: true,
	  help: "Record what is done to containers, images, agent endpoints and Pi: stop, recreate, update, commands run in a container, image builds, the host Pi update." },
	{ key: "AUDIT_RUNTIME", group: "Audit", type: "bool", def: true,
	  help: "Record things that happen by themselves: a container killed for memory or dead, Docker becoming unreachable or back, limits hit, model fallbacks, a sweep removing something, alerts sent." },
	{ key: "AUDIT_REQUESTS", group: "Audit", type: "bool", def: false,
	  help: "Record one line per chat request: key or agent, session fingerprint, model, status and time. Never the messages. Busy gateways write a lot; retention below keeps it bounded." },
	{ key: "AUDIT_AUTH_FAILURES", group: "Audit", type: "bool", def: false,
	  help: "Record API requests refused for a bad or missing key, one line per address per minute with a count." },
	{ key: "AUDIT_RETENTION_DAYS", group: "Audit", type: "int", def: 90, min: 0,
	  help: "Delete audit rows older than this many days. 0 keeps them for ever." },
	{ key: "AUDIT_MAX_ROWS", group: "Audit", type: "int", def: 50000, min: 0,
	  help: "Keep at most this many audit rows; the oldest go first. 0 means no limit." },
	{ key: "CONTAINER_ENV", group: "Containers", type: "text", def: "", sensitive: true, validate: (text) => void parseContainerEnv(text, { strict: true }),
	  help: "Environment variables to set for Pi in every container, as NAME=value separated by spaces. PATH, HOME, TERM, LANG and anything starting PI_ or PIPER_ are the gateway's and cannot be set here. Applies to a chat's next start." },
	{ key: "WORKSPACE_ROOT", group: "Containers", type: "text", def: join(GATEWAY_DIR, "workspaces"),
	  help: "Each API key gets one workspace under this root, mounted at /workspace in every one of that key's chats, so they share files and the agent's work outlasts any chat." },
	{ key: "ARCHIVE_TTL_MS", group: "Containers", type: "duration", def: 30 * 24 * 60 * 60 * 1000, min: 0,
	  help: "Delete archives (profiles that were reset, workspaces from before the move to containers) older than this. 0 keeps archives forever." },
];

export const specByKey = new Map(SETTINGS_SPEC.map((spec) => [spec.key, spec]));
export const config = {};

export const DURATION_UNITS = { ms: 1, s: 1000, m: 60000, h: 3600000, d: 86400000 };

/** A port range `FROM-TO` as [from, to], null for blank, or an error. */
export function parsePortRange(text) {
	const value = String(text ?? "").trim();
	if (value === "") return null;
	const m = /^(\d{1,5})\s*-\s*(\d{1,5})$/.exec(value);
	if (!m) throw new Error("AGENT_PORT_RANGE: write it as FROM-TO, e.g. 20000-29999");
	const [from, to] = [Number(m[1]), Number(m[2])];
	if (from < 1024 || to > 65535 || from > to) throw new Error("AGENT_PORT_RANGE: ports must be between 1024 and 65535, and FROM not above TO");
	return [from, to];
}

/** A webhook URL as a URL, or an error. Blank is fine: alerts are then off. */
export function parseWebhookUrl(text) {
	const value = String(text ?? "").trim();
	if (value === "") return "";
	let url;
	try {
		url = new URL(value);
	} catch {
		throw new Error("ALERT_WEBHOOK_URL: not a URL");
	}
	if (url.protocol !== "http:" && url.protocol !== "https:") throw new Error("ALERT_WEBHOOK_URL: must be an http or https URL");
	return url.href;
}

/** A ComfyUI base URL as a URL, or an error. Deliberately no private-range/SSRF check: this is an
 * operator-configured, trusted address (the same tier as ALERT_WEBHOOK_URL or an external model's own
 * endpoint), not a client-supplied one -- it is routinely expected to be on the LAN. */
export function parseComfyUiBaseUrl(text) {
	const value = String(text ?? "").trim();
	if (value === "") return "";
	let url;
	try {
		url = new URL(value);
	} catch {
		throw new Error("COMFYUI_BASE_URL: not a URL");
	}
	if (url.protocol !== "http:" && url.protocol !== "https:") throw new Error("COMFYUI_BASE_URL: must be an http or https URL");
	return url.href;
}

/**
 * A model allow-list as regular expressions: comma-separated `provider/model` patterns where `*`
 * matches anything. Empty means no restriction. A pattern must name a provider and a model, so a
 * typo like "gpt-5" is refused rather than silently matching nothing.
 */
export function parseModelPatterns(text) {
	const parts = String(text ?? "").split(",").map((p) => p.trim()).filter(Boolean);
	return parts.map((p) => {
		if (!/^[^/\s]+\/\S+$/.test(p) && p !== "*") throw new Error(`"${p}" is not a provider/model pattern (e.g. local-openai/* or github-copilot/gpt-5-mini)`);
		return new RegExp(`^${p.split("*").map((x) => x.replace(/[.+?^${}()|[\]\\]/g, "\\$&")).join(".*")}$`);
	});
}

/** Accepts "10m", "24h", "90s", "500ms" or a plain number of milliseconds. */
export function parseDuration(raw) {
	const text = String(raw ?? "").trim().toLowerCase();
	if (/^\d+$/.test(text)) return Number(text);
	const match = /^(\d+(?:\.\d+)?)(ms|s|m|h|d)$/.exec(text);
	if (!match) throw new Error("not a duration (try 10m, 24h, 90s)");
	return Math.round(Number(match[1]) * DURATION_UNITS[match[2]]);
}

/** Human form for the settings form, e.g. 600000 -> "10m". */
export function formatDuration(ms) {
	const n = Number(ms);
	if (!Number.isFinite(n) || n <= 0) return "0";
	const parts = [];
	let left = n;
	for (const [suffix, size] of [["d", 86400000], ["h", 3600000], ["m", 60000], ["s", 1000]]) {
		if (left >= size) {
			parts.push(Math.floor(left / size) + suffix);
			left %= size;
		}
	}
	return parts.join(" ") || n + "ms";
}

/** Coerce and validate a raw value against its spec. Throws with a usable message. */
export function coerceSetting(spec, raw) {
	if (spec.type === "bool") {
		if (typeof raw === "boolean") return raw;
		const text = String(raw ?? "").trim().toLowerCase();
		if (["1", "true", "yes", "on"].includes(text)) return true;
		if (["0", "false", "no", "off", ""].includes(text)) return false;
		throw new Error(`${spec.key} must be true or false`);
	}
	if (spec.type === "enum") {
		const text = String(raw ?? "").trim();
		if (!spec.options?.includes(text)) throw new Error(`${spec.key} must be one of: ${(spec.options ?? []).join(", ")}`);
		return text;
	}
	if (spec.type === "float") {
		const n = Number(String(raw ?? "").trim());
		if (String(raw ?? "").trim() === "" || !Number.isFinite(n)) throw new Error(`${spec.key} must be a number`);
		if (spec.min != null && n < spec.min) throw new Error(`${spec.key} must be at least ${spec.min}`);
		if (spec.max != null && n > spec.max) throw new Error(`${spec.key} must be at most ${spec.max}`);
		return n;
	}
	if (spec.type === "int" || spec.type === "duration") {
		const n = spec.type === "duration" ? parseDuration(raw) : Number(raw);
		if (!Number.isFinite(n) || !Number.isInteger(n)) throw new Error(`${spec.key} must be a whole number`);
		if (spec.min != null && n < spec.min) throw new Error(`${spec.key} must be at least ${spec.min}`);
		if (spec.max != null && n > spec.max) throw new Error(`${spec.key} must be at most ${spec.max}`);
		return n;
	}
	const text = String(raw ?? "");
	spec.validate?.(text);
	return text;
}

export function serializeSetting(spec, value) {
	return spec.type === "bool" ? (value ? "1" : "0") : String(value);
}

export const db = new DatabaseSync(GATEWAY_DB);
// The dashboard, the API, Signal, Kanban and every background scheduler hit this one file
// concurrently. WAL lets readers run alongside the single writer instead of blocking on each
// other's transaction the way the default rollback journal does; busy_timeout gives a write that
// still collides a brief grace period to retry before it fails outright with SQLITE_BUSY.
db.exec("PRAGMA journal_mode = WAL");
db.exec("PRAGMA busy_timeout = 5000");
db.exec(
	"CREATE TABLE IF NOT EXISTS settings (key TEXT PRIMARY KEY, value TEXT NOT NULL, source TEXT NOT NULL, updated_at INTEGER NOT NULL)",
);
// One row per closed session, so spend survives reaping and a restart. Pi reports cost and tokens
// per session and aggregates over compacted-away history too, so these are what was actually
// billed. Kept forever unless you delete rows yourself.
db.exec(
	"CREATE TABLE IF NOT EXISTS spend (id INTEGER PRIMARY KEY AUTOINCREMENT, fingerprint TEXT NOT NULL, " +
		"provider TEXT, model TEXT, cost REAL NOT NULL, input INTEGER NOT NULL, output INTEGER NOT NULL, " +
		"cache_read INTEGER NOT NULL, cache_write INTEGER NOT NULL, requests INTEGER NOT NULL, closed_at INTEGER NOT NULL)",
);
db.exec("CREATE INDEX IF NOT EXISTS spend_closed_at ON spend (closed_at)");
// One row per API key. Only a hash and a short display prefix are kept, so a key that is lost or
// never copied cannot be recovered — issue a new one. See ApiKeyStore for why this hash is a plain
// SHA-256 while the dashboard password's is deliberately slow scrypt.
db.exec(
	"CREATE TABLE IF NOT EXISTS api_keys (id TEXT PRIMARY KEY, name TEXT NOT NULL, prefix TEXT NOT NULL, " +
		"hash TEXT NOT NULL UNIQUE, created_at INTEGER NOT NULL, expires_at INTEGER NOT NULL DEFAULT 0, " +
		"revoked_at INTEGER, last_used_at INTEGER NOT NULL DEFAULT 0)",
);
db.exec("CREATE INDEX IF NOT EXISTS api_keys_hash ON api_keys (hash)");
// Per-key limits, added after the table shipped. NULL means the key follows the gateway default.
export const keyColumns = new Set(db.prepare("PRAGMA table_info(api_keys)").all().map((c) => c.name));
if (!keyColumns.has("max_sessions")) db.exec("ALTER TABLE api_keys ADD COLUMN max_sessions INTEGER");
if (!keyColumns.has("daily_spend")) db.exec("ALTER TABLE api_keys ADD COLUMN daily_spend REAL");
if (!keyColumns.has("shared_bundles")) db.exec("ALTER TABLE api_keys ADD COLUMN shared_bundles TEXT");
if (!keyColumns.has("allowed_models")) db.exec("ALTER TABLE api_keys ADD COLUMN allowed_models TEXT");
// A key's own container settings (memory, cpus, pids, network, image, mounts, env) as JSON; null follows the defaults.
if (!keyColumns.has("container_json")) db.exec("ALTER TABLE api_keys ADD COLUMN container_json TEXT");
// The client portal's own login, as an alternative to pasting the raw key: a username (unique, case-
// insensitively, enforced by the partial index below since most keys never set one) and a scrypt hash
// of a password, the same one-way scheme as the dashboard's own password (see ApiKeyStore).
if (!keyColumns.has("portal_username")) db.exec("ALTER TABLE api_keys ADD COLUMN portal_username TEXT");
if (!keyColumns.has("portal_password_hash")) db.exec("ALTER TABLE api_keys ADD COLUMN portal_password_hash TEXT");
// Lets a chat running as this key directly (no agent endpoint) schedule its own recurring tasks, the
// same capability an agent's own can_schedule column gives an agent. Off by default: unlike a fresh
// agent, an existing key should not silently gain a new capability.
if (!keyColumns.has("can_schedule")) db.exec("ALTER TABLE api_keys ADD COLUMN can_schedule INTEGER NOT NULL DEFAULT 0");
// Same idea as can_schedule, but for linking a Signal phone number to a chat running as this key
// directly. Off by default, same reasoning.
if (!keyColumns.has("can_signal")) db.exec("ALTER TABLE api_keys ADD COLUMN can_signal INTEGER NOT NULL DEFAULT 0");
// Same idea again, but for generating an image through ComfyUI (lib/comfyui.mjs) as this key
// directly, with no agent -- the client portal's own "Image generation" target. Off by default.
if (!keyColumns.has("can_generate_image")) db.exec("ALTER TABLE api_keys ADD COLUMN can_generate_image INTEGER NOT NULL DEFAULT 0");
// Lets a chat running as this key directly (no agent endpoint) delegate to the key's own agents
// (lib/delegate.mjs), the same capability an agent's own can_delegate column gives an agent. Off by
// default, same reasoning as can_schedule/can_signal/can_generate_image above.
if (!keyColumns.has("can_delegate")) db.exec("ALTER TABLE api_keys ADD COLUMN can_delegate INTEGER NOT NULL DEFAULT 0");
// Lets a chat running as this key directly reflect on its feedback and propose improvements to itself
// (lib/selfimprove.mjs). Off by default: an explicit opt-in per key, never inherited.
if (!keyColumns.has("can_self_improve")) db.exec("ALTER TABLE api_keys ADD COLUMN can_self_improve INTEGER NOT NULL DEFAULT 0");
db.exec("CREATE UNIQUE INDEX IF NOT EXISTS idx_api_keys_portal_username ON api_keys(portal_username) WHERE portal_username IS NOT NULL");
// Profiles an operator has frozen: mounted read-only in every container, and refused by the profile API.
db.exec("CREATE TABLE IF NOT EXISTS profile_locks (scope TEXT PRIMARY KEY, locked_at INTEGER NOT NULL)");
// Chats that can be resumed: a restart or an eviction stops the agent's process but keeps its
// workspace and Pi session, and the next message continues it. The client's session id is a bearer
// secret, so only its hash is stored.
db.exec(
	"CREATE TABLE IF NOT EXISTS chats (id_hash TEXT PRIMARY KEY, key_id TEXT, workspace TEXT NOT NULL, " +
		"created_at INTEGER NOT NULL, last_used_at INTEGER NOT NULL, requests INTEGER NOT NULL, named INTEGER NOT NULL DEFAULT 1, state_json TEXT NOT NULL)",
);
// Added after the table's first release: whether this chat's id was chosen by its caller (a portal or
// dashboard conversation, a job, a raw API call with its own X-Session-Id -- anything meant to be
// revisited) rather than handed out at random for one request that is very unlikely to come back
// (ONE_SHOT_TTL_MS's own target, "titles, summaries"). Existing rows default to 1 (named): the
// one-shot rule only ever gets *more* lenient from a migration, never wipes a conversation it used to
// leave alone.
if (!db.prepare("PRAGMA table_info(chats)").all().some((c) => c.name === "named")) db.exec("ALTER TABLE chats ADD COLUMN named INTEGER NOT NULL DEFAULT 1");
// One-time jobs the gateway has already run, by name.
db.exec("CREATE TABLE IF NOT EXISTS meta (key TEXT PRIMARY KEY, value TEXT NOT NULL)");
// What an operator did to containers and keys: who could do it is the dashboard's business, this only records it.
// Agents: named, permanent Pi agents of an API key, each on a port of its own (see lib/agents.mjs).
db.exec(
	"CREATE TABLE IF NOT EXISTS agents (id TEXT PRIMARY KEY, key_id TEXT NOT NULL, name TEXT NOT NULL, port INTEGER NOT NULL DEFAULT 0, " +
		"workspace TEXT NOT NULL DEFAULT 'own', model TEXT, thinking TEXT, container_json TEXT, enabled INTEGER NOT NULL DEFAULT 1, created_at INTEGER NOT NULL)",
);
const agentColumns = new Set(db.prepare("PRAGMA table_info(agents)").all().map((c) => c.name));
if (!agentColumns.has("shared_bundles")) db.exec("ALTER TABLE agents ADD COLUMN shared_bundles TEXT");
if (!agentColumns.has("can_delegate")) db.exec("ALTER TABLE agents ADD COLUMN can_delegate INTEGER NOT NULL DEFAULT 0");
if (!agentColumns.has("can_schedule")) db.exec("ALTER TABLE agents ADD COLUMN can_schedule INTEGER NOT NULL DEFAULT 0");
// Lets this agent link a Signal phone number and carry on a conversation with it (lib/agentsignal.mjs).
// Off by default even for a newly created agent -- unlike can_schedule, this can message a real third
// party, so it is always an explicit opt-in, never on by default.
if (!agentColumns.has("can_signal")) db.exec("ALTER TABLE agents ADD COLUMN can_signal INTEGER NOT NULL DEFAULT 0");
// Lets this agent generate an image through ComfyUI (lib/comfyui.mjs). Off by default, same as can_signal.
if (!agentColumns.has("can_generate_image")) db.exec("ALTER TABLE agents ADD COLUMN can_generate_image INTEGER NOT NULL DEFAULT 0");
// Lets this agent reflect on its feedback and propose improvements to itself (lib/selfimprove.mjs). Off by default.
if (!agentColumns.has("can_self_improve")) db.exec("ALTER TABLE agents ADD COLUMN can_self_improve INTEGER NOT NULL DEFAULT 0");
// How this agent shows its colleagues' messages while it waits (chat, thinking, off); null follows DELEGATE_MESSAGES.
if (!agentColumns.has("delegate_messages")) db.exec("ALTER TABLE agents ADD COLUMN delegate_messages TEXT");
if (!agentColumns.has("description")) db.exec("ALTER TABLE agents ADD COLUMN description TEXT NOT NULL DEFAULT ''");
// Fixed at creation, like workspace: whether this agent's memory is its own, or folded into its key's.
if (!agentColumns.has("memory_mode")) db.exec("ALTER TABLE agents ADD COLUMN memory_mode TEXT NOT NULL DEFAULT 'own'");
// Overrides SESSION_IDLE_MS for this agent's own chats; null follows the gateway setting. For an
// agent whose chats are each a separate, one-off task rather than a back-and-forth conversation (so
// SESSION_IDLE_MS's usual, much longer window holds its container open long after it is actually
// done), without needing a shorter ONE_SHOT_TTL_MS everywhere else too -- that only ever applies to
// anonymous, truly one-shot requests (title/summary generation), never a named session like this one.
if (!agentColumns.has("idle_ms")) db.exec("ALTER TABLE agents ADD COLUMN idle_ms INTEGER");
// Teams: a chain of agents of one key behind an OpenAI endpoint of its own (lib/teams.mjs).
db.exec("CREATE TABLE IF NOT EXISTS teams (id TEXT PRIMARY KEY, key_id TEXT NOT NULL, name TEXT NOT NULL, description TEXT NOT NULL DEFAULT '', steps_json TEXT NOT NULL, port INTEGER NOT NULL DEFAULT 0, enabled INTEGER NOT NULL DEFAULT 1, created_at INTEGER NOT NULL)");
// Agent templates the operator saved from an agent (the built-in ones are files in templates/).
db.exec("CREATE TABLE IF NOT EXISTS templates (name TEXT PRIMARY KEY, description TEXT NOT NULL DEFAULT '', model TEXT, thinking TEXT, workspace TEXT NOT NULL DEFAULT 'own', files_json TEXT NOT NULL, created_at INTEGER NOT NULL)");
const templateColumns = new Set(db.prepare("PRAGMA table_info(templates)").all().map((c) => c.name));
if (!templateColumns.has("can_delegate")) db.exec("ALTER TABLE templates ADD COLUMN can_delegate INTEGER NOT NULL DEFAULT 0");
// A chat's (a key's own, or a named agent's) durable notes: write/read/lookup through the bridge, never
// the container's own filesystem (lib/agentmemory.mjs). `scope` is the same scope id everything else uses.
db.exec(
	"CREATE TABLE IF NOT EXISTS memory_entries (id INTEGER PRIMARY KEY AUTOINCREMENT, scope TEXT NOT NULL, name TEXT NOT NULL, value TEXT NOT NULL, " +
		"created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL, UNIQUE(scope, name))",
);
db.exec("CREATE INDEX IF NOT EXISTS memory_entries_scope ON memory_entries (scope, updated_at)");
// A note's embedding (lib/agentmemory.mjs), the same NOTEBOOK_EMBEDDING_* endpoint notebooks already
// use -- NULL until it is computed (every existing row, and a new one until the next lookup backfills
// it) or whenever a note's value changes, so a stale vector from before the edit is never scored.
{
	const memoryColumns = new Set(db.prepare("PRAGMA table_info(memory_entries)").all().map((c) => c.name));
	if (!memoryColumns.has("embedding")) db.exec("ALTER TABLE memory_entries ADD COLUMN embedding BLOB");
}
/** Whether this SQLite build has FTS5 (lib/agentmemory.mjs's lookup(), lib/knowledge.mjs's search()
 * fall back to a plain LIKE scan without it -- slower and less forgiving of word order, but correct). */
export let FTS5_AVAILABLE = true;
/** A free-text query as an FTS5 MATCH expression: every token double-quoted (its own embedded quotes
 * doubled) and ANDed together, so punctuation a person typed -- "-", "*", ":", parens -- is searched
 * for literally instead of being parsed as FTS5's own query syntax and possibly throwing. */
export function ftsQuery(q) {
	return String(q)
		.split(/\s+/)
		.filter(Boolean)
		.map((t) => `"${t.replace(/"/g, '""')}"`)
		.join(" ");
}
/** An FTS5 index over `table`'s `columns`, synced by triggers on every insert/update/delete, kept in
 * step with external content rather than duplicating it. Only creates and backfills once; a table
 * that already exists (a prior run already did this) is left alone. */
function ftsIndex(table, columns) {
	const ftsTable = `${table}_fts`;
	if (db.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = ?").get(ftsTable)) return;
	try {
		const cols = columns.join(", ");
		db.exec(`CREATE VIRTUAL TABLE ${ftsTable} USING fts5(${cols}, content='${table}', content_rowid='id')`);
		const newCols = columns.map((c) => `new.${c}`).join(", ");
		const oldCols = columns.map((c) => `old.${c}`).join(", ");
		db.exec(`CREATE TRIGGER ${table}_fts_ai AFTER INSERT ON ${table} BEGIN
			INSERT INTO ${ftsTable}(rowid, ${cols}) VALUES (new.id, ${newCols});
		END`);
		db.exec(`CREATE TRIGGER ${table}_fts_ad AFTER DELETE ON ${table} BEGIN
			INSERT INTO ${ftsTable}(${ftsTable}, rowid, ${cols}) VALUES ('delete', old.id, ${oldCols});
		END`);
		db.exec(`CREATE TRIGGER ${table}_fts_au AFTER UPDATE ON ${table} BEGIN
			INSERT INTO ${ftsTable}(${ftsTable}, rowid, ${cols}) VALUES ('delete', old.id, ${oldCols});
			INSERT INTO ${ftsTable}(rowid, ${cols}) VALUES (new.id, ${newCols});
		END`);
		db.exec(`INSERT INTO ${ftsTable}(rowid, ${cols}) SELECT id, ${cols} FROM ${table}`);
	} catch (err) {
		FTS5_AVAILABLE = false;
		process.stderr.write(`FTS5 index on ${table} unavailable, falling back to LIKE search: ${err?.message ?? err}\n`);
	}
}
ftsIndex("memory_entries", ["name", "value"]);
// The client portal's own chat history (lib/portalstore.mjs): one row per key, the whole conversation
// list as one JSON blob — the same shape the browser already keeps locally, just also kept here so
// logging in from another browser or device shows the same chats. Never read by anything else.
db.exec("CREATE TABLE IF NOT EXISTS portal_history (key_id TEXT PRIMARY KEY, data TEXT NOT NULL, updated_at INTEGER NOT NULL)");
// Knowledge: what every agent may search and read (lib/knowledge.mjs), from whatever produces it. `source_type`
// is 'rss' today; a future source adds its own and nothing else here changes. `source_ref` + `guid` dedup within
// one source (a feed's own entry id, say); `status` keeps a pending or failed entry out of what agents see.
db.exec(
	"CREATE TABLE IF NOT EXISTS knowledge_entries (id INTEGER PRIMARY KEY AUTOINCREMENT, source_type TEXT NOT NULL, source_ref TEXT, guid TEXT, " +
		"url TEXT, title TEXT, text TEXT, summary TEXT, tags TEXT, published_at INTEGER, status TEXT NOT NULL DEFAULT 'done', " +
		"error TEXT, fetched_at INTEGER, created_at INTEGER NOT NULL, UNIQUE(source_type, source_ref, guid))",
);
db.exec("CREATE INDEX IF NOT EXISTS knowledge_entries_source ON knowledge_entries (source_type, source_ref, created_at)");
db.exec("CREATE INDEX IF NOT EXISTS knowledge_entries_status ON knowledge_entries (status)");
ftsIndex("knowledge_entries", ["title", "summary", "text", "tags"]);
// RSS feeds: the first producer of knowledge_entries (lib/rssfeeds.mjs). `agent_id` is the agent that fetches
// and cleans each article; null follows RSS_DEFAULT_AGENT.
db.exec(
	"CREATE TABLE IF NOT EXISTS rss_feeds (id TEXT PRIMARY KEY, name TEXT NOT NULL, url TEXT NOT NULL, agent_id TEXT, " +
		"interval_ms INTEGER NOT NULL DEFAULT 1800000, enabled INTEGER NOT NULL DEFAULT 1, " +
		"next_poll_at INTEGER, last_polled_at INTEGER, last_error TEXT, created_at INTEGER NOT NULL)",
);
// Notebooks (lib/notebooks.mjs): a key's own set of sources, asked grounded questions against. A source's
// status follows the same lifecycle knowledge_entries/RSS already established; a failed extraction is
// discarded (see rssfeeds.mjs's own note on why), never kept as a dead row. Chunks hold one source's text
// in pieces small enough to embed, each with its own vector (a plain BLOB: a brute-force scan over a few
// thousand rows is simpler and fast enough here, not worth a dedicated vector store — see the notebook
// plan). Outputs are generated artifacts (a summary, an FAQ, a study guide), kept so they are not redone.
db.exec(
	"CREATE TABLE IF NOT EXISTS notebooks (id TEXT PRIMARY KEY, key_id TEXT NOT NULL, agent_id TEXT, external_model_id TEXT, title TEXT NOT NULL, " +
		"created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL)",
);
db.exec("CREATE INDEX IF NOT EXISTS notebooks_key ON notebooks (key_id)");
// Added after the table's first release: a notebook may be answered/generated by a granted external
// model instead of an agent (extraction still always falls back to the key's main endpoint, since a
// model has no file-reading or URL-fetching ability at all -- lib/notebooks.mjs's own header).
if (!db.prepare("PRAGMA table_info(notebooks)").all().some((c) => c.name === "external_model_id")) db.exec("ALTER TABLE notebooks ADD COLUMN external_model_id TEXT");
db.exec(
	"CREATE TABLE IF NOT EXISTS notebook_sources (id TEXT PRIMARY KEY, notebook_id TEXT NOT NULL, kind TEXT NOT NULL, " +
		"name TEXT NOT NULL, origin TEXT NOT NULL, status TEXT NOT NULL DEFAULT 'pending', error TEXT, text TEXT, " +
		"bytes INTEGER, created_at INTEGER NOT NULL, fetched_at INTEGER)",
);
db.exec("CREATE INDEX IF NOT EXISTS notebook_sources_nb ON notebook_sources (notebook_id)");
db.exec(
	"CREATE TABLE IF NOT EXISTS notebook_chunks (id TEXT PRIMARY KEY, notebook_id TEXT NOT NULL, source_id TEXT NOT NULL, " +
		"ord INTEGER NOT NULL, text TEXT NOT NULL, embedding BLOB NOT NULL)",
);
db.exec("CREATE INDEX IF NOT EXISTS notebook_chunks_nb ON notebook_chunks (notebook_id)");
db.exec("CREATE INDEX IF NOT EXISTS notebook_chunks_source ON notebook_chunks (source_id)");
db.exec(
	"CREATE TABLE IF NOT EXISTS notebook_outputs (id TEXT PRIMARY KEY, notebook_id TEXT NOT NULL, kind TEXT NOT NULL, " +
		"text TEXT NOT NULL, created_at INTEGER NOT NULL)",
);
db.exec("CREATE INDEX IF NOT EXISTS notebook_outputs_nb ON notebook_outputs (notebook_id)");
// External endpoints: operator-added OpenAI-compatible chat endpoints (self-hosted inference, a
// third-party API), each with its own models and their capability flags (lib/externalmodels.mjs).
// A key's chat-only access to one of these models is a separate grant (key_external_models), not the
// pattern-based allowedModels allow-list over Pi's own catalogue.
db.exec(
	"CREATE TABLE IF NOT EXISTS external_endpoints (id TEXT PRIMARY KEY, name TEXT NOT NULL, base_url TEXT NOT NULL, " +
		"api_key TEXT, enabled INTEGER NOT NULL DEFAULT 1, created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL)",
);
db.exec(
	"CREATE TABLE IF NOT EXISTS external_models (id TEXT PRIMARY KEY, endpoint_id TEXT NOT NULL, model_id TEXT NOT NULL, name TEXT, " +
		"context_window INTEGER, vision INTEGER NOT NULL DEFAULT 0, embedding INTEGER NOT NULL DEFAULT 0, audio INTEGER NOT NULL DEFAULT 0, " +
		"reasoning INTEGER NOT NULL DEFAULT 0, reasoning_effort TEXT, enabled INTEGER NOT NULL DEFAULT 1, created_at INTEGER NOT NULL)",
);
db.exec("CREATE INDEX IF NOT EXISTS external_models_endpoint ON external_models (endpoint_id)");
const externalModelColumns = new Set(db.prepare("PRAGMA table_info(external_models)").all().map((c) => c.name));
// Added after the table's first release: a model this flags may be sent a reasoning_effort on every
// call (the level configured here), the same request field Piper's own /v1/chat/completions accepts.
if (!externalModelColumns.has("reasoning")) db.exec("ALTER TABLE external_models ADD COLUMN reasoning INTEGER NOT NULL DEFAULT 0");
if (!externalModelColumns.has("reasoning_effort")) db.exec("ALTER TABLE external_models ADD COLUMN reasoning_effort TEXT");
db.exec(
	"CREATE TABLE IF NOT EXISTS key_external_models (key_id TEXT NOT NULL, model_id TEXT NOT NULL, created_at INTEGER NOT NULL, " +
		"PRIMARY KEY (key_id, model_id))",
);
db.exec("CREATE INDEX IF NOT EXISTS key_external_models_model ON key_external_models (model_id)");
// An external-model turn's committed answer, by the client's own request id: a retry (a dropped connection, a
// gateway restart mid-stream) with the same id replays it instead of calling the model again and billing it twice.
// Short-lived on purpose (lib/externalreplay.mjs purges on read) -- a safety net for a retry, not a transcript store.
db.exec(
	"CREATE TABLE IF NOT EXISTS external_turn_replay (request_id TEXT PRIMARY KEY, key_id TEXT NOT NULL, model_id TEXT NOT NULL, " +
		"text TEXT NOT NULL, reasoning TEXT NOT NULL DEFAULT '', usage_json TEXT, created_at INTEGER NOT NULL)",
);
db.exec("CREATE INDEX IF NOT EXISTS external_turn_replay_created ON external_turn_replay (created_at)");
// Jobs: a prompt an agent runs on a schedule, on a webhook or on request, and the runs it has had (lib/jobs.mjs).
db.exec(
	"CREATE TABLE IF NOT EXISTS jobs (id TEXT PRIMARY KEY, key_id TEXT NOT NULL, agent_id TEXT, name TEXT NOT NULL, prompt TEXT NOT NULL, model TEXT, " +
		"schedule_json TEXT NOT NULL, session_mode TEXT NOT NULL DEFAULT 'fresh', webhook_url TEXT, webhook_secret TEXT, trigger_hash TEXT, trigger_at INTEGER NOT NULL DEFAULT 0, " +
		"enabled INTEGER NOT NULL DEFAULT 1, timeout_ms INTEGER NOT NULL DEFAULT 600000, origin TEXT NOT NULL DEFAULT 'dashboard', created_at INTEGER NOT NULL, next_run_at INTEGER)",
);
db.exec(
	"CREATE TABLE IF NOT EXISTS job_runs (id INTEGER PRIMARY KEY AUTOINCREMENT, job_id TEXT NOT NULL, key_id TEXT NOT NULL, prompt TEXT NOT NULL, trigger TEXT NOT NULL, " +
		"status TEXT NOT NULL, queued_at INTEGER NOT NULL, started_at INTEGER, ended_at INTEGER, text TEXT, tokens INTEGER NOT NULL DEFAULT 0, cost REAL NOT NULL DEFAULT 0, " +
		"error TEXT, note TEXT, webhook TEXT)",
);
const jobColumns = new Set(db.prepare("PRAGMA table_info(jobs)").all().map((c) => c.name));
// notify: what a finished run tells the owner (never, changes, always). fail_streak counts failed scheduled runs in a row;
// daily_cost_cap is the most one job may spend in 24 hours (null: the default for its origin, 0: no cap).
if (!jobColumns.has("notify")) db.exec("ALTER TABLE jobs ADD COLUMN notify TEXT NOT NULL DEFAULT 'never'");
if (!jobColumns.has("fail_streak")) db.exec("ALTER TABLE jobs ADD COLUMN fail_streak INTEGER NOT NULL DEFAULT 0");
if (!jobColumns.has("daily_cost_cap")) db.exec("ALTER TABLE jobs ADD COLUMN daily_cost_cap REAL");
if (!jobColumns.has("disabled_reason")) db.exec("ALTER TABLE jobs ADD COLUMN disabled_reason TEXT");
// max_runs: stop automatically once this many scheduled runs have completed (null: unlimited). run_count
// is how many have, maintained the same way fail_streak is -- an extra column rather than a COUNT(*)
// over job_runs on every report(), and reset to 0 whenever the job is turned back on.
if (!jobColumns.has("max_runs")) db.exec("ALTER TABLE jobs ADD COLUMN max_runs INTEGER");
if (!jobColumns.has("run_count")) db.exec("ALTER TABLE jobs ADD COLUMN run_count INTEGER NOT NULL DEFAULT 0");
const runColumns = new Set(db.prepare("PRAGMA table_info(job_runs)").all().map((c) => c.name));
if (!runColumns.has("digest")) db.exec("ALTER TABLE job_runs ADD COLUMN digest TEXT");
// Set the moment a run's turn starts its first tool call: a gateway restart while a run is still "running" can then
// tell "nothing happened yet, safe to requeue" from "a tool may already have run, don't just rerun it blind".
if (!runColumns.has("touched")) db.exec("ALTER TABLE job_runs ADD COLUMN touched INTEGER NOT NULL DEFAULT 0");
// Results waiting for the owner's next chat: shown at the top of the next reply of a chat of that key (and agent), then marked seen.
db.exec("CREATE TABLE IF NOT EXISTS job_inbox (id INTEGER PRIMARY KEY AUTOINCREMENT, key_id TEXT NOT NULL, agent_id TEXT, job_id TEXT NOT NULL, run_id INTEGER, ts INTEGER NOT NULL, title TEXT NOT NULL, text TEXT NOT NULL, seen_at INTEGER)");
db.exec("CREATE INDEX IF NOT EXISTS job_inbox_owner ON job_inbox (key_id, agent_id, seen_at)");
db.exec("CREATE INDEX IF NOT EXISTS job_runs_job ON job_runs (job_id, id)");
db.exec("CREATE INDEX IF NOT EXISTS job_runs_status ON job_runs (status)");
// Kanban task cards (lib/kanban.mjs): a title+prompt an agent runs at once and without a live user,
// moved through a 4-column board. One card is at most one live run at a time; Done is terminal and
// one-shot -- its session is closed and the card never resumes free-form chat.
// agent_id has no NOT NULL: a card may be assigned to a named agent, or run directly on the key
// itself (the "main" API key, with no agent) -- same optionality Jobs already has.
const KANBAN_CARDS_COLUMNS =
	"(id TEXT PRIMARY KEY, key_id TEXT NOT NULL, agent_id TEXT, title TEXT NOT NULL, " +
	"prompt TEXT NOT NULL, status TEXT NOT NULL DEFAULT 'todo', outcome TEXT, session_id TEXT, run_seq INTEGER NOT NULL DEFAULT 0, " +
	"question TEXT, text TEXT, error TEXT, tokens INTEGER NOT NULL DEFAULT 0, cost REAL NOT NULL DEFAULT 0, " +
	"created_at INTEGER NOT NULL, started_at INTEGER, ended_at INTEGER, updated_at INTEGER NOT NULL)";
db.exec(`CREATE TABLE IF NOT EXISTS kanban_cards ${KANBAN_CARDS_COLUMNS}`);
{
	// 1.20.0 shipped with agent_id NOT NULL -- a card had to be assigned to a named agent, never run
	// directly on the key. SQLite cannot ALTER a column's NOT NULL away, so any db created under that
	// version has its table rebuilt once here, to the same schema just created above.
	const agentIdColumn = db.prepare("PRAGMA table_info(kanban_cards)").all().find((c) => c.name === "agent_id");
	if (agentIdColumn?.notnull) {
		db.exec("ALTER TABLE kanban_cards RENAME TO kanban_cards_v1_20_0");
		db.exec(`CREATE TABLE kanban_cards ${KANBAN_CARDS_COLUMNS}`);
		db.exec("INSERT INTO kanban_cards SELECT * FROM kanban_cards_v1_20_0");
		db.exec("DROP TABLE kanban_cards_v1_20_0");
	}
}
db.exec("CREATE INDEX IF NOT EXISTS kanban_cards_key ON kanban_cards (key_id, status)");
// Durable timeline of a card's life -- status transitions and each ask/answer exchange -- shown in the
// card's detail view. Needed because Done closes the session (no transcript left to replay), and an
// action_required loop reuses the SAME session across turns, so this is the only durable record of
// what was asked and answered, independent of Pi's own session file.
db.exec(
	"CREATE TABLE IF NOT EXISTS kanban_events (id INTEGER PRIMARY KEY AUTOINCREMENT, card_id TEXT NOT NULL, run_seq INTEGER NOT NULL, " +
		"kind TEXT NOT NULL, text TEXT, ts INTEGER NOT NULL)",
);
db.exec("CREATE INDEX IF NOT EXISTS kanban_events_card ON kanban_events (card_id, id)");
// Self-improvement (lib/selfimprove.mjs). Feedback a person gave a reply (a thumb, an optional note),
// consumed by the next reflection run of that key/agent (used_run set then).
db.exec(
	"CREATE TABLE IF NOT EXISTS improve_feedback (id INTEGER PRIMARY KEY AUTOINCREMENT, key_id TEXT NOT NULL, agent_id TEXT, rating INTEGER NOT NULL, " +
		"prompt TEXT, reply TEXT, note TEXT, created_at INTEGER NOT NULL, used_run INTEGER)",
);
db.exec("CREATE INDEX IF NOT EXISTS improve_feedback_owner ON improve_feedback (key_id, agent_id, used_run)");
// One reflection run of one key/agent: what it looked at and what came of it.
db.exec(
	"CREATE TABLE IF NOT EXISTS improve_runs (id INTEGER PRIMARY KEY AUTOINCREMENT, key_id TEXT NOT NULL, agent_id TEXT, trigger TEXT NOT NULL, status TEXT NOT NULL, " +
		"signals INTEGER NOT NULL DEFAULT 0, proposals INTEGER NOT NULL DEFAULT 0, note TEXT, error TEXT, cost REAL NOT NULL DEFAULT 0, " +
		"since_at INTEGER NOT NULL DEFAULT 0, started_at INTEGER NOT NULL, ended_at INTEGER)",
);
db.exec("CREATE INDEX IF NOT EXISTS improve_runs_owner ON improve_runs (key_id, agent_id, id)");
// A run a person picked the evidence for: what they picked ({until, selected}). Everything up to
// `until` is settled by the run -- picked items reviewed, the rest discarded -- and covered_until is
// where the next run's window starts (a run without a pick covers up to when it started).
{
	const runCols = new Set(db.prepare("PRAGMA table_info(improve_runs)").all().map((c) => c.name));
	if (!runCols.has("selection_json")) db.exec("ALTER TABLE improve_runs ADD COLUMN selection_json TEXT");
	if (!runCols.has("covered_until")) db.exec("ALTER TABLE improve_runs ADD COLUMN covered_until INTEGER");
}
// What a run proposed. Nothing is applied until approved; an applied one keeps what it replaced
// (before_json) and what it wrote (after_json), which is what makes a rollback possible and safe.
db.exec(
	"CREATE TABLE IF NOT EXISTS improve_proposals (id INTEGER PRIMARY KEY AUTOINCREMENT, run_id INTEGER, key_id TEXT NOT NULL, agent_id TEXT, " +
		"kind TEXT NOT NULL, name TEXT, content TEXT NOT NULL, files_json TEXT, reason TEXT, origin TEXT NOT NULL DEFAULT 'proposed', " +
		"status TEXT NOT NULL DEFAULT 'pending', error TEXT, before_json TEXT, after_json TEXT, created_at INTEGER NOT NULL, decided_at INTEGER)",
);
db.exec("CREATE INDEX IF NOT EXISTS improve_proposals_owner ON improve_proposals (key_id, agent_id, status)");
// The moments of a run a proposal says it is based on, quoted, shown next to it for review.
if (!db.prepare("PRAGMA table_info(improve_proposals)").all().some((c) => c.name === "evidence")) db.exec("ALTER TABLE improve_proposals ADD COLUMN evidence TEXT");
// What a revision (of a skill, or of AGENTS.md) was made against: shown as a diff, and checked again at
// approval so a proposal made against an older version never overwrites a newer one.
if (!db.prepare("PRAGMA table_info(improve_proposals)").all().some((c) => c.name === "base_json")) db.exec("ALTER TABLE improve_proposals ADD COLUMN base_json TEXT");
// One exchange a person had with an opted-in key or agent (SELF_IMPROVE_FROM_CHATS), kept for
// SELF_IMPROVE_TRANSCRIPT_DAYS. Recorded by the gateway as the turn happens -- never read back out of a
// container's own session files, which its agent can write. `session` is a fingerprint, not the id.
db.exec(
	"CREATE TABLE IF NOT EXISTS improve_exchanges (id INTEGER PRIMARY KEY AUTOINCREMENT, key_id TEXT NOT NULL, agent_id TEXT, session TEXT NOT NULL, " +
		"prompt TEXT NOT NULL, reply TEXT NOT NULL, tool_errors INTEGER NOT NULL DEFAULT 0, failed INTEGER NOT NULL DEFAULT 0, created_at INTEGER NOT NULL, used_run INTEGER)",
);
db.exec("CREATE INDEX IF NOT EXISTS improve_exchanges_owner ON improve_exchanges (key_id, agent_id, session, id)");
// Signal: the allow-list of phone numbers Piper's own Signal account (SIGNAL_PHONE_NUMBER) will carry
// a conversation with, and which key/agent scope each one belongs to (lib/signal.mjs, lib/agentsignal.mjs).
// A number not in here, or disabled, is never routed anywhere -- messages from it are simply discarded.
db.exec(
	"CREATE TABLE IF NOT EXISTS signal_contacts (id TEXT PRIMARY KEY, phone_number TEXT NOT NULL UNIQUE, key_id TEXT NOT NULL, agent_id TEXT, " +
		"enabled INTEGER NOT NULL DEFAULT 1, created_at INTEGER NOT NULL, last_message_at INTEGER)",
);
db.exec("CREATE INDEX IF NOT EXISTS signal_contacts_key ON signal_contacts (key_id)");
// Same idea as signal_contacts, but for a Signal GROUP instead of a phone number: group_id is
// signal-cli's own group id. A linked group only ever replies when the bot is actually @mentioned in
// it (lib/signal.mjs) -- unlike a 1:1 number, which answers every message.
db.exec(
	"CREATE TABLE IF NOT EXISTS signal_groups (id TEXT PRIMARY KEY, group_id TEXT NOT NULL UNIQUE, name TEXT, key_id TEXT NOT NULL, agent_id TEXT, " +
		"enabled INTEGER NOT NULL DEFAULT 1, created_at INTEGER NOT NULL, last_message_at INTEGER)",
);
db.exec("CREATE INDEX IF NOT EXISTS signal_groups_key ON signal_groups (key_id)");
// ComfyUI: the operator's own library of named workflows (lib/comfyui.mjs), each either "generate"
// (a prompt in, an image out) or "edit" (a prompt and one attached image in, an edited image out).
// One capability switch (can_generate_image) covers every workflow here -- there is no per-workflow
// grant, only per-key/per-agent, same as every other workflow-shaped capability in Piper.
db.exec(
	"CREATE TABLE IF NOT EXISTS comfyui_workflows (id TEXT PRIMARY KEY, name TEXT NOT NULL, kind TEXT NOT NULL DEFAULT 'generate', " +
		"workflow TEXT NOT NULL, created_at INTEGER NOT NULL)",
);
db.exec("CREATE TABLE IF NOT EXISTS audit (id INTEGER PRIMARY KEY AUTOINCREMENT, ts INTEGER NOT NULL, action TEXT NOT NULL, target TEXT NOT NULL, detail TEXT NOT NULL DEFAULT '')");
/**
 * The audit table shipped with four columns; the audit page needs a category, who did it and from where.
 * Added to whatever table exists, old rows kept (their category is filled in from the action, see lib/audit.mjs).
 */
export function migrateAuditTable(database) {
	const have = new Set(database.prepare("PRAGMA table_info(audit)").all().map((c) => c.name));
	for (const name of ["category", "actor", "ip"]) if (!have.has(name)) database.exec(`ALTER TABLE audit ADD COLUMN ${name} TEXT`);
	database.exec("CREATE INDEX IF NOT EXISTS audit_ts ON audit (ts)");
	database.exec("CREATE INDEX IF NOT EXISTS audit_category ON audit (category, id)");
}
migrateAuditTable(db);
// The ledger shipped without a key column, so add it only where it is missing.
export const spendColumns = new Set(db.prepare("PRAGMA table_info(spend)").all().map((c) => c.name));
if (!spendColumns.has("key_id")) db.exec("ALTER TABLE spend ADD COLUMN key_id TEXT");
// Which agent endpoint of the key a session was (null: the key's own endpoint, or a row from before agents).
if (!spendColumns.has("agent_id")) db.exec("ALTER TABLE spend ADD COLUMN agent_id TEXT");
// The file holds GATEWAY_API_KEY when one is set, so keep it owner-only -- WAL's own sidecar files
// (recent, not-yet-checkpointed writes) are just as sensitive and do not inherit this chmod.
for (const suffix of ["", "-wal", "-shm"]) {
	try {
		chmodSync(GATEWAY_DB + suffix, 0o600);
	} catch {
		/* best effort: some filesystems do not support it, and -wal/-shm may not exist yet */
	}
}

/** Seed any missing key from its env var (or default), then load every key into `config`. */
/**
 * Settings that were renamed (when Piper moved to containers, or later), with how an old value maps
 * onto the new one. Applied before seeding, so nothing the operator set is lost.
 */
export const RENAMED_SETTINGS = [
	{ from: "SANDBOX_MEMORY_MB", to: "CONTAINER_MEMORY_MB" },
	{ from: "SANDBOX_PIDS", to: "CONTAINER_PIDS" },
	{ from: "SANDBOX_CPUS", to: "CONTAINER_CPUS" },
	{ from: "SANDBOX_ENV", to: "CONTAINER_ENV" },
	{ from: "KEY_FILES_MAX_BYTES", to: "WORKSPACE_MAX_BYTES" },
	{ from: "WORKSPACE_ARCHIVE_TTL_MS", to: "ARCHIVE_TTL_MS" },
	// The old switch was network on or off; internet is "on" without reaching this machine or the LAN.
	{ from: "SANDBOX_NETWORK", to: "CONTAINER_NETWORK", map: (value) => (value === "on" ? "internet" : "none") },
	// Embeddings moved out from under "Notebook" to their own group: agent memory's semantic search
	// uses the exact same endpoint, and naming it after one feature that happens to use it (an
	// experimental one, at that) was misleading for the other.
	{ from: "NOTEBOOK_EMBEDDING_URL", to: "EMBEDDING_URL" },
	{ from: "NOTEBOOK_EMBEDDING_MODEL", to: "EMBEDDING_MODEL" },
	{ from: "NOTEBOOK_EMBEDDING_API_KEY", to: "EMBEDDING_API_KEY" },
];

/** Settings that belonged to the bubblewrap and in-process runners and mean nothing now. */
export const OBSOLETE_SETTINGS = ["RUNNER", "WORKSPACE_JAIL", "GATEWAY_EXTENSIONS", "PI_CWD", "SANDBOX_LIMITS", "SANDBOX_ALLOW", "WORKSPACE_ON_EXPIRY", "KEY_FILES_ROOT"];

/** Carry renamed rows over and drop obsolete ones. Idempotent: a second run finds nothing to do. */
export function migrateSettingRows(database = db) {
	const has = database.prepare("SELECT value, source FROM settings WHERE key = ?");
	const insert = database.prepare("INSERT INTO settings (key, value, source, updated_at) VALUES (?, ?, ?, ?)");
	const drop = database.prepare("DELETE FROM settings WHERE key = ?");
	for (const { from, to, map } of RENAMED_SETTINGS) {
		const old = has.get(from);
		if (!old) continue;
		if (!has.get(to)) insert.run(to, map ? map(old.value) : old.value, old.source, Date.now());
		drop.run(from);
	}
	// Where the old shared folders were, so the move to per-key workspaces can find them even when the
	// operator had put them somewhere else.
	const files = has.get("KEY_FILES_ROOT");
	if (files?.value) database.prepare("INSERT OR IGNORE INTO meta (key, value) VALUES ('legacy-key-files-root', ?)").run(files.value);
	for (const key of OBSOLETE_SETTINGS) drop.run(key);
	// The image was renamed with the move; a stored old default would otherwise keep pointing at it.
	database.prepare("DELETE FROM settings WHERE key = 'CONTAINER_IMAGE' AND value = 'piper-sandbox'").run();
}

export function loadSettings() {
	migrateSettingRows();
	// STREAM_TOOL_ACTIVITY was briefly a choice of "reasoning" or "off"; it is now on/off and off by
	// default, so the old value is dropped and seeded afresh.
	db.prepare("DELETE FROM settings WHERE key = 'STREAM_TOOL_ACTIVITY' AND value NOT IN ('0', '1')").run();
	// PORTAL_HISTORY_MAX_BYTES's own default has grown twice (4 MB, then 16 MB, now 32 MB); a row still
	// sitting at an old default -- never chosen on purpose, or source would not still say 'default' --
	// is re-seeded too, so an existing install picks up the raise, not just a fresh one.
	db.prepare("DELETE FROM settings WHERE key = 'PORTAL_HISTORY_MAX_BYTES' AND source = 'default' AND value IN ('4194304', '16777216')").run();
	const stored = new Map(db.prepare("SELECT key, value FROM settings").all().map((row) => [row.key, row.value]));
	const insert = db.prepare("INSERT INTO settings (key, value, source, updated_at) VALUES (?, ?, ?, ?)");
	for (const spec of SETTINGS_SPEC) {
		if (stored.has(spec.key)) continue;
		const fromEnv = process.env[spec.key];
		let seeded = spec.def;
		let source = "default";
		if (fromEnv !== undefined) {
			try {
				seeded = coerceSetting(spec, fromEnv);
				source = "env";
			} catch {
				seeded = spec.def; // an unusable env value must not stop the gateway starting
			}
		}
		insert.run(spec.key, serializeSetting(spec, seeded), source, Date.now());
		stored.set(spec.key, serializeSetting(spec, seeded));
	}
	for (const spec of SETTINGS_SPEC) {
		try {
			config[spec.key] = coerceSetting(spec, stored.get(spec.key));
		} catch {
			config[spec.key] = spec.def; // a corrupt row falls back to the default rather than throwing
		}
	}
}
loadSettings();

