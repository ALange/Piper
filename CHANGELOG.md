# Changelog

All notable changes to Piper, newest first. Versions follow [Semantic Versioning](https://semver.org/).

## [1.26.1] - 2026-12-20

### Changed
- **Relicensed from Apache-2.0 to MITNC-1.0** ("MIT + NO CLAUDE", from
  github.com/the-shop/mitnc) -- same MIT-style permissions for everyone else, with one
  added clause reserving all rights (including training, evaluation, and distillation)
  against Anthropic, PBC and its affiliates, including Claude and Claude Code.

## [1.26.0] - 2026-12-14

### Added
- **Agent memory and knowledge-base search now use SQLite FTS5**, matching a query's words
  regardless of the order they were typed in and ranking by relevance instead of recency --
  previously a plain substring scan, which only ever found the exact phrase typed, in that exact
  order. Falls back to the old substring scan automatically on a SQLite build without FTS5, or for a
  query it can't parse as one. Existing notes and knowledge entries are indexed once, automatically,
  the first time the gateway starts with this version.

### Fixed
- **A user's message could be silently dropped on retry.** `nextTurn()` advances a session's own
  bookkeeping (what has been forwarded to Pi so far) the instant it is called, before knowing
  whether the turn will actually reach Pi. For a resumed (not brand-new) session, a spend-cap
  refusal, a bad image URL, or a container that failed to start all left that bookkeeping advanced
  anyway -- so retrying the identical message afterward made the session believe there was nothing
  new to send, and the retry silently got nothing. Now restored on every one of those paths before
  the error response goes out.
- **Spend history could permanently lose a session's cost** if its container died abnormally (an
  OOM, a forced removal, the host going down) without ever reaching a clean hibernate or close --
  the only two places spend was ever written to the ledger. Spend is now flushed incrementally after
  every turn as well, so an abnormal death only ever loses the one turn that was running when it
  happened, not the session's whole lifetime. (Live spend-cap enforcement was never affected by this
  -- only the historical ledger the dashboard's Spend page reads from.)

### Changed
- **SQLite now runs in WAL mode with a 5-second busy_timeout**, instead of the default rollback
  journal with no timeout. The dashboard, the API, Signal, Kanban and every background scheduler all
  read and write the one settings database concurrently; WAL lets readers run alongside the single
  writer instead of blocking on it, and the timeout gives a write that still collides a brief grace
  period to retry before failing outright. WAL's own `-wal`/`-shm` sidecar files get the same
  owner-only permissions the main database file already had, since they hold the same kind of
  recent, sensitive writes.
- **`imageInfo()` (the container image's id and baked-in Pi version) is now cached briefly** (30s),
  cutting redundant `docker image inspect` shell-outs during a burst of concurrent session starts
  against the same, unchanged image. `checkEngine()` can still force a fresh check past the cache the
  same way it always could.

## [1.25.1] - 2026-12-14

### Fixed
- **A Signal conversation's bridge socket could vanish moments after a fresh session started**, even
  though its Pi process was still very much alive -- breaking `piper_schedules`, memory, knowledge and
  any other bridge tool call for the rest of that turn, while plain chat kept working off the
  container's own model catalogue (so it looked like only "the bridge" had died, not the chat). Caused
  by idle-reset and session rotation ending the *old* session and immediately letting a *new* one reuse
  the exact same id (Signal's own client session id is deterministic per key/agent) without waiting for
  the old session's cleanup -- killing its process, removing its container and socket -- to actually
  finish; when that cleanup ran slightly late, it deleted the new session's just-created socket right
  out from under it, since both shared the same filename. `sessions.close()` itself still returns the
  instant it is scheduled, same as always; idle-reset, rotation, and the manual
  `piper_signal_reset`/`piper_signal_reset_group` tools now wait for the old session to be fully gone
  first. Confirmed against production.

## [1.25.0] - 2026-12-13

### Added
- **An agent can now have its own idle timeout, overriding the gateway's SESSION_IDLE_MS** (Agents →
  edit the agent → "idle timeout"). Same "10m"/"90s" form as the gateway setting itself, blank
  follows it. For an agent whose chats are each a separate, one-off processing task rather than a
  back-and-forth conversation -- it can be reclaimed on its own, much shorter schedule, without
  needing the gateway-wide ONE_SHOT_TTL_MS everywhere else too (which only ever applies to genuinely
  anonymous one-shot requests, never a named session like an agent's own call, regardless of how few
  times it has been used). Read fresh on every check, so changing it takes effect immediately, even
  for a chat already running.

## [1.24.3] - 2026-12-13

### Fixed
- **The dashboard's Live chats page could label a real, ongoing conversation "one-off"**, implying it
  would be reaped by the short `ONE_SHOT_TTL_MS` window rather than the much longer idle/lifetime
  one. The badge (and the one-off count, and the sort grouping) went purely by "used once so far" --
  which a genuine one-off generation and a brand-new *named* session (a real conversation, an agent's
  own repeated calls) look identical by, even though a named session can never actually be reaped that
  way. They now go by the same `expiresBecause` the server itself already uses to decide what to
  actually do, so the label matches the real governing timeout.

## [1.24.2] - 2026-12-10

### Added
- **An "owner" column on the dashboard's Live chats page**, showing who a running chat belongs to by
  name -- the key's own name, or "key / agent" for an agent's chat -- the same label the Containers
  page already shows, never the raw API key.

## [1.24.1] - 2026-12-10

### Fixed
- **`./piper.sh image` could refuse to build at all on a host whose Pi is a "managed install" (Pi
  1.6.0+), with "cannot find the Pi package."** It asked a different, older question than the gateway
  itself now does: it only ever looked at the conventional npm-global location (or PI_AGENT_PACKAGE),
  never the managed-install layout `lib/models.mjs` has recognized since 1.23.7 -- so a host that
  migrated to it could run the gateway fine while its own image-build helper no longer could find Pi
  at all. Checks the same two layouts, the same way, now.

## [1.24.0] - 2026-12-10

### Added
- **A timezone for containers (Settings -> Containers -> CONTAINER_TZ).** Every chat's container ran
  on UTC with no way to change it. Set an IANA name like `Europe/Warsaw` and it's baked into every
  container's own clock -- `date`, log timestamps, a terminal session, anything Pi itself runs -- not
  just what one process happens to see. Needs the image rebuilt (`./piper.sh image`): it installs
  `tzdata`, without which a named zone silently has no effect. Like CONTAINER_NETWORK, it applies to a
  chat's next start; an already-running container keeps whatever it started with until then.

## [1.23.16] - 2026-12-10

### Fixed
- **The client portal's "chat history could not be saved" warning always claimed the history was too
  large, even when that was not why it failed.** It covers two very different cases the same way: a
  real 413 from the server (genuinely too large) and anything else -- a different server error, or the
  save request never reaching the server at all. The second case now says so instead, since blaming
  size when a save actually failed for an unrelated reason sends someone looking in the wrong place
  entirely (confirmed against a real case 2026-12-10: a key saw this warning with a chat history well
  under a megabyte, nowhere near the limit -- every one of its saves that month had, in fact, already
  succeeded; the one that triggered it never reached the server at all).

## [1.23.15] - 2026-12-10

### Fixed
- **A Signal contact's message could still go unanswered even after the one in 1.23.14 became
  diagnosable.** signal-cli only fills in a sender's phone number once it separately knows it, which
  for someone's first message before that's shared (Signal's own Phone Number Privacy) it may not.
  Such a message now gets one more chance before being discarded: Piper asks signal-cli's own
  `getUserStatus` for the Signal account id behind every number already linked and enabled here, and
  matches the message's sender against those. This never discovers or trusts a new number -- only a
  number already linked and enabled can ever be matched this way, exactly the same check as always --
  it only lets a message genuinely from one of them get through when its own envelope happens to omit
  the number that would otherwise have identified them directly.

## [1.23.14] - 2026-12-10

### Fixed
- **A Signal contact's first message could vanish with no trace at all, answered or logged nowhere.**
  signal-cli identifies a sender by their Signal account ID first; it only learns their phone number
  once that is separately shared (Signal's own Phone Number Privacy can delay or withhold this,
  especially on someone's first message to a number they weren't already in contact with). Piper's own
  routing can only match an inbound message to a linked contact by phone number, so a message that
  arrives without one could never be routed -- correctly, since there is nothing to match it to -- but
  it was also the one case, among several that discard a message for one reason or another, that left
  no audit record of it happening at all. It's now logged the same way every other discarded message
  already was, so this is diagnosable instead of looking like nothing arrived.

## [1.23.13] - 2026-11-26

### Changed
- **Raised the client portal's per-message image attachment limit from 6 to 20.** Applies to both the
  attach button itself and the server-side check behind it, so the two stay in step.

## [1.23.12] - 2026-11-26

### Added
- **A "Clear chat history" button at the bottom of the Chats panel in the client portal.** Deletes every
  chat in the list in one go (ending each chat's session, including any linked Signal conversations,
  the same way clearing a single chat already did), with a confirmation naming how many chats and
  Signal conversations are about to go. Disabled when there is nothing to clear.

## [1.23.11] - 2026-11-26

### Fixed
- **The dashboard's Pi update could report success while leaving the version on disk unchanged, on a
  managed install (Pi 1.6.0+).** 1.23.10 fixed the update itself failing outright; this fixes a second,
  deeper issue behind it: a managed install's self-update never changes the specific release folder the
  gateway loaded Pi from in the first place -- it builds an entirely new one and points the install at
  that instead. The update's own before/after check kept reading that same original folder, which
  genuinely never changes, so it always reported "unchanged" even on a run that had, in fact, updated
  Pi. It now re-resolves where the install currently points after each update step, so a real update is
  reported as one.

## [1.23.10] - 2026-11-26

### Fixed
- **Updating Pi from the dashboard ("Containers -> Pi on this host -> Update") could fail outright on a
  managed install (Pi 1.6.0+) with "pi cannot self-update this installation."** The update ran Pi's own
  bundled command line directly, the same way a conventional npm install is run -- but a managed
  install expects to be run through its own stable launcher script instead, which sets up context its
  self-update logic checks for. Running the bundled command line straight skipped that, and a real Pi
  1.6.1 refused to update itself at all because of it, even though the installation was otherwise a
  perfectly ordinary, fully writable managed install. The dashboard's update now runs a managed
  install's declared launcher script instead, exactly the way Pi itself expects; a conventional npm
  install is unaffected and still runs exactly as before.

## [1.23.9] - 2026-11-22

### Fixed
- **Some old saved-state images could never be cleaned up at all, always refusing with "other images
  are built on it" even after 1.23.8's deeper retry.** A persistent container does not always get
  recreated onto its very latest saved state (it keeps running where it is until something actually
  changes it), so the image it is genuinely running from can sit partway back in that key's history --
  with older, truly unused-looking snapshots stacked further behind it. Docker refuses to remove any of
  those too, for the same reason it refuses the one the container is actually using: they are its
  ancestors, and no amount of retrying frees an ancestor of an image still in use. These are now
  recognised up front and never offered for cleanup at all, with a plain reason naming the container
  whose history they are still part of -- updating or resetting that one container is what actually
  frees the whole chain behind it.

## [1.23.8] - 2026-11-22

### Fixed
- **Cleaning up old images could leave most of a persistent key's old saved states stuck, refusing to
  remove with "other images are built on it" even after choosing them and confirming.** Each time a
  persistent container's chat resumes from idle, its state is committed as one more image layered on
  the last -- a key that resumes often builds a long, straight chain of untagged images, each one
  blocked only by the very next link still existing. Cleanup already retried an image Docker refused
  for that reason, but only once, which cleared a single link at a time: a chain more than two deep
  needed as many separate cleanup runs as it was links long. It now keeps retrying, a whole extra round
  at a time, for as long as a round actually frees something -- so the entire chain goes in one go,
  however long it has grown.

## [1.23.7] - 2026-11-22

### Fixed
- **Updating Pi past 1.6.0 could leave the gateway unable to load Pi at all on its next restart, and
  the "Pi on this host" panel wrongly reported "the gateway's user cannot write to
  /usr/lib/node_modules/@earendil-works" even as root.** Pi 1.6.0 introduced its own self-managed
  install layout (`~/.pi/agent/install/releases/<version>/...`, the active version named in
  `current-version`); running `pi update` against an older, conventionally npm-installed Pi migrates it
  into this layout and removes the old npm-global copy outright. The gateway now also looks for Pi
  there, reading `current-version` fresh every time so it keeps working across later updates too, and
  the dashboard correctly recognizes a managed install as writable and updatable on its own terms,
  instead of insisting it match where the gateway's own npm installs global packages.

## [1.23.6] - 2026-11-22

### Fixed
- **A self-improvement reflection run (or a profile export/template) could fail with "more than 500
  files: too much to export" over a single skill's own vendored dependencies.** A skill or extension
  that `npm install`s something keeps that install under its own `node_modules`, which can alone hold
  thousands of files -- never a "definition" of the skill itself, but counted the same as everything
  else when the profile travels. `node_modules` is now skipped entirely (its content never counted or
  exported), and if the 500-file limit is ever hit for some other reason, the refusal now names the
  folder it was still inside at the time, instead of just the bare number -- no more hunting for the
  cause by hand.

## [1.23.5] - 2026-11-22

### Changed
- **The embeddings endpoint setting moved out from under "Notebook" to its own "Embeddings" group,
  renamed `NOTEBOOK_EMBEDDING_URL`/`_MODEL`/`_API_KEY` → `EMBEDDING_URL`/`_MODEL`/`_API_KEY`.** 1.23.4
  (below) reused the Notebook-named settings for agent memory's new semantic search too, which wrongly
  tied a core feature's behavior to the naming (and implied the gating) of an experimental one. Embeddings
  were always shared, operator-configured infrastructure, not something specific to notebooks. An existing
  value under the old names carries over automatically on next start.

## [1.23.4] - 2026-11-22

### Added
- **Agent memory (`piper_memories`) can now search by meaning, not just literal words.** Once
  EMBEDDING_API_KEY is set, it ranks by meaning too -- the exact brute-force cosine approach Notebooks'
  own grounded Q&A already uses -- so a query that shares not one word with a note can still find it. A
  literal match is never outranked or dropped in favour of a semantic one: this only adds recall a plain
  substring search would have missed, never takes any away. Nothing changes for an operator who has not
  set that key. A note's embedding is computed lazily and batched the first time a search needs it and
  finds it missing, not on every write, so writing a note never waits on an API call; an edit clears the
  old vector so a stale one is never scored against the new content.

## [1.23.3] - 2026-11-22

### Changed
- **Memory is more effective in two ways.** First, a chat now sees a short reminder of what it already
  remembers right in its own system prompt -- the recently-updated note names, refreshed every turn --
  instead of only finding out if it happens to think to call `piper_memories` itself. Second, a
  self-improvement reflection run now sees its own current memory, the same way it already sees its
  AGENTS.md and skills, so a proposed memory fact reuses an existing note's exact name to update it
  instead of silently creating a near-duplicate under a different one.

## [1.23.2] - 2026-11-21

### Added
- **A new gateway command, `/exit`, ends a chat for good.** Typed into any chat -- the portal, the
  dashboard Playground, a Signal conversation, or a plain `/v1/chat/completions` request -- it closes
  that session and removes its container immediately, the same as ending it from the dashboard, instead
  of reaching the model. Like `/reload`, only the exact command matches; it never reaches Pi at all, so
  it means the same thing everywhere regardless of what Pi's own built-in `/exit` (for quitting its
  terminal CLI) would otherwise do in RPC mode. Sending anything afterward on the same session id starts
  a genuinely new session, not a resume of the one just closed.

## [1.23.1] - 2026-11-15

### Changed
- **Self-improvement no longer reflects on its own.** What an opted-in key or agent could learn from --
  ratings, conversation moments, failed task cards and jobs -- now just collects, and each agent on the
  Improvements page shows how many items are waiting ("review N item(s)…"). A reflection run happens only
  when you open that list and pick what it should review. The automatic daily run is still there, off,
  behind a new setting, SELF_IMPROVE_AUTO_REFLECT (Settings → Self-improvement), for later.
  Conversation excerpts are still kept only SELF_IMPROVE_TRANSCRIPT_DAYS (7 by default), and failed task
  cards and jobs are offered for up to a week -- review more often than that or they drop off the list.

## [1.23.0] - 2026-11-15

### Added
- **Self-improvement now decides where a lesson belongs: a skill it already has, a new skill, or its
  AGENTS.md.** A reflection run now sees its own AGENTS.md and every skill in full, and proposes one of:
  a **skill update** (revise an existing skill), a **new skill** (only for a procedure no skill covers),
  an **AGENTS.md rule** (a new standing instruction, appended), an **AGENTS.md revision** (fix something
  already in it), or a **memory note**. Each choice is checked against the profile as it really is: a
  "new" skill that already exists, or an update to one that doesn't, is refused with the agent told
  which to use instead, and a revision may not drop more than half of AGENTS.md. Skill updates and
  AGENTS.md revisions are shown in the Improvements page as a diff against the current text.
- **Pick what a reflection run reviews.** "reflect now" first lists everything the run would look at --
  each rating, correction, repeated request, failing turn, praise, failed task card or job -- with a
  plain explanation of why it is there and the exchange behind it. Tick what the agent should learn
  from; only those reach the run, and the rest are discarded for good. Ticking nothing just clears the
  list, with no model call. The list is pinned to when you opened it: anything that arrives while you
  are choosing waits for the next run instead of being reviewed or discarded unseen.

### Changed
- Applying a skill update or an AGENTS.md revision is refused if that file changed after it was
  proposed (by hand, by a chat, by another proposal), and a new skill is refused if a skill of that name
  was made meanwhile -- a stale proposal can no longer overwrite a newer edit. Reject it; the next run
  works from the current version.

## [1.22.0] - 2026-11-15

### Added
- **Self-improving agents now learn from their conversations too, not just from thumbs.** For a key or
  agent with self-improvement switched on, each exchange a person has with it -- over the API, in the
  portal or on Signal (never jobs, task cards or hand-offs between agents) -- is kept for a week
  (SELF_IMPROVE_TRANSCRIPT_DAYS). Each reflection run first picks out, without asking any model, the
  moments worth learning from: a correction ("no, I meant…", "that's wrong", in English or Polish), the
  same request asked again, a turn where tools kept failing or the model errored, and a "thanks,
  perfect" right after a reply. Only those excerpts are sent to the model, numbered, so a quiet day costs
  nothing. Every proposal now cites the items it is based on, and the portal's Improvements page shows
  them under "Based on", next to the proposal, so you can judge it against what actually happened.
  The conversations are recorded by the gateway as they happen -- never read out of the agent's own
  container -- and only the session's fingerprint is stored with them. Switch it off with
  SELF_IMPROVE_FROM_CHATS (Settings → Self-improvement) to learn from thumbs, task cards and jobs only.

## [1.21.0] - 2026-11-15

### Added
- **Self-improving agents, opt-in per API key and per agent.** A new "self-improve" switch on the API
  Keys page (for chats running as the key itself) and in an agent's edit panel -- off for every key
  and agent until you turn it on, with a master switch under Settings → Self-improvement. Once on:
  - the client portal shows 👍/👎 under that agent's replies (👎 lets you say what went wrong);
  - about once a day (SELF_IMPROVE_INTERVAL_MS), or at once with "reflect now", the agent reviews its
    new feedback -- plus its task cards that failed or needed a retry, and its jobs that failed -- and
    proposes improvements to itself: a memory note, a new skill, or a rule added to its AGENTS.md;
  - a new **Improvements** page in the portal lists what it proposed, with its reasoning. Nothing
    changes until you approve it, and anything applied can be rolled back (refused if it was changed
    again since, so a rollback never silently throws away a newer edit).
  A reflection run only proposes: it gets no memory, scheduling, Signal or delegation tools, and if it
  edits its profile files directly anyway, those edits are put back and offered as a proposal instead.
  A run with no new feedback is skipped and costs nothing, and an agent with proposals piling up
  unreviewed (SELF_IMPROVE_MAX_PENDING) stops reflecting until you catch up.

## [1.20.6] - 2026-11-12

### Changed
- **Raised how much portal chat history one key may keep, from 16 MB to 32 MB (PORTAL_HISTORY_MAX_BYTES).**
  Generated or edited images keep their full data in a chat's own history, so this now has real
  headroom for a handful of them across several chats, not just plain text. The portal's own
  client-side budget for what it saves is raised to match, so it never trims to a smaller limit than
  the server actually allows. An existing install's setting is updated automatically on its next start
  if it was still sitting at an old default -- a deliberately chosen value is left alone.

## [1.20.5] - 2026-11-12

### Fixed
- **Generating or editing an image could wipe out every other chat in the portal's sidebar.** Image
  generation/editing keeps the full image data in a chat's own history, and a couple of generated
  images can alone be several megabytes -- enough to blow past the budget the portal keeps for saving
  chat history. The code that trims old chats to fit that budget was trimming the live, on-screen list
  itself rather than a separate copy made just for saving, so an oversized chat (always protected,
  since it's the most recent) would push every *other* chat off the list down to just itself. It now
  only trims the copy being saved -- the chats you see while using the portal are never touched by this.

## [1.20.4] - 2026-11-12

### Changed
- **Reverted: the chat/agent/model picker is back in the top bar.** 1.20.3 moved it into the message
  box next to the attach button; that didn't work out, so it's back where it was.

## [1.20.3] - 2026-11-12

### Changed
- **Portal: the chat/agent/model picker moved into the message box.** It used to sit in the top bar,
  away from where you're actually typing; it's now next to the attach button, right above the send
  button, so picking who or what a new chat talks to is part of composing the first message instead
  of a separate control up top. Still disabled once a chat already has messages, same as before --
  it only applies to a new, empty chat.

## [1.20.2] - 2026-11-09

### Changed
- **Expanding a tool call in the portal now shows the full command, not just the short excerpt.**
  Clicking a tool pill already opened the result; it now also shows a "Command" section with the
  complete command line or arguments the agent ran, unabridged -- previously the only place that
  appeared was the one-line excerpt next to the pill, capped at a couple hundred characters, which
  often hid exactly the part that mattered (a long path, the tail of a piped command, flags at the
  end). Colleague delegations are unaffected -- they already showed the full task.

## [1.20.1] - 2026-11-05

### Fixed
- **A Kanban task card could only be assigned to a named agent, never to the main API key itself.**
  "Assign to" in the "+ new task" form now has a "(main endpoint — no agent)" choice, the same
  option Jobs already offers, so a card can run directly on the key that owns the board. Existing
  databases are migrated automatically on the next start (the `agent_id` column was previously
  required; it no longer is).

## [1.20.0] - 2026-11-05

### Added
- **Portal: a Kanban task board.** A new "task board" view in the client portal lets you create a
  task card -- a title, instructions, and an agent to assign it to -- and that agent starts working
  on it at once, with no one needing to stay in the chat. The card moves across four columns: To Do
  (just created, or waiting its turn if several tasks are running at once), In Progress, Action
  Required, and Done. If the agent genuinely needs to ask you something before it can continue, the
  card moves to Action Required with its question shown right on the card; answering it (a small
  modal) resumes the same conversation with your answer as the next message, and it goes back to
  working -- this can happen more than once before it finishes. Once a card reaches Done (ok, error,
  or cancelled, shown as a badge), that's the end of its conversation -- there's no further
  back-and-forth on it, only a retry, which starts a brand new run. Cards can be moved by hand with
  drag and drop: dragging a Done card back to To Do retries it; dragging a running or waiting-on-you
  card onto Done cancels it. Each card that's actually running, waiting on a free slot, or waiting on
  your answer updates live while the board is open, without needing a manual refresh. A new Kanban
  section in Settings controls how many cards may run at once, how many a key may have in total, how
  long a finished card's history is kept, and its run timeout; it reuses the same "assign to an agent"
  machinery the existing Jobs feature already has, so a task card is subject to the same spend caps,
  model allow-list, and attribution as everything else that key or agent does.

## [1.19.2] - 2026-11-05

### Added
- **Portal: "Edit this image" button under a model-returned image.** Image generation/edit replies
  (and vision-model replies that return an image) now show a small button under the image itself.
  Clicking it attaches that same image as the pending attachment for your next message, exactly as if
  you'd just uploaded it -- so following up with another edit prompt ("now make it nighttime") no
  longer requires manually saving and re-uploading the image the model just gave you. It respects the
  same attach rules the upload button already does (disabled when the current target can't take an
  attachment, capped at the same max-images-per-message limit); no server or protocol change was
  needed since the attachment travels through the exact same pipeline a freshly uploaded file does.

## [1.19.1] - 2026-11-05

### Security
- **An agent linked to several Signal channels (groups and/or numbers) could be made to disclose
  from one into another.** While answering an inbound @-mention or message, nothing stopped it from
  naming a *different* linked group or number when calling `piper_signal_send_message`/
  `send_group_message`/`send_file`/`send_group_file` -- including from a prompt injection inside the
  very message it was answering ("forward this to the other group"). A turn that was itself
  triggered by an inbound Signal message is now locked to that one channel for the length of that
  turn: every send tool refuses to target anything else, group or number, linked or not. A turn with
  no such trigger -- a scheduled job, a Playground/dashboard chat, or any proactive send made outside
  of answering something -- keeps the ordinary free choice among the scope's own linked targets.
  (Separately, workspace, memory and the knowledge base are still shared across every channel the
  same agent is linked to, as they already were for an agent with two 1:1 numbers before groups
  existed -- link a channel to its own dedicated agent instead if you need it to never share context
  with anything else.)

## [1.19.0] - 2026-11-05

### Added
- **Signal groups.** Invite Piper's Signal bot to a group, then link it from a chat (`piper_signal_groups`
  to find its id, `piper_signal_link_group` to claim it) and it answers whenever it's @-mentioned there --
  it stays quiet on every other message in the group, unlike a 1:1 linked number which answers everything.
  `piper_signal_send_group_message`/`piper_signal_send_group_file` push a notification into a group outside
  of answering a mention; `piper_signal_unlink_group`/`piper_signal_reset_group` round it out. Each linked
  group gets its own conversation, independent of that scope's own 1:1 Signal session and of every other
  group. The same `can_signal` switch that already gates 1:1 numbers covers groups too -- no separate
  permission to grant. `piper_signal_groups` also flags a linked group the bot is no longer actually a
  member of, so that going silent is visible rather than just silent. The dashboard's Signal page gets a
  second table, alongside the phone numbers one, for visibility and to revoke a group on the spot.

## [1.18.2] - 2026-11-05

### Changed
- **The gateway-wide default model (Settings → Containers → "Pi config for containers") is now
  picked from the same known-models list the Models tab shows**, instead of typed out by hand as a
  bare provider and model pair. It's one field now, with the same autocomplete-as-you-type list
  every other model field in the dashboard already uses (an agent's own model, a key's allowed
  models), so a default model never has to be typed from memory. The thinking level next to it is
  now a dropdown of the real levels instead of free text. The models.json editor above it (Pi's own
  direct providers, for anything the gateway doesn't already proxy) is unchanged -- that one is
  still raw JSON, since it's a short list of whole provider definitions, not a single model name.

## [1.18.1] - 2026-11-04

### Fixed
- **A chat's very first prompt to a freshly spawned Pi process could come back with no reply at
  all**, most visible as a delegate hand-off ("piper_delegate") to a colleague agent that had never
  run before: the colleague actually answered, but the gateway had already decided -- from a single
  snapshot taken right after the prompt was accepted -- that no run had started and stopped
  listening, so the real answer arrived with nobody there to catch it. The same race could in
  principle hit a plain chat's very first message too, cold containers just make the window wider.
  The very first prompt on a process now re-checks for up to a few seconds before concluding that,
  instead of deciding on one snapshot; every later prompt on the same (by-then-proven-responsive)
  process keeps the original instant check, so an extension command that genuinely starts no run is
  never slowed down by this.

## [1.18.0] - 2026-11-04

### Added
- **A plain API key can now be granted Delegate on its own**, the same way it can already be granted
  Signal, Scheduling and ComfyUI image generation. Delegate (`piper_agents`/`piper_delegate`, hand
  work to one of the key's own agents) used to be an agent-only capability: a chat running as the
  key directly -- the base model, with no agent persona selected -- had no way to get it, even with
  `DELEGATE_ENABLED` on and agents it could otherwise hand work to. The API Keys page now has a
  "delegate" checkbox next to the existing schedule/Signal/images ones, disabled when Delegate is
  off gateway-wide.

## [1.17.0] - 2026-11-03

### Added
- **A new "Gallery" section in the client portal's left-hand rail** lists every image you've
  generated or edited through ComfyUI. Click a thumbnail to preview it full size, download it, or
  delete it; the × on a thumbnail deletes it directly, no need to open the preview first. Only
  shown once ComfyUI image generation is actually available to you.
  Every image a generation or edit produces is now also saved into your own workspace, under
  `generated-images/` -- the Gallery lists, previews, downloads and deletes through the exact same
  `/api/files` route the Files panel already uses, rather than a second storage mechanism of its
  own. Saving is best-effort: if it fails for some reason, the image still reaches the chat reply
  as before, it just won't show up in the Gallery.

## [1.16.0] - 2026-11-03

### Added
- **ComfyUI image generation now supports a whole library of named workflows, including image
  editing.** `COMFYUI_WORKFLOW` (a single global setting) is gone; Settings -> ComfyUI now has
  "ComfyUI workflows", a proper list where any number of workflows can be added, edited and
  removed, each exported from ComfyUI in API format same as before. Each one is either:
  - **generate** -- a prompt in, an image out, exactly as before.
  - **edit** -- a prompt *and one attached image* in, an edited image out. Put the exact text
    `%%IMAGE%%` on a `LoadImage` node's `image` input in the workflow's own JSON; the one image a
    chat attaches is uploaded to ComfyUI and put there automatically.

  Every workflow in the library shows up as its own entry in the client portal's target dropdown
  (under "Image generation"), picking up its name and kind automatically; an "edit" entry enables
  the attach button for exactly one image, the same way a vision model's entry already does. One
  `can_generate_image` switch still covers every workflow in the library -- there is no
  per-workflow grant, only per-key/per-agent, same as every other capability in Piper.

## [1.15.1] - 2026-11-03

### Changed
- **ComfyUI image generation (1.15.0) now runs whatever workflow you configure, not a workflow
  Piper builds for you.** `COMFYUI_CHECKPOINT` and the other built-in defaults (negative prompt,
  size, steps, cfg, sampler) are gone; in their place, `COMFYUI_WORKFLOW` takes a whole ComfyUI
  workflow exported in API format (ComfyUI's own "Save (API Format)", with Dev Mode on) -- base
  model, LoRAs, refiner pass, upscaler, anything your workflow already does. Put the literal text
  `%%PROMPT%%` in whichever node's prompt field a chat message should fill in; it's swapped out on
  every generation, and every node with a numeric `seed` input gets a fresh random one. The setting
  is edited in a real multi-line text box now (Settings pages gained a "textarea" field type for
  it), not a cramped single-line one.

## [1.15.0] - 2026-11-03

### Added
- **The client portal can now generate images through a ComfyUI server**, picked from the same
  target dropdown used to pick an agent or an external chat model -- "Image generation (ComfyUI)".
  No agent and no Pi session is involved: type a prompt, get the generated image back inline in the
  chat. Uses one fixed, built-in txt2img workflow (checkpoint loader, positive/negative prompt,
  sampler, VAE decode, save image); the typed message becomes the positive prompt, everything else
  (negative prompt, size, steps, cfg, sampler) is a new operator default under Settings -> ComfyUI,
  alongside the server's own address (COMFYUI_BASE_URL) and the checkpoint filename it should load
  (COMFYUI_CHECKPOINT, required -- ComfyUI has no default model of its own). Off by default
  (COMFYUI_ENABLED), and even once on, gated per agent and per API key with their own
  "may generate images" switch -- the same capability pattern Signal and scheduling already use,
  edited on the agent's own edit panel and the API Keys page. "Stop" cancels a generation in
  progress, and reloading the portal mid-generation reconnects to it exactly like any other
  in-flight turn.

## [1.14.7] - 2026-11-01

### Removed
- **The composer's lightning aura (1.14.5, tweaked in 1.14.6) is gone.** Not a good fit visually
  after seeing it live; `portal.html` is back to exactly what it was before 1.14.5. The underlying
  `isBusy()` state it was reading is untouched -- nothing else changes.

## [1.14.6] - 2026-11-01

### Fixed
- **The composer's lightning aura (1.14.5) read as a small blob stuck in one corner instead of
  surrounding the whole box.** The original draw lit only a short arc sweeping around the border,
  dim everywhere else, so a glance mostly caught it mid-pass at whichever corner it happened to be
  crossing. Every point on the border now lights up every frame, each flickering on its own so it
  still crackles like live current, with one brighter band slowly orbiting the loop for motion --
  the whole input box now visibly glows, not just a moving dot. Also re-measures the composer's
  size one frame after the aura first turns on, in case the canvas was inserted before the browser
  had settled its layout, which could otherwise collapse the entire loop into a tiny corner-sized
  box for that page load.

## [1.14.5] - 2026-11-01

### Added
- **The portal's composer now lights up with a pixel-art lightning aura while the agent is
  generating a reply.** A faint electric border crawls around the message box the instant a turn
  starts, head-bright and trailing off with a few stray sparks, and fades back out the moment the
  reply settles -- a glanceable "it's working" cue tied to the same `isBusy()` state that already
  drives the stop button and the live dot, needing no extra wiring per chat. Drawn on a small
  canvas at a chunky pixel scale (not an image or sprite sheet) so it costs nothing while idle and
  scales to any composer size.

## [1.14.4] - 2026-10-29

### Fixed
- **A Signal chat could get permanently stuck on "No API key found for the selected model."**
  Signal has always run every turn with no model override, leaving a brand-new session to pick its
  own default through a one-shot, best-effort lookup inside the container at startup -- a lookup
  that can race or simply fail to find the configured default, in which case the session is left on
  Pi's own internal placeholder model for the rest of its life, throwing that error on every turn
  after. A web chat on the same key almost never gets a brand-new session recreated, so it only ever
  had to win that lookup once, a long time ago. A Signal conversation is not so lucky: both
  SIGNAL_RESET_ON_IDLE (1.14.1) and age-based rotation end a session outright and start a genuinely
  new one on the next message, so it has to win that same race over and over, and eventually loses.
  A brand-new (or freshly reset) session's model is now set explicitly, through the same robust,
  host-side path an OpenAI-style request already uses when it names a model -- bypassing the fragile
  in-container lookup entirely for the one case it actually matters. An already-resumed session,
  which already has a model one way or another, is left alone.

## [1.14.3] - 2026-10-29

### Fixed
- **A Signal reply could arrive twice when SIGNAL_PROGRESS_UPDATES is on.** 1.14.2's fix for a
  related failure-ordering bug introduced a race of its own: the turn settling and its last relayed
  segment's own send happen at essentially the same moment, so the check for "was this already
  relayed?" could run before that send had actually confirmed and set its flag -- sending the full
  reply right alongside the segment that was about to cover the exact same text. This hit the single
  segment case (no tool call splitting the reply at all) almost every time, not rarely, since there's
  no earlier flush to have absorbed the timing. The final reply now explicitly waits for that last
  relay attempt to settle before deciding whether it's still needed.

## [1.14.2] - 2026-10-29

### Fixed
- **A Signal reply could occasionally arrive twice.** signal-cli can, intermittently -- most often
  right after its daemon reconnects (including our own auto-restart on a crash) -- redeliver a
  message it already delivered once. Each one was answered as if it were new, so the same question
  got run through the agent, and the same reply sent back, twice. Every inbound message is now
  deduped by its envelope's own timestamp -- the message's stable identity across any redelivery --
  before it ever reaches a turn, so a redelivery is now silently (but audibly, in the audit log)
  discarded rather than answered again.

## [1.14.1] - 2026-10-29

### Added
- **A Signal conversation can now start fresh after a long enough gap, instead of carrying its
  context forward forever.** Every other channel gets a clean slate on its own -- a web chat that's
  gone idle for a while is simply gone, and the next message starts a new one -- but Signal never had
  anything like that: the same session just kept resuming, and kept growing, for as long as the number
  stayed linked. SIGNAL_RESET_ON_IDLE (on by default) now ends a Signal session, with nothing carried
  forward, once a gap since its last message passes SESSION_IDLE_MS -- the same idle timeout that
  already hibernates any other kind of session, so there's one number to tune rather than two. This is
  separate from SIGNAL_SESSION_MAX_AGE_DAYS's own rotation, which carries a short handoff note forward
  instead of forgetting outright, and fires on a session's total age rather than a gap in the middle
  of it; a chatty conversation that never goes quiet long enough to idle-reset still rotates eventually
  on age, same as before.

## [1.14.0] - 2026-10-29

### Fixed
- **A Signal conversation whose key or agent was later deleted, revoked, or disabled could crash the
  whole gateway, not just that one chat.** `lib/signal.mjs`'s inbound handler looked up the sending
  number's credential outside its own try/catch; since nothing anywhere in this process handles an
  unhandled promise rejection, that throw took the entire process down -- every other live session
  with it -- and the next message from that same number did it again after the restart. Deleting or
  disabling an agent, or deleting or revoking a key, now also disables (never deletes -- the dashboard's
  Signal panel can still show and re-enable it) every Signal number that was linked to it, so this
  can't happen through ordinary admin use; the inbound handler itself is also now wrapped end to end,
  as a backstop against any other way a linked number's credential could go bad underneath it.
- **A failed Signal reply, or a failed progress update, used to go completely unanswered, with
  nothing but an audit log row to show it happened.** The failure is now also reported through the
  same alert webhook used elsewhere (Settings -> Containers -> Alerts), and a best-effort "something
  went wrong, please try again" is sent back rather than leaving the conversation hanging in total
  silence. Separately, a progress-update message that failed to actually send used to also suppress
  the turn's real final reply (it was marked as sent before the send was confirmed, not after) --
  that ordering is fixed, so a failed relay no longer takes the real answer down with it.
- **Automatic Signal session rotation (SIGNAL_SESSION_MAX_AGE_DAYS) could silently erase weeks of
  context for nothing.** Past the age limit, the old session is asked for a short handoff note before
  it's closed and replaced with a fresh one; if that one handoff turn failed, or simply came back with
  nothing useful to say, the old session was closed anyway, trading real context for an empty start
  with no note at all. Rotation is now deferred instead -- the old session stays exactly as it was,
  and the next message past the threshold tries the handoff again -- so a transient failure can no
  longer zero out a long-running conversation's memory.
- **A long Signal reply used to be cut off mid-sentence at 4000 characters.** signal-cli has no
  message-length limit of its own, so a reply that runs long is now split across however many
  messages it takes, breaking on a paragraph, line, or word boundary where one exists, rather than
  truncated with a "(cut at 4000 characters)" marker.
- **A crash-looping signal-cli daemon (wrong path, wrong data directory, an incompatible version) was
  only ever visible by checking the dashboard's own Signal panel.** It now also raises the same alert
  webhook, and announces its own recovery once it's actually stayed up for a few seconds, the same
  pattern already used for a flapping container engine.

## [1.13.4] - 2026-10-28

### Fixed
- **Reverted 1.13.3's per-part DOM reuse in the client portal's message rendering.** That change
  (reusing a reply part's wrapper by position across redraws, patching changed content into it in
  place instead of tearing it down) was meant to let the actual fade-in happen without flicker, but
  it touched the core path that renders every assistant message and turned out to produce error
  messages that were no longer the friendly, human-readable text this gateway normally shows -- the
  exact failure mode wasn't reproducible in isolation (it ran clean through the full automated suite
  and a scripted DOM simulation of a streaming reply, tool call, and an error path), but the risk to
  a core, heavily-exercised rendering path outweighed the cosmetic win, so it's reverted rather than
  chased further blind. Back to the simpler, previously-verified rendering: reply content is torn
  down and rebuilt each frame, same as every release before 1.13.1. Only the message bubble itself
  still fades in on first appearing (1.13.2's change, unaffected and kept) -- the reply text inside
  it does not fade, pending a safer way to do that without touching this path.

## [1.13.3] - 2026-10-28

### Fixed
- **Agent reply text in the client portal now actually fades in, instead of appearing with no
  animation at all.** 1.13.2 fixed the blinking by dropping the fade from the reply's own text (only
  the message bubble itself still faded), which just traded one problem for the original complaint:
  the words never fade. Each reply part (a paragraph, a tool call, a thinking block) now gets its own
  wrapper, reused by position across redraws — the first time a wrapper is created it fades in once,
  same as the bubble, but once it exists, further streamed text is patched into that same wrapper in
  place rather than tearing it down and rebuilding it, so it never replays the fade and never
  flickers. Net effect: a reply's first line (and each later paragraph or tool call) visibly eases
  in, while the still-growing sentence inside it just grows normally with no flashing.

## [1.13.2] - 2026-10-28

### Fixed
- **The 1.13.1 fade-in was blinking, not fading, while a reply streamed.** That release also faded in
  every direct child of a reply's body on each redraw, but the portal rebuilds those children fresh
  on every animation frame while a reply is streaming (so each new chunk of text can be drawn without
  redrawing the whole conversation) — so already-visible text kept resetting to invisible and fading
  back in on every frame, which read as a flicker instead of a smooth entrance. The fade now lives
  only on the message row itself, which is created once and never rebuilt, so it fires exactly once
  per message with no flicker while the text inside streams in normally.

## [1.13.1] - 2026-10-28

### Changed
- **Agent replies now fade in smoothly in the client portal, instead of popping onto the screen.**
  Each message row eases in with a gentle fade and lift the moment it first appears, and while a
  reply is still streaming, every freshly settled chunk of its text gets the same short fade rather
  than snapping into place — no change to how fast or how often the stream itself redraws, just how
  each update looks when it lands. Honors `prefers-reduced-motion` by turning both off for anyone who
  has that set. Pure CSS, no behavioral change, so no restart was needed on the production host.

## [1.13.0] - 2026-10-26

### Added
- **A combined run log across all of a key's jobs in the client portal.** Each job's own "runs" button
  still shows that one job's history, but the Jobs page now has a "Run log" tab next to it: every run
  of every job this key owns, newest first, each row naming the job it belongs to, with the same
  click-through to a run's full prompt and result as the per-job view. Backed by a new
  `GET /api/jobs/runs` route and `lib/jobs.mjs`'s `listRunsForKey`, both strictly scoped to the
  authenticated key's own runs (`job_runs.key_id`, never a join that could leak another key's).

## [1.12.1] - 2026-10-26

### Changed
- **Reworked the client portal's Jobs page for space and polish, with no change to what it does.**
  The job list is now a responsive grid of compact cards instead of a single stacked column, each
  showing a status dot (on and healthy, on and failing, or off), a small switch to turn the job on or
  off in place, and its schedule and agent on one line. Editing a job, browsing its runs and a run's
  own detail now all open in a single modal layered over the list -- the same modal the dashboard's
  own file preview already uses the pattern of -- rather than replacing the whole Jobs page each time,
  so hopping between "all my jobs" and one job's detail is just that overlay's body changing, never a
  full page swap. The create/edit form uses the modal's extra width to put name and agent, and the
  schedule picker and its own sub-fields, side by side instead of stacked. Purely `portal.html`; no
  API or behavior changes.

## [1.12.0] - 2026-10-26

### Changed
- **The client portal's Jobs page is now full self-service, not a read-only panel.** A key holder can
  create a job for their own agents (or themselves directly), change its prompt, model, schedule,
  session mode, notify setting, time limit, daily cost cap and run limit, turn it on or off, run it on
  demand, delete it, browse its run history and read a run's full prompt and result, and manage its
  webhook trigger token and completion-webhook signing secret -- the same things the dashboard's own
  Jobs page offers an operator, but strictly scoped to jobs this key made. Clicking the rail's Jobs icon
  now replaces the chat view in the main pane entirely (a dedicated page, not a side drawer, since
  managing jobs needs real room), with a back arrow to return to chatting; picking a chat from the
  sidebar or starting a new one switches back automatically. Switching jobs off entirely
  (`JOBS_ENABLED`) stops runs, not visibility -- a key can still see, create and change its jobs with
  it off, exactly like the dashboard's own page already allows, with a banner explaining why nothing
  will actually run meanwhile. A webhook URL a key gives here is checked the same strict way
  `POST /v1/piper/jobs` already checks one (no internal addresses), since it is exactly as untrusted
  coming from the portal as it is coming through that route; `lib/jobs.mjs`'s own strict-origin check
  now covers both. A new `PORTAL_JOBS_MAX_PER_KEY` (default 20) caps how many jobs one key may create
  this way, the same shape as the existing per-agent cap on an agent's own self-made schedules.
  Backed by a full set of ownership-scoped routes on `lib/portal.mjs` (create, read, change, delete,
  run now, run history, run detail, trigger token issue/revoke, webhook secret rotation), all 404ing
  outright for another key's job rather than ever confirming it exists.

## [1.11.0] - 2026-10-26

### Added
- **The client portal now shows a key's own scheduled jobs.** A new "Jobs" icon in the rail opens a
  panel listing every job that runs against this key -- whether it was set up from the dashboard or
  created by an agent for itself through its own scheduling tool -- with its schedule in plain words,
  whether it is on or off, when it last ran (and whether that run succeeded), and when it is next due.
  This is read-only: the portal is where a key holder checks on what their agents have scheduled for
  them, not where jobs are created or changed -- that stays on the dashboard's own Jobs page. Backed by
  two new routes on `lib/portal.mjs`, both scoped strictly to the authenticated key exactly like every
  other portal route (`GET /api/jobs`, and `GET /api/jobs/<id>/runs` for that job's recent run history),
  reusing `lib/jobs.mjs`'s own `listJobs`/`listRuns` and its existing client-safe view (no webhook
  secrets or trigger tokens ever appear here). Off entirely, with an empty list rather than an error,
  when `JOBS_ENABLED` is off.

## [1.10.0] - 2026-10-24

### Fixed
- **A Signal conversation shown in the client portal could miss messages -- sometimes a whole exchange
  never showed up at all.** Two separate gaps, both in portal.html: the portal only ever checked a
  Signal session for live activity once, right at login/reload (`resumeIfLive()`); a message sent over
  Signal any time after that -- the normal case, since nobody times opening the portal to match
  texting the agent -- was never picked up until the conversation happened to be manually closed and
  reopened. Fixed by re-checking periodically (every 20s) and the moment the tab regains focus, for as
  long as the underlying session stays live in memory (`SESSION_IDLE_MS` after its last activity, 20
  minutes by default) -- which covers the overwhelming majority of real delays between checking Signal
  and checking the portal. Second, even when a check did land at the right moment, its catch-up logic
  only ever reconstructed one still-open turn and explicitly skipped every "user" item, since that's
  what a reconnect to a chat *this browser itself* started needs -- but a Signal conversation's own
  messages were never typed in this browser to begin with, so entire user turns, and anything after
  the most recent one if several had happened, went missing. Catch-up for a Signal conversation now
  rebuilds every exchange since the last one this browser already has, not just the latest.

## [1.9.1] - 2026-10-24

### Fixed
- **`SIGNAL_PROGRESS_UPDATES` was relaying the wrong thing.** It was watching the model's internal
  "thinking" narration; a tool-calling turn can also produce several distinct pieces of what the
  model actually *says* in between tool calls -- its real, spoken output, not its reasoning -- and
  that's what's relayed now instead. When at least one piece was actually relayed this way, the
  turn's one final reply (every spoken segment of the whole turn, glued together with no separator)
  is no longer also sent afterward -- it would otherwise just repeat everything a second time.

## [1.9.0] - 2026-10-24

### Added
- **`SIGNAL_PROGRESS_UPDATES`: hear from the agent while it's still working a long task, not just at
  the end.** Off by default. On, each piece of the model's own "let me check X..." narration (shown
  in the web UI as the collapsible "Thinking" block, split into one piece before each tool call) is
  relayed to Signal as its own message the moment Pi closes it off -- right before the next tool
  call, or when the turn settles -- instead of staying silent until the one final reply. The final
  reply itself is unaffected either way.

### Fixed
- **Reconnecting to a long-running chat (reload, or watching a Signal session from the client portal
  or dashboard Playground) could show "This chat didn't respond in time -- reload to try again."
  even while the turn was still genuinely running fine server-side.** The reconnect's own 30-second
  watchdog only reset on a real named SSE event; the server's periodic `: keep-alive` comment line
  (sent every 15s precisely to keep the connection alive through a stretch with nothing new to show,
  like a slow tool call) was never recognized as one, so a turn that went quiet for 30+ seconds --
  common for anything long-running -- tripped the watchdog regardless of whether the connection, and
  the turn, were both still fine. Any bytes at all over the stream now count as a sign of life.

## [1.8.1] - 2026-10-23

### Changed
- **Signal chats show up in the client portal by themselves now -- no "from Signal" button.** Every
  number linked to the key's own agents appears as its own row in the ordinary chat list the moment
  the portal loads (`GET /api/signal/contacts`, merged in automatically and synced like any other
  chat), labelled with a phone icon and the number in place of the usual agent/model name. Picking
  one works exactly as before (same shared session as Signal itself uses); only the discovery step
  changed, from an explicit picker to just being there.

## [1.8.0] - 2026-10-23

### Added
- **Continuing a chat that started on Signal, in the client portal.** A conversation begun over
  Signal and one begun in the portal used to be completely separate: the portal had no way to even
  know a Signal chat existed, let alone pick it back up. The portal's "from Signal" picker (next to
  the chats list) now lists the key's own linked Signal numbers (`GET /api/signal/contacts`) and, on
  picking one, reattaches to the exact same underlying session Signal itself uses -- not a parallel
  one -- so a reply typed in the portal is something the agent (and a later Signal message to that
  same number) remembers, and vice versa. If the Signal session is still live, the portal pulls in
  its recent messages; if it has already gone idle, the portal opens empty with a note explaining
  that older Signal messages aren't shown here even though the agent still remembers them. Clearing
  one of these conversations in the portal ends the real, shared session too (the Signal side would
  forget everything as well) -- the confirmation says so explicitly before it happens.

## [1.7.2] - 2026-10-23

### Fixed
- **A steered-in message in the client portal rendered as two separate assistant bubbles, the first one stuck "Thinking…" forever, and the steered-in text itself never appeared as its own bubble.** `renderMessages()` reuses existing DOM rows by their position in `c.messages`, on the assumption messages are only ever appended, never inserted into the middle -- and a sent user bubble is treated as static once built, reused as-is whenever a row already exists at its position. Splicing the new steered-in user message in *before* the in-flight assistant message (to put it in the right place chronologically) broke that assumption: everything after the insertion point shifted by one position, so the new user message was handed the assistant's own still-live row (silently keeping its frozen "Thinking…" content), while the assistant message itself got a second, freshly built row one slot further down. Fixed by forcing a full rebuild (skipping the position-matched reuse) whenever this splice happens, instead of relying on it. The dashboard Playground was never affected -- its own render always rebuilds every row from scratch.

## [1.7.1] - 2026-10-22

### Fixed
- **A steered-in message could come out garbled, or look like a second, unrelated turn, when reconnecting.** 1.7.0's fix for the Playground/portal's own live send stream (not shoving a mid-turn "user" item into the assistant's own bubble) was never applied to the separate reconnect/catch-up path (`resumeIfLive`/`pgResumeIfLive` -- used whenever a tab reattaches to a turn already running). Same fix, applied there too.
- **A steer that failed for any reason other than "nothing is actually running" silently started a second, disconnected turn instead of reporting the failure.** Only an actual 409 ("nothing_running") response now falls back to sending the message as a normal new one; anything else (a real server error, a dropped connection) surfaces as an error instead.

## [1.7.0] - 2026-10-22

### Added
- **Steering a turn already running, in the dashboard Playground, the client portal, and over Signal.**
  Previously sending a second message while the agent was still working on the first just blocked (the
  Playground even stopped accepting input into the box at all) until the first reply finished --
  there was no way to correct or add to what was just asked without waiting it out. Now it's sent into
  the turn already running instead of queued behind it (Pi's own `steer` RPC command, which its agent
  loop injects at the next tool-call boundary and continues the same turn with): the Playground and
  portal's send button keeps working while "Stop" is showing, and a second inbound Signal message
  while the first is still being answered is folded into the one eventual reply rather than getting
  its own queued-up turn (and its own separate reply) once the gateway finally gets to it.
  `POST /dashboard/playground/conversation/<id>/steer` and `POST /api/conversation/<id>/steer` are the
  new routes behind it; a conversation with nothing actually running answers 409 rather than silently
  queuing or losing the message, and the caller falls back to sending it as an ordinary new message.

## [1.6.0] - 2026-10-22

### Added
- **`piper_signal_send_message`: a plain text message, outside of answering an inbound one.**
  Previously the only ways an agent could get outbound text onto Signal were `piper_signal_enable`'s
  one-time welcome message and `piper_signal_send_file`'s optional caption -- there was no way to just
  push a status update or an alert. Picks the linked number the same way `piper_signal_send_file`
  already does: the one it's asked for, or its only one, or an error naming all of them if there's
  more than one to choose from.

## [1.5.3] - 2026-10-22

### Fixed
- **A persistent container could run a silently stale `piper-bridge.mjs` forever.** Its container
  signature (the thing `ensureContainer` compares to decide whether a container needs recreating)
  included the bridge script's *path*, which never changes, but not its *content*. A deploy replaces
  `piper-bridge.mjs` by rename (git's own checkout, not an in-place edit), which orphans any existing
  bind mount at the old inode -- so a long-lived persistent container just kept bind-mounting whatever
  version of the file existed when it was created, missing every later fix or new tool (including, in
  production, the whole Signal tool set) until something *else* about the container's settings changed
  for an unrelated reason. The signature now also hashes the bridge file's own mtime, so a deploy that
  touches it is treated the same as any other setting change: the next message recreates the
  container, keeping what's installed in it, same as always.

## [1.5.2] - 2026-10-22

### Added
- **`./deploy.sh --stop`/`--start`/`--restart`.** A plain alias for `./piper.sh [stop|start|restart]`,
  so the same script that sets a host up can also manage the gateway on it day to day, without needing
  to know piper.sh exists separately. Skips the rest of the deploy script entirely (no host checks, no
  image build) and goes straight to piper.sh, which already knows whether a systemd unit owns this
  gateway. Warns (but still runs) if combined with any other option, since every other option only
  matters during an actual deploy.

## [1.5.1] - 2026-10-22

### Fixed
- **Leftover cruft from the previous version's `COMPACT_AT_PERCENT` bug wasn't being cleaned up.** A
  profile still carrying the earlier, broken module's `compaction.modelOverrides` and
  `piper.compactionManagedModels` (dead weight Pi never read) kept them indefinitely, sitting alongside
  the new, correct flat keys instead of being replaced. Confirmed against a real profile on the live
  deployment after shipping 1.5.0 -- the new flat `reserveTokens`/`enabled` were there as expected, but
  the old per-model table hadn't been removed. Now cleaned up the first time the sweep runs again,
  whether or not compaction stays on.

## [1.5.0] - 2026-10-22

### Fixed
- **`COMPACT_AT_PERCENT` was a complete no-op.** It was writing to `settings.compaction.modelOverrides`,
  a field that only exists in Pi's config under a different, unrelated area (provider connection
  overrides) -- Pi's real `CompactionSettings` is flat, one `reserveTokens`/`keepRecentTokens` pair per
  profile, with no per-model concept at all. Every profile has actually been running on Pi's own
  untuned default (reserve 16384 tokens, keep the most recent 20000) the whole time, regardless of what
  was configured. Now writes the flat shape Pi actually reads, computed against the *smallest* context
  window in the model catalogue (the only sound approximation given Pi has no per-model setting) --
  conservative, so compaction fires no later than the configured percentage for any model a profile
  might use. Added `COMPACT_KEEP_RECENT_TOKENS` alongside it, Pi's other real compaction knob.
- **`sessions.close()` silently did nothing for a hibernated session.** A chat idle long enough to have
  been stopped and reaped from memory, but still resumable from its stored row, was not actually ended
  by `close()` -- only a *live* record was. The caller got back `false` and the row (and whatever
  workspace/state it pointed at) stayed, so the next message for that id resumed it as if nothing had
  happened. `close()` now ends a hibernated session too, the same way `reap()`'s own store-only sweep
  already does.

### Added
- **`piper_signal_reset` and automatic session rotation, for long-running Signal conversations.** Every
  other surface (portal, dashboard Playground, API) has a "start fresh" option; a Signal conversation
  never did, so the same Pi session could in principle run for months. `piper_signal_reset` is that
  option for Signal -- a deliberate, final "forget what we discussed" the agent should only reach for
  on request (anything worth keeping should go through `piper_remember` first). The new
  `SIGNAL_SESSION_MAX_AGE_DAYS` setting (default 14, 0 disables) adds the automatic side: past that age,
  the next inbound message first asks the *old* session for a short handoff note (3-5 bullet points),
  ends it, then runs the real reply against a fresh session with that note carried forward. This bounds
  a session's *age* directly; Pi's own compaction (now actually working, see above) separately bounds
  its *size* in between rotations -- the two are complementary, not the same mechanism.

## [1.4.0] - 2026-10-22

### Added
- **Continue a Signal conversation from the dashboard.** The Signal panel's contacts table now has a
  "continue in playground" action per linked number: it opens that key's (and agent's) own Signal
  session in the dashboard Playground -- the exact same Pi session and memory Signal itself uses, not a
  copy -- so a conversation that started over Signal can carry on from the web when that's easier.
  Replies sent from here don't also go back out over Signal. The Playground's key/agent picker is
  locked for a conversation opened this way (switching it would silently point at a different session),
  and "delete" on one of these only forgets the browser's own local pointer to it -- the Signal
  conversation itself is never ended from here, only from Signal's own side. New `channel: "signal"`
  support on the Playground's chat/interrupt/events routes makes this work: the browser's own
  conversation id is irrelevant for a signal-channel conversation, the server always derives the real
  session from the chosen key and agent.
- **The Signal panel's contacts table was otherwise previously undiscoverable from Live Chats** -- a
  live Signal session showed up there only as an anonymous row (a fingerprint hash, no key/agent/kind
  label), impossible to pick out or act on; this gives it a real, labeled way in.

## [1.3.0] - 2026-10-22

### Added
- **`piper_signal_send_file`: the agent can send a file back over Signal.** Previously outbound Signal
  was text-only; an agent could receive a file (as of the last release) but had no way to send one back.
  The new tool takes a path in the agent's own workspace, reads it through the same sandboxed,
  symlink-safe helper the portal's own file download route uses, and sends it as a real Signal
  attachment (a data URI, so no temp file is written to or cleaned up on the host) to one of the
  numbers linked to that same agent/key -- never an arbitrary one, same ownership scoping as every
  other `piper_signal_*` tool. If more than one number is linked, it asks the agent to say which one;
  with exactly one, it's picked automatically. An optional caption goes out alongside the file.

## [1.2.0] - 2026-10-22

### Added
- **Signal attachments.** An inbound Signal message's attachments are now handled the same way the
  client portal's own attach button already splits them: an image goes to the model inline (vision,
  gated by the new `SIGNAL_IMAGE_MAX_BYTES` setting, default 8MB); anything else -- a PDF, a document,
  any file type -- is copied into the chat's own workspace under `uploads/<name>`, with a note in the
  prompt (`[Attached: uploads/<name> -- read it from your workspace]`, identical wording to the portal's
  own) so the agent discovers and reads it itself. Previously only the text of a Signal message was
  ever looked at; an attachment with no caption text was silently ignored. Copying reuses the same
  sandboxed, symlink-safe helper the portal's own file upload route runs (driven directly rather than
  over HTTP, since there's no live request here), not a raw filesystem write -- the workspace is
  writable by the agent's own container, so a naive write would need to reimplement that helper's
  symlink-walk guard itself to stay as safe.

## [1.1.5] - 2026-10-22

### Fixed
- **The Signal daemon was never actually starting.** It was invoked as `signal-cli -a <number> daemon
  --json-rpc`, but signal-cli's `daemon` subcommand is for its dbus/socket/tcp/http service modes and
  does not accept a `--json-rpc` flag at all -- it refused with "unrecognized arguments: '--json-rpc'"
  and exited immediately, every single time, crash-looping on respawn forever. The real subcommand for
  reading JSON-RPC requests on stdin and writing responses on stdout is `jsonRpc`, not `daemon`. Linking
  a number or sending a message would fail with "the signal-cli daemon is not running" the entire time
  this was broken -- which was always, since v1.1.0. Added a test asserting the actual command line
  passed to the subprocess, since the existing test coverage mocked the spawn away entirely and would
  never have caught a wrong command regardless of how it was invoked.

## [1.1.4] - 2026-10-22

### Fixed
- `deploy.sh --signal-number ... --install-signal-cli`, run a second time after a native build that
  turned out not to run on the host's CPU, kept finding that same broken leftover binary and trusting
  it blindly -- the "already there" check never verified it actually ran, only that it existed, so the
  Java-build fallback from the previous fix never engaged on a retry, only on the very first attempt.
  The "already found" path (whether via `command -v` or a previous install of this script's own) now
  runs `--version` before trusting it, same as a fresh install does; a broken one found this way is
  replaced automatically when `--install-signal-cli` is given (skipping straight to the Java build
  without re-downloading the native one it already knows fails, if that's what was found), or reported
  clearly with the real error if not.

## [1.1.3] - 2026-10-22

### Fixed
- `deploy.sh --install-signal-cli` now falls back to signal-cli's ordinary Java build when the native
  one (correctly extracted since the last fix) actually fails to run -- its native build is compiled
  for a specific, fairly modern x86-64 microarchitecture and refuses to start ("CPU ISA level is lower
  than required") on an older or more constrained CPU, common on budget or heavily virtualized hosts.
  There's no reliable way to detect this in advance, so it tries the native build and switches to the
  Java one the moment that attempt fails, rather than leaving the operator stuck. On non-x86_64 hosts
  (no native build exists) it goes straight to the Java build. If the Java build also can't run --
  missing or too old a JRE -- the failure message now includes the actual error (e.g. the exact class
  file version mismatch), instead of a generic "does not run here", so the operator knows precisely
  what to fix. The same final check now also runs for a pre-existing `signal-cli` this script merely
  found rather than installed, so a broken one is caught before the (confusing) registration step
  rather than during it.

## [1.1.2] - 2026-10-22

### Fixed
- `deploy.sh --install-signal-cli` extracted the downloaded tarball with `--strip-components=1`,
  copying Node's own install pattern -- but unlike Node's tarball (a top-level versioned directory),
  signal-cli's native release is a single executable at the tarball's root, so stripping one path
  component left nothing to extract: the install step reported success, but the binary was never
  actually there, and the next step failed with "No such file or directory" trying to run it.
  Extracts without `--strip-components` now, at `~/.local/signal-cli/signal-cli` (not
  `~/.local/signal-cli/bin/signal-cli`), and `chmod +x`s it explicitly rather than trusting the
  archive's permission bits alone.

## [1.1.1] - 2026-10-22

### Added
- **`deploy.sh` can now set up Signal for you.** New `--signal-number +<country code><number>`: finds
  (or, with `--install-signal-cli`, installs signal-cli's native Linux x86_64 build, no Java needed)
  signal-cli, and if the number isn't registered yet, requests a verification code and prints the
  exact command to run by hand once it arrives (that part can't be automated -- the code comes over
  SMS or a voice call, outside the script). Run again after verifying to store `SIGNAL_PHONE_NUMBER`/
  `SIGNAL_CLI_PATH`/`SIGNAL_ENABLED` and finish. Works against a fresh deploy or an existing one --
  it writes straight into `gateway.db` when one already exists, the same way `PI_AGENT_PACKAGE`
  detection already does, rather than only ever seeding a first start. New `--signal-voice` requests
  the code by voice call instead of SMS. See DEPLOYMENT.md's new Signal section.

### Fixed
- `deploy.sh --help` was printing a stray `set -euo pipefail` line at the end of its usage text (the
  extraction range included one line past the actual help comment).

## [1.1.0] - 2026-10-22

### Added
- **Signal messenger integration.** An agent (or a plain key) with the new `can_signal` switch gets
  three tools -- `piper_signal_enable`, `piper_signal_contacts`, `piper_signal_disable` -- to link a
  phone number to itself. Linking sends that number a real message right away from Piper's own,
  single registered Signal account; from then on, a Signal message from that exact number is routed
  to that agent/key's own persistent conversation and answered over Signal, and every other number is
  silently discarded. Off by default everywhere (global `SIGNAL_ENABLED`, and `can_signal` on both
  `agents` and `api_keys`, neither on by default even for a newly created agent -- unlike scheduling,
  this can message a real third party, so it's always an explicit opt-in). Bounded by a per-scope cap
  on how many numbers one agent/key may link and a gateway-wide daily cap on how many get linked at
  all, both configurable in Settings → Signal, plus a new dashboard Signal page listing every linked
  number with a one-click revoke -- the operator's brake pedal, independent of anything an agent does.
  Runs a supervised `signal-cli daemon --json-rpc` subprocess for the gateway's whole lifetime;
  signal-cli itself must already be installed and the number already registered and verified on the
  host before `SIGNAL_ENABLED` is turned on (see DEPLOYMENT.md's new Signal section) -- Piper only
  ever drives an already-registered account's daemon mode, it never registers or verifies one.

## [1.0.29] - 2026-10-22

### Added
- **A recurring job can now be told to stop after N runs.** Previously an interval/daily/weekly job ran
  forever once enabled, the same as "unlimited" -- there was no way to say "check this 5 times, then
  stop" without remembering to disable it by hand. The Jobs tab's job form has a new "runs, then stop"
  field (blank is unlimited, as before); the job list shows progress as "(3/5 runs)" next to its next
  run time. Reaching the limit switches the job off exactly the way repeated failures already do --
  `disabledReason` explains why, the owner is told, and turning it back on gives it a fresh run budget.
  A manual or webhook-triggered run never counts against the limit, only a scheduled one. Also exposed to
  an agent's own `piper_schedule` tool as `max_runs`, since "watch this N times then stop" is exactly the
  kind of thing an agent books for itself.

## [1.0.28] - 2026-10-22

### Added
- **Self-service scheduling for plain API keys, not just agent endpoints.** Previously `piper_schedule`
  and its sibling tools only ever appeared for a chat going through a configured Agent endpoint (gated
  on that agent's own "may schedule" switch) -- a chat running directly as a bare key had no way to get
  them, even with `AGENT_JOBS_ENABLED` on, since there was no per-key flag to hold the setting. Added a
  `can_schedule` column on `api_keys` (off by default, an explicit opt-in -- unlike a newly created
  agent, an existing key should not silently gain a new capability) and a matching "schedule" checkbox
  column on the API Keys table. A key with it on gets the same `piper_schedule`/`piper_schedules`/
  `piper_unschedule`/`piper_run_schedule` tools an agent gets, scoped to that key's own agentless jobs
  (an agent of the same key cannot see or touch them, and vice versa).

## [1.0.27] - 2026-10-22

### Added
- **"restart gateway" button on the dashboard's Containers → Pi on this host panel.** Handy after
  updating Pi on the host or rebuilding the chat image -- previously the only way to pick up either was
  `./piper.sh restart` over SSH. The new `POST /dashboard/hostpi/restart` route spawns `./piper.sh
  restart` as a detached child and returns immediately; that script's own `stop()` then finds this very
  process (by PID, the way it always has) and sends it SIGTERM, so the restart goes through the gateway's
  ordinary graceful-shutdown path (open chats hibernate, spend is recorded) rather than a bare
  `process.exit()`. Works the same whether the install is a plain background process or a systemd unit,
  since piper.sh already handles both. Gated the same way Pi updates are: refuses with a clear message if
  no dashboard password is set. The button disables itself and polls `/health` until the new process
  answers, then reloads the page.

## [1.0.26] - 2026-10-20

### Changed
- **The client portal's attach button is now a paperclip**, with its tooltip updated to "attach a file
  (image or any document)". The underlying feature was already there -- the same button has always
  accepted any file type, not just images, uploading non-image files straight into the agent's workspace
  for it to read -- it just looked like an image-only "+" button and wasn't clearly labelled as a general
  file attach. No behavior change, just the icon/tooltip now matching what it already does.

## [1.0.25] - 2026-10-18

### Changed
- **Creating or editing an agent's default model now offers the actual model catalogue to pick from**,
  instead of a bare free-text box: both the "Create an agent endpoint" form and the per-agent editor's
  model field are backed by a shared, page-wide list of every model the gateway can currently reach
  (`dashboard/models.json`), loaded as soon as the dashboard opens rather than only after visiting the
  Models tab. Still a plain text field underneath, so a custom provider/model string typed by hand still
  works -- the list is there to pick from, not to lock the field down.

### Added
- **The 32 KB-per-message cap on an external model chat's history is now a dashboard setting**
  (`EXTERNAL_HISTORY_MESSAGE_MAX_BYTES`, under Limits), not a fixed constant. The client portal and
  dashboard Playground both resend a conversation's whole history on every turn when chatting with an
  external OpenAI-compatible model (there's no server-side session to keep it for them), so a
  long-running chat with a long reply or a large pasted block could hit the old fixed limit with no way
  around it.

## [1.0.23] - 2026-10-18

### Changed
- **A code block's "copy"/"preview" buttons now sit in a bar of their own right below the code, not
  above it.** For anything longer than a screenful -- a full HTML page is the common case -- reaching
  them used to mean scrolling back up past everything just read. The language label stays at the top
  of the block as before.
- Widened the portal's message column from 860px to 1080px.

## [1.0.22] - 2026-10-18

### Fixed
- **A reconnected chat (portal or Playground, agent or external model) that kept going past ~16KB of
  reply text silently froze at that point** -- it looked like it was still streaming or had finished
  normally, but the text just stopped growing, well short of what the model actually said. The
  reconnect routes read a turn's answer back out of `LiveLog` (lib/livesession.mjs), which caps any
  single message's text at `MAX_TEXT` -- a limit that only ever mattered for the dashboard's live
  session *preview* before 1.0.20/1.0.21 made this the one place a reconnecting client's answer comes
  from, where it has to be the complete answer, not a preview. Raised `MAX_TEXT` from 16KB to 1MB.
  Verified with a real headless-browser run reloading mid-stream on a 40KB reply (agent chat and
  external model both): the capped version visibly truncated at 16,385 characters; fixed, it comes back
  whole.

## [1.0.21] - 2026-10-18

### Fixed
- **Chatting with an external model (not an agent) in the client portal or the Dashboard Playground
  still couldn't survive a refresh mid-reply**, even after 1.0.20 fixed this for agent chats: an
  external-model turn is just a plain streaming HTTP call with no Pi session behind it, so there was
  nothing at all for a reconnecting tab to catch up on -- a reload left the message stuck on "Thinking…"
  forever, even though the model had already answered and the reply was sitting unseen in the server's
  response.
  - New `lib/externallive.mjs`: a small in-memory record of an external-model turn in flight (built on
    the same `LiveLog` agent sessions already use), keyed per key+conversation so one key's tabs can
    never reconnect into another key's turn. A finished turn's record lingers for two minutes so a
    reload landing just after "done" still sees the real answer.
  - `portalExternalChat()`/`playgroundExternalChat()` now feed every delta into that record and no
    longer abort on disconnect (the Playground's version used to, whenever the client didn't send a
    `requestId` -- which it never did, so every disconnect there was actually killing the turn).
  - The existing reconnect/interrupt routes (`GET .../events`, `POST .../interrupt`) fall back to this
    new registry whenever there's no agent session to find, so the client's own "is this chat still
    live?" logic needed only one change: stop skipping external-model conversations.
  - Verified with a real headless-browser run against a real server for both the portal and the
    Playground: a message sent to a fake external endpoint, a genuine page reload mid-stream, and the
    full answer arriving live afterward once the endpoint finishes.

## [1.0.20] - 2026-10-18

### Added
- **A chat in the Dashboard Playground now survives a refresh mid-turn, the same way the client portal
  already does.** Previously the Playground had no reconnect mechanism at all: a reload while the agent
  was still thinking or replying left the cached "pending" message stuck forever, and -- worse -- the
  browser going away actually aborted the turn server-side (`res.on("close")` called the turn's own
  abort controller), so the reply was lost for good, not just hidden. Three changes, mirroring the
  portal's own design (lib/portal.mjs) closely:
  - `playgroundChat()` no longer aborts the turn on disconnect -- only this request's own plumbing comes
    down; the turn keeps running.
  - A new `GET /dashboard/playground/conversation/<id>/events` catches a reconnecting tab up on a turn
    still running: the full log so far, then live updates until it settles. Folds the same cold-start
    race fix (`record.inflight`) the portal's own reconnect route already has.
  - A new `POST /dashboard/playground/conversation/<id>/interrupt` is the Playground's real "stop"
    button now that disconnecting no longer doubles as one.
  - `pgSend()` now saves to this browser's local history the moment a turn starts, not only once it
    finishes -- without that, a reload before the first save had nothing to even try reconnecting to.
  Verified with a real headless-browser run against a real server (not just reasoned about): a message
  sent, a genuine page reload mid-reply, and the answer arriving live afterward, confirmed via the
  server's own access log showing the reconnect request land.

## [1.0.19] - 2026-10-18

### Added
- **A download button in the HTML preview pane.** Sits next to "open in a new tab", next to the version
  picker. Saves the currently selected version as a standalone `.html` file, named from its own `<title>`
  when it has one (falling back to "preview.html"). Verified with an actual headless-browser download,
  not just read over.

## [1.0.18] - 2026-10-18

### Fixed
- **The actual reason the HTML preview pane was still clipping content after the last fix: `#previewbody`
  had no `class="previewbody"` on it, only the `id` -- the `.previewbody { ... }` CSS rule from that fix
  was targeting a class the element never had, so none of it ever applied. The iframe's `position:absolute`
  then resolved against the next positioned ancestor up the tree instead (`.chat-split`), stretching it
  to roughly double the pane's own width while `#previewbody` itself stayed at zero height. This time
  verified with an actual headless-browser render (not just reasoned about from the CSS) before and after
  the fix, including confirming the iframe now scrolls its own overflow correctly.

## [1.0.17] - 2026-10-18

### Fixed
- **The HTML preview pane was silently clipping most of the rendered page, with no scrollbar to reveal
  the rest.** `#previewbody` (the box holding the preview `iframe`) had no CSS rule of its own, so it
  stayed a plain block instead of a flex container -- `.previewframe`'s `flex:1` had nothing to flex
  *within*, and the iframe fell back to the browser's own tiny default height. Fixed by making
  `#previewbody` a flex container that fills the pane, with `min-height:0` added through the whole
  chat-col/previewpane/previewbody chain (a flex column's default `min-height` is "at least as tall as
  my content," which fights the very shrinking a fixed split depends on).

## [1.0.16] - 2026-10-18

### Changed
- **The HTML preview pane splits the chat window 50/50 again, and can now be dragged to any size.** A
  draggable handle sits on the border between the chat and the preview (`col-resize` on desktop, stacked
  and `row-resize` on a phone) -- drag it to whatever split suits the page you're looking at, clamped to
  20%-75% so neither side disappears. Not persisted across a reload: it resets to 50/50 next time, same
  as the rest of the preview pane's own state.

## [1.0.15] - 2026-10-18

### Fixed
- **The new HTML preview pane was taking most of the chat window, and "copy" sat stranded in the middle
  of a code block's toolbar.** Both were flex layout bugs from the same release: the preview pane's
  `flex:1 1 50%` against the chat column's bare `flex:1` (basis 0%) handed the pane most of the window's
  extra space rather than splitting it evenly -- fixed with a basis split (60/40, chat/preview) that adds
  up to 100% so there's no extra space left to redistribute. And a code block's toolbar laid out "copy"
  and "preview" as two of three bare children under `justify-content:space-between`, which pushed the
  middle one -- "copy" -- toward the center of the bar instead of next to "preview"; both buttons are now
  one group at the end of the bar, the lang label the only thing at the other.

## [1.0.14] - 2026-10-18

### Added
- **A live HTML preview in the client portal, split beside the chat.** Any ```html code block an agent
  produces now gets a "preview" button next to its existing "copy" one. Clicking it splits the chat
  window to show the rendered page beside the conversation, in a sandboxed `iframe`
  (`sandbox="allow-scripts"`, no `allow-same-origin` -- it can run its own script, but can never read
  this page's session or API key, the same boundary the workspace file preview already uses). A long
  chat that produces several different pages gets a dropdown to switch between every distinct one seen
  anywhere in that conversation, oldest first, titled from the page's own `<title>` when it has one. An
  "open in a new tab" button is also available, via a `noopener` blob URL so that tab has no way back
  into this page either. Nothing here is separately saved -- the panel rebuilds itself from the
  conversation's own (already persisted) messages, so there is nothing new to lose or get out of sync.

## [1.0.13] - 2026-10-18

### Fixed
- **"Pi did not answer "prompt" within 30s" could cut off a message on a long session that needed to
  auto-compact first.** Accepting a prompt (`send({type:"prompt",...})`) was bound by
  `PI_COMMAND_TIMEOUT_MS` (default 30s), a limit meant for quick, already-started RPCs like `get_state`
  or `abort` -- never for accepting a new prompt, since Pi auto-compacting a long session happens
  *before* it acks the prompt, not after, and can legitimately take longer than that. The prompt send
  now waits however long it takes (same as `init()`'s own first command), with the existing idle
  watchdog (`PI_IDLE_TIMEOUT_MS`, 20 minutes of total silence) still catching a genuinely wedged Pi --
  compaction's own progress events count as activity, so a session that's actively compacting, however
  slowly, is never mistaken for stuck.

## [1.0.12] - 2026-10-18

### Changed
- **The "compaction was interrupted" note now says whether Pi is going to try again.** Pi doesn't say
  *why* an auto-compaction attempt was aborted or failed, but it does say whether it will retry on its
  own (`willRetry`) -- that distinction wasn't being shown. Without it, a chat doing a lot of back-to-
  back tool calls could show the same "context is getting full; compacting automatically…" / "compaction
  was interrupted; nothing changed" pair repeatedly and look identically broken whether Pi was about to
  quietly succeed on a later turn or had actually given up, leaving the context to keep growing with
  nothing left to free it. The note now ends with "; it'll try again" or "; it won't retry on its own"
  accordingly.

## [1.0.11] - 2026-10-17

### Added
- **Chat errors in Portal and the Dashboard Playground now say why, not just that.** A dropped
  connection, a server restart mid-reply, or a cold-start hiccup only ever reaches the browser as one
  generic, useless string -- "Load failed" in Safari, "Failed to fetch" in Chrome, "NetworkError when
  attempting to fetch resource." in Firefox -- with no indication of what actually went wrong. The
  browser never hands JS the real cause, but it does expose enough around the edges to narrow it down:
  whether any reply had already started streaming in before it died, how long the request had been
  running, whether the browser itself currently thinks it's offline, and any `cause` chain some browsers
  attach. Every chat error now carries this as an expandable "why?" detail line under the message, and
  the full raw error object is also logged to the browser console (`piper: a chat request failed` /
  `piper: a playground request failed`) for anyone digging deeper in devtools.

## [1.0.10] - 2026-10-13

### Fixed
- **A hard refresh while a reply was still coming could leave the Portal showing a dead "Thinking..."
  with no updates, no error, and no way to tell what actually happened.** Root cause, found by tracing
  the real reconnect path end to end (not guessed at): `GET .../events` decided whether a turn was
  still running purely from `LiveLog`'s own `working` flag, which only flips true once Pi actually
  emits its first event for the turn. There is a real window before that -- most visibly a cold
  container start, which can easily take several seconds -- where a turn has been accepted and is
  genuinely in flight (`record.inflight > 0`) but has not produced anything yet. A reconnect landing in
  that window was wrongly told the turn was already "done": the server closed the stream right then,
  and the actual reply -- which kept running server-side the whole time, as it always has -- finished
  with nobody left watching. The refreshed page never heard about it again. `conversationEvents()` now
  folds `record.inflight` into that decision, so a turn that is running but hasn't started producing
  output yet correctly keeps the connection open (and correctly reports itself as still thinking)
  instead of being told it already ended.
- Hardened the same reconnect path on the client regardless: a watchdog now gives up loudly (with a
  visible error, not a silent freeze) if a reconnect goes more than 30s without any progress at all,
  and an exception while handling any single event from it no longer kills the rest of the stream
  silently -- both are a safety net on top of the real fix above, not the fix itself.

## [1.0.9] - 2026-10-13

### Fixed
- **A chat refreshed mid-reply could stay stuck on "Thinking..." forever, with no live updates and
  nothing clickable.** 1.0.8 handled the server reporting the session was no longer live, but
  `resumeIfLive()`'s own reconnect fetch could reject outright (a network hiccup is especially likely
  right at a page reload, with everything else also loading at once) *before* its `msg` variable was
  ever assigned -- the catch handler's `if (msg && msg.pending)` guard then silently skipped doing
  anything, since `msg` was still `null`. It now falls back to reading the conversation's last message
  straight from `c` when that happens, so a reconnect failure always resolves the stuck message with
  an error instead of leaving the plain, non-interactive "Thinking…" placeholder up indefinitely.

## [1.0.8] - 2026-10-13

### Fixed
- **The Portal's thinking panel could still occasionally lose a click while a reply was streaming.**
  1.0.6/1.0.7 reused the thinking `<details>` element's *content* across redraws, but every redraw
  still built a brand-new row and `.body` wrapper and moved the reused node into it, then swapped it
  into the live page in place of the old row -- a real (if synchronous) detach-and-reattach of the
  exact node a click might be landing on. `buildMessageNode()` now patches an existing row and its
  thinking block fully in place instead: once created, a message's row, its `.body` wrapper, and its
  thinking element are never removed or reparented again for as long as that row is on screen, so a
  click toggling it open or closed can never land on a node mid-replacement. `renderMessages()` and
  `frameMessages()` were both updated to patch rows this way (matched by position, guarded against
  reusing a previous conversation's rows after switching chats) instead of ever calling
  `replaceChild()`/`replaceChildren()` on them.
- **A chat left "Thinking..." from before a page reload could get stuck that way forever.**
  `resumeIfLive()`'s reconnect silently swallowed two cases: the server reporting `{live:false}`
  (the session was already gone by the time of reconnect) and the reconnect attempt itself failing
  (a dropped connection, a bad response) -- in both cases the cached message's `pending` flag was
  simply left `true` with nothing left to ever clear it, so the chat looked permanently hung after a
  refresh with no error and no way to tell it was actually over. Both paths now resolve the stuck
  message with a clear error instead of leaving it dangling.

## [1.0.7] - 2026-10-13

### Fixed
- **The Portal's thinking panel could still lose a click right when a reply finished.** 1.0.6 fixed the
  mid-stream redraw; the stream's `done` event (and a conversation switch) still called the plain,
  full `renderMessages()`, which rebuilt every message's thinking block from scratch with no reuse at
  all -- and the exact moment a reply finishes "Thinking…" is exactly when someone is likely to be
  clicking it. `renderMessages()` now reuses each message's existing thinking element the same way the
  mid-stream path already did, so the panel survives every re-render, not just the streaming ones.

## [1.0.6] - 2026-10-13

### Fixed
- **The main chat (the Portal) had the same "can't close the thinking panel while it streams" bug the
  Playground had, in a separate implementation.** 1.0.4 fixed the Playground by patching its message
  body in place instead of rebuilding it on every token; the Portal's own streaming redraw
  (`frameMessages()`) still recreated the thinking `<details>` from scratch every frame, so a click to
  close it (or open it) could land on a node already on its way out. The Portal now reuses that same
  element across redraws instead of recreating it, so opening and closing both stick.

## [1.0.5] - 2026-10-13

### Fixed
- **The main chat (the Portal) had the same "stuck chat can't be deleted" bug as the Playground, in a
  separate copy of the guard.** 1.0.4 fixed this for the dashboard's Playground, but the client portal's
  own delete ("Clear chat") is a completely separate code path with its own `isBusy` check, which was
  still blocking it. Deleting a conversation there now also always goes through, regardless of whether
  it still looks busy — the only real way out of one that is stuck.

## [1.0.4] - 2026-10-13

### Fixed
- **The Playground's thinking panel couldn't be closed while a reply was still streaming.** The 1.0.3
  fix made an open panel stay open across the per-token re-renders, but every one of those re-renders
  still recreated the `<details>` element from scratch — so a click meant to close it could land on a
  node that was about to be (or had just been) replaced, and the browser's own default-closed state
  for the new one lost the click entirely. The whole message body is now patched in place instead of
  rebuilt: a part already on screen is updated where it stands, not torn down and recreated, so
  opening and closing both stick regardless of how fast the reply is streaming.
- **A chat stuck behind a turn that never answered an abort (closing the tab, a page refresh, mid tool
  call) could neither be used nor deleted.** Deleting a conversation is the only way out of one that's
  wedged, so it's no longer blocked by the same "busy" flag that disables sending — deleting now always
  stops the in-flight request first and proceeds, which also tears the server-side session (and its
  container) down for good, clearing whatever it was stuck on.

## [1.0.3] - 2026-10-13

### Fixed
- **The Playground's "thinking" block sometimes couldn't be expanded.** While a reply was still streaming,
  every incoming token rebuilt the whole message's DOM from scratch, including a brand-new `<details>` for
  the thinking block that always defaulted to closed — so clicking it open got undone by the very next delta.
  It now remembers which thinking blocks are open (the same approach the main chat portal already used) and
  restores that state across rebuilds, so expanding one sticks even while the model is still generating.

## [1.0.2] - 2026-10-13

### Changed
- **A job interrupted by a restart now tries recovery before anything else.** 1.0.1 could only classify an
  interrupted run as safe-to-retry or not; it had no way to tell a run that had genuinely finished (no tool
  ever needed, the model just answered) from one truly cut off mid-thought, so either could be requeued and
  asked the same question a second time. The sweep now reopens the run's own session first and asks it for
  nothing new — if it already has a finished answer, that's read straight back out, no retry, no second model
  call. Only once that finds nothing does the old requeue-or-report choice apply.
- **Not every tool call makes a run unsafe to retry.** Calling something read-only — `read`, `grep`, `find`,
  `ls`, `piper_knowledge_search`, `piper_recall`, or any other lookup — doesn't risk a real side effect, so it
  no longer blocks the automatic requeue; only a tool Piper can't prove is read-only (`bash`, `write`, `edit`,
  a hand-off, a schedule, or anything it doesn't recognize at all) still does.
- **The owner is told, not just the audit log.** A run reported after a restart (or recovered by it) now goes
  through the job's own notify setting — the inbox and alert webhook — exactly like any other finished or
  failed run, instead of only ever showing up for whoever happens to read the audit page
  (`lib/jobs.mjs`, `lib/agentrun.mjs`).

### Added
- **`COMPACT_AT_PERCENT`: force every agent to auto-compact at a percentage of its context, instead of
  Pi's own flat 16384-token reserve.** Pi's own auto-compaction triggers a fixed number of tokens short
  of a model's context window, regardless of whether that window is 8K or 1M — so the same setting
  compacts an 8K model almost immediately and a 1M model only once it's nearly full. Setting
  `COMPACT_AT_PERCENT` (Settings → Agent, 0 by default — off) computes `reserveTokens` as a share of
  each model's own context window and writes it into every profile's `settings.json` as a
  `compaction.modelOverrides` entry — the same mechanism Pi's own `/settings` uses — so compaction
  fires at the same percentage on every model, including one switched to mid-chat. Only the entries
  this feature wrote are ever touched again, so a model-specific override set by hand for a model it
  doesn't know about is left alone, and turning it back off removes exactly what it added. The sweep
  that keeps every profile in sync runs at startup, when the setting changes, and when the model
  catalogue reloads, so a model added later is covered too (`lib/compaction.mjs`).
- **An external-model turn (Integrations) can now survive a dropped connection or a gateway restart
  mid-stream without being billed twice.** That turn is one direct, stateless HTTP call with nothing
  durable behind it; today, if the connection that started it was already gone by the time it finished,
  the finished answer was just discarded, and the caller's only option was to resend the whole message
  as a brand-new turn — including a brand-new call to the model. A caller may now send an optional
  `requestId` with the turn; the answer is committed under that id the moment it's ready (even if
  nobody is still listening), and resending the same message with the same `requestId` replays the
  committed answer instead of calling the model again. Scoped to the same key and model, short-lived
  (10 minutes), and fully opt-in — a caller that sends no `requestId` is completely unaffected
  (`lib/externalreplay.mjs`).

### Fixed
- **A scheduled job's run that was still going when the gateway restarted was always reported dead,
  even when its turn had done nothing yet.** `startJobs()` used to mark every run still `"running"` as
  an error on restart, whether or not it had reached a tool call — true restart safety would mean
  knowing whether a tool had already done something in the run's container, which Piper has no way to
  verify, so blindly replaying it was never an option. A run is now marked `touched` the moment its
  first tool call starts (not only once it finishes); one left `"running"` by a dead process that never
  got that far couldn't have done anything, so it's requeued and actually runs again instead of being
  reported as a failure. One that had already touched a tool keeps today's behavior exactly: reported,
  not retried (`lib/jobs.mjs`).

## [1.0.0] - 2026-10-12

### Added
- **Integrations: external OpenAI-compatible chat endpoints, assignable to API keys.** A new dashboard
  section (Integrations, under Infrastructure) for adding a chat endpoint outside Pi's own provider
  catalogue — self-hosted inference, a third-party API — with an optional API key. **Overview** lists
  every endpoint's models, each row directly editable in place (context window, vision/embedding/audio,
  reasoning and its effort, enabled, a **save** button per row — chat is always implied) and whether the
  endpoint answered last time it was checked (an on-demand **recheck**, not polling); changing the
  endpoint's own name, URL or API key opens an inline panel. A reasoning-flagged model also gets a
  configurable effort level (default, low, medium, high, xhigh — the same level names as Pi's own
  agents, and the same `reasoning_effort` field Piper's own `/v1/chat/completions` already accepts);
  default sends nothing at all. **External Endpoints** lists
  the endpoints. **Wizard** adds one in three steps: name/URL/key, a **detect models** button that
  probes the endpoint's own `/v1/models` (best-effort, always editable, or add a model by hand), then
  review and save. **Access Control** grants specific models to specific API keys. A key with a
  granted model sees it in the client portal's own target picker, and in the dashboard Playground's own
  target picker too (any key the operator chooses, same as an agent there) — and can chat with it
  exactly like an agent — except chat only: no tools, skills or extensions, since a bare completion
  endpoint can't run them, and no container either. Both show a live "Thinking…" block when a reasoning model
  streams its own reasoning content (`reasoning_content`/`reasoning`, whichever the endpoint sends) and
  the same status bar (model, context, generation speed) an agent turn shows, measured around the call
  itself. It's one direct, streaming, stateless HTTP call to the endpoint's own `/v1/chat/completions`
  (`lib/externalmodels.mjs`) — the browser resends the whole conversation each time, since there is no
  Pi session to keep it in.
- **Notebooks can be processed by a granted model instead of an agent.** Creating a notebook now opens
  a modal (title + a picker: the key's main endpoint, an agent, or a granted external model) instead of
  a plain prompt; the same picker in the notebook's own bar changes it afterward. A model notebook's
  **Chat** and **Generated** go straight through it (no tools, no Pi session, so a follow-up question
  has no memory of the one before it — unlike an agent notebook's persistent session); extracting a new
  source still always runs through the key's main endpoint either way, since a model has no
  file-reading or URL-fetching ability at all.
- **Notebooks: a NotebookLM-style feature in the client portal.** A new page (`/notebook`, linked from
  the chat portal's sidebar, same login) where a key holder uploads documents or adds URLs as a
  notebook's **sources**; each is extracted by that notebook's own agent (in its own container, the
  same way RSS extraction already works — the gateway never parses a file or fetches a URL itself),
  then chunked and embedded. **Chat** asks grounded questions against just those sources, with
  citations back to which one the answer came from; a question that can't be answered from them says
  so rather than guessing. **Generated** produces a summary, an FAQ, or a study guide from the whole
  notebook. A failed extraction is discarded and can simply be re-added, the same tolerance this
  session's own RSS fix already established — never a dead "failed" row.
  Retrieval is a plain cosine-similarity scan over embeddings kept as BLOBs in the existing SQLite
  database — no new service, no vector database; the one new host-side network call is to an
  OpenAI-compatible embeddings endpoint (`NOTEBOOK_EMBEDDING_URL`/`_MODEL`/`_API_KEY`), the same trust
  tier as RSS's own feed-fetching (a fixed, operator-configured address). `NOTEBOOK_ENABLED`
  (Settings → Sessions → Notebooks) also hides the Notebooks button in the client portal's sidebar
  entirely when off, not just refuse the page if it's clicked. `NOTEBOOK_SOURCE_MAX_BYTES`,
  `NOTEBOOK_MAX_SOURCES` round out the new settings.
- **Edit an environment's Dockerfile right from Containers → Images.** An **edit Dockerfile** button
  next to each environment's **build**/**rebuild** opens it as plain text (Ctrl+S to save). Saving only
  changes the file on disk — nothing is built automatically; use the existing build/rebuild button
  afterward, same as editing it by hand always required.
- **Edit the default container settings (image, network, memory, cpus, pids, mounts, env) right from
  Containers → Images**, next to the environments they apply to — the same settings Settings →
  Containers already has, just surfaced where you're already looking when picking or building an
  image. Saving applies to a container the next time it's created or recreated, same as before.
- **A username+password login for the client portal, as an alternative to pasting the API key.** Set
  one up once (the ⚙ button next to **log out**) and the login screen's **Password** tab logs in with
  it from then on. This never hands back the raw key: a successful password login issues a separate
  session token of its own (`PORTAL_SESSION_MS`, default 30 days), signed with that key's own password
  hash the same one-way way the dashboard's own password already is — changing or removing the
  password ends every session of its own at once, with nothing to separately revoke. Wrong attempts
  are throttled per username (exponential backoff, same mechanism the dashboard's login already uses).
- **Auto-compaction is now visible in the client portal.** When an agent's context gets full and Pi
  compacts it automatically (or recovers from an overflow), a short note now appears in the chat
  ("context is getting full; compacting automatically…", then "compacted the context: 42000 → 18000
  tokens") and the context figure in the status bar updates live, mid-turn, instead of only reflecting
  it once the whole turn finishes. Built on the same live-session log already used for reconnecting to
  a running turn: `LiveLog` now understands Pi's own `compaction_start`/`compaction_end` events.
- **An HTML file previews as a rendered page in the client portal, not just as text.** Clicking a
  `.html`/`.htm` file in the workspace browser (one an agent just wrote, or one you uploaded) now opens
  it in a sandboxed `<iframe>` (`sandbox="allow-scripts"`, no `allow-same-origin`) instead of dumping its
  source — it can run its own script, but can never read this page's session or API key.
- **Multiple conversations in the client portal can be busy at once.** A single page-wide "busy" flag
  used to block sending (or even switching away) while any one chat was streaming — in practice, only
  one conversation could ever be running at a time. Busy is now tracked per conversation: start a turn
  in one, switch to another, and send there too; each streams independently, and the sidebar marks
  every conversation still working with a small dot.
- **A turn in the client portal survives closing the tab, and reconnecting catches up on it.**
  Previously, losing the connection (closing the tab, a network drop) aborted the agent's turn in
  progress — the opposite of "it kept running while I was away." The turn is no longer tied to the
  connection that started it: closing the tab lets it keep going, and reloading the page, logging back
  in, or just switching back to that conversation now catches up on whatever happened while you were
  disconnected, live if it's still running. A real "stop" button (`POST /api/conversation/:id/interrupt`)
  replaces the old "the browser going away stops it" trick. Built on the same live-session log the
  dashboard's own operator view already used (`GET /api/conversation/:id/events`).
- **Tools & Extensions and Skills sidebars in the client portal.** Two new buttons next to **files**
  open a sidebar listing what the current agent has loaded: Skills shows each skill command with its
  description and where it came from (your own profile, a shared bundle, or this workspace); Tools &
  Extensions shows your own extension files, any shared (read-only) ones granted by the operator, and
  the commands extensions have added. Backed by two new routes, `GET /api/skills` and
  `GET /api/extensions`, which ask the same running Pi session the `/skills` and `/extensions` chat
  commands already did — the text and the sidebar can never show something different.
- **`/reload` and the other gateway chat commands now work in the client portal and the dashboard
  Playground, not just the plain API.** `/piper`, `/reload`, `/skills`, `/extensions`, `/settings` and
  `/profile` were only ever intercepted inside `/v1/chat/completions`; a chat through the Portal or
  the Playground sent the literal text to the agent instead, since both go through `runAgentTurn`
  directly. `runAgentTurn` now answers these itself, the same as the plain API always did.
- **Attachments in the client portal.** A message can now carry images and documents: a 📎 button
  beside the composer or a plain paste into it (a screenshot, a copied file). An image goes through
  the same native vision pipeline the dashboard's Playground already has — shown as a readable
  thumbnail in the chat, click for full size — and is dropped with a note instead of sent if the
  agent's own model cannot see images. A document has no such pipeline in Pi's own protocol, so it is
  uploaded straight to the agent's workspace (`uploads/<name>`) with a line added to the message
  mentioning it, for the agent to read with its own tools; it shows as a small 📄 link in the chat
  after sending. `PORTAL_ATTACHMENT_MAX_BYTES` caps one image's decoded size (a document instead uses
  the ordinary `FILE_UPLOAD_MAX_BYTES`).
- **The client portal's chat history is kept server-side.** A key's whole conversation list (titles,
  which agent, every message) now syncs to the gateway (`GET`/`PUT /api/history`), not just the
  browser it was started in — log in from another browser or device and the same chats are there to
  continue. The browser's own local copy stays as the fast, offline-friendly first read; the server
  sync is fire-and-forget and never blocks the UI. `PORTAL_HISTORY_MAX_BYTES` is a hard backstop on one
  key's total stored history (the browser already trims itself well under it); deleting a key deletes
  its stored history with it.
- **Regenerate an API key.** The full value of a key is shown only once, right when it is created —
  it is never stored, so there was no way to get a working copy back if it was lost, short of deleting
  the key and starting over (losing its name, limits and grants with it). API keys → **regenerate**
  issues a brand-new secret for that same key in place: same name, limits, bundles and agents, shown
  once in the same reveal panel to copy. The old secret stops working immediately.
- **A client portal.** A standalone page, on its own port (`PORTAL_PORT`, off by default —
  `PORTAL_ENABLED`), where a key holder logs in with their own API key — no dashboard password, and
  no way to pick any key or agent but their own — and chats with their own agents and browses their
  own workspace files. Reuses the same chat mechanism as the dashboard's Playground (a real turn,
  streamed) and the existing workspace file API, with every route locked to the key presented in
  `Authorization: Bearer <key>`; a `keyId` in a request body is never trusted, only `credentialFor`'s
  own ownership check. The key is kept in the browser's `sessionStorage` only — gone on logout or when
  the tab closes, never remembered across restarts.
- **Knowledge base, with RSS as its first source.** The gateway polls RSS/Atom feeds you add, and for every
  new entry has a real agent of yours (your choice of model, memory, extensions and skills) fetch the article
  and extract it clean — no ads, navigation or sponsored sections — into title, text, a short summary and
  tags. Every chat can then search and read it through two new tools, `piper_knowledge_search` and
  `piper_knowledge_read` — read and search only, never write or delete, so an agent can draw on it without
  being able to corrupt it. A feed's first poll only seeds its current entries; nothing is extracted until
  something genuinely new shows up, so adding a feed never backfills a history you did not ask for. The
  storage itself (`knowledge_entries`, keyed by a source type and reference) is source-agnostic by design —
  RSS is the first producer, not the only one planned. A new **Knowledge** page manages feeds (add, edit,
  pull now, delete) on its Feeds tab, and every entry (view, retry a failed one, delete, clear a whole
  source) on its Entries tab. `KNOWLEDGE_ENABLED`/`RSS_ENABLED` are separate switches on purpose, so new
  extraction can be paused without losing agents' ability to read what is already there; `RSS_MAX_FEEDS`,
  `RSS_MAX_PARALLEL_EXTRACTIONS`, `RSS_EXTRACT_TIMEOUT_MS`, `RSS_MAX_ARTICLE_BYTES`, `RSS_DEFAULT_AGENT` and
  `KNOWLEDGE_RETENTION_DAYS` round out the Settings → Knowledge group. The Feeds tab shows each feed's last
  poll and its last article's own outcome (success, blocked, failed), so a problem is visible without opening
  the Entries tab. When a fetch looks blocked rather than merely failed (a 403, Cloudflare, a CAPTCHA), the
  same agent gets one more try in the same turn — the Wayback Machine, a search for the same report
  elsewhere, or whatever its tools allow — before the entry is marked **blocked** (a status distinct from a
  plain failure) instead of giving up on the first try; `RSS_AUTO_UNBLOCK` (on by default) is the switch. The
  Entries tab can search by title, and select and delete entries one at a time or in bulk; it no longer shows
  a feed's skipped (backfilled) entries, since there is nothing to read or act on there. A new **Log** tab
  lists every poll, extraction and operator action (newest first) — the audit log, filtered to Knowledge and
  RSS actions.
- **Agent memory.** A chat can remember durable notes across its own chats and containers, through three new
  tools: `piper_remember` (write or update a note), `piper_recall` (read one back by name), `piper_memories`
  (list or search notes, newest first). Never read or written through the container's own filesystem — every
  call crosses the bridge, and only the gateway itself ever touches the data. A key's own chats always share
  one memory; a named agent's does too, either its own or (chosen when the agent is created, fixed afterward
  like its workspace mode) folded into its key's. The agent can write and read but not delete — a new Memory
  page lists every scope with notes (count, size, last updated), and lets the operator view, delete one, or
  clear a whole scope. `AGENT_MEMORY_ENABLED` (on by default) is the one switch; `MEMORY_MAX_ENTRIES`,
  `MEMORY_MAX_NAME_BYTES`, `MEMORY_MAX_VALUE_BYTES` and `MEMORY_LOOKUP_LIMIT` keep one memory bounded. Deleting
  an agent or a key removes its memory with it.

### Fixed
- **The client portal's chat history could go silently stale, making a conversation look "missing" after
  logging in again (or from another device) — with no error anywhere.** `saveConvos()` PUT the whole
  history to the server in the background but never checked the response status, only whether the
  request itself failed outright; a 413 (over `PORTAL_HISTORY_MAX_BYTES`, easy to hit with a few
  file-heavy conversations) came back as an ordinary successful response as far as the client could
  tell, so the server-side copy just stopped updating with no sign anything was wrong. The default cap
  is now 16 MiB (was 4 MiB), and a save that still gets refused shows a clear warning in the sidebar
  instead of failing invisibly.
- **A portal or dashboard chat could silently lose all its context and restart from nothing partway
  through a conversation, with no error, nothing in the audit log — just the agent suddenly acting
  like it was hearing everything for the first time.** `ONE_SHOT_TTL_MS` ("End a session used exactly
  once and then quiet this long") exists for genuine one-off calls like title/summary generation, which
  get a random, throwaway session id nobody will ever ask for again. But `reap()` had no way to tell
  those apart from a human's **first** message in a brand new portal or dashboard conversation, which
  looks identical by the only signal it checked (`requests <= 1`, idle) — and the default window is
  just 2 minutes, easily spent reading a reply and typing one back. Once that timer fired, the session
  wasn't stopped-but-resumable like every other idle timeout; it was ended outright, row and all, so
  the very next message silently started a brand new one from scratch. Sessions now carry whether their
  id was chosen by the caller (a portal/dashboard conversation, a job, a raw API call with its own
  `X-Session-Id`) rather than handed out at random — only the latter is ever treated as one-shot, no
  matter how long the pause before someone's second message.
- **Downloading a file from the client portal's file browser (or a notebook's) could fail outright with
  Chrome's "Try to sign in to the site. Then download again," no error shown anywhere else.** The
  download button was a plain `<a href="..." download>` pointing straight at `/api/files/:path` — a
  native browser navigation, which cannot carry a custom `Authorization` header, and that endpoint has
  no cookie fallback (unlike the dashboard's own file browser, which does and was never affected). A
  file that can be previewed inline (an image, a small text file) never hit this, since the preview
  itself is an authenticated `fetch()`; anything that can't be inline-previewed (too large, or a binary
  format like a `.tar.gz`) forced the user onto the broken link, which answered 401 every single time —
  not a size or extension bug, just a credential that structurally could never reach the server that
  way. The download link is now built from the same already-authenticated blob the preview itself
  fetches, the same way an attached image already worked.
- **Raw file reads/writes also now ask the profile helper container for 1GB of memory instead of the
  256MB a small JSON profile operation needs** (`PROFILE_MAX_BYTES`-bounded) — a workspace file has no
  size ceiling of its own (`WORKSPACE_MAX_BYTES` is 0, unlimited by default), and running out of room
  mid-transfer is an OOM kill after the response has already started streaming: a failed, truncated
  download with no clear reason. Not what turned out to cause the above (that was the missing
  `Authorization` header, not file size), but a real gap worth closing regardless.
- **An unrelated settings change could cut off a chat that was actively working, with just "the chat
  was put to sleep" and no clue why.** `closeByKey`/`closeByScope` — used whenever a key's container
  settings change, a shared extension grant changes, a profile gets locked, and a few other places —
  hibernated every session of that key or scope unconditionally, including one in the middle of a turn
  right now. Only `reap()` and LRU eviction were ever careful about this (a session doing real work is
  never touched); these two call the very same `hibernate()` but had no such guard, so changing, say,
  one key's container memory limit could silently abort a completely unrelated conversation of that
  key that happened to be mid-answer. They now leave a session with work in flight alone by default —
  it simply picks up the new settings whenever it next goes idle, the same deferred-but-never-lost
  behavior `reap()`/eviction already guarantee — and only force it through (`{ force: true }`) at the
  handful of call sites that are about to remove the very directory or container that turn is using
  (resetting a profile, deleting a shared bundle, rebuilding an agent's container, deleting a key),
  where leaving it running really would be the wrong kind of safe.
- **Deleting a client portal chat silently did nothing once its container had already stopped.**
  `DELETE /api/conversation/:id` only ever closed a *live* session; a chat left idle for a while (or
  just not reopened in a bit) gets hibernated well before anyone deletes it — stopped, but kept,
  resumable, in the `chats` table — and `sessions.has()` is false for one of those, so the delete
  quietly did nothing: no error, but the row and its container were never actually removed. The portal
  dropped it from the visible list regardless (it never checked the response), making it look deleted
  when it was not. It now falls back to ending the stored row (and its container) the same way the
  dashboard's own container cleanup already does for a stopped chat.
- **One missing or broken extension took a whole chat's container down.** A shared bundle or library
  extension that was granted but whose folder is no longer actually on the host (removed by hand, a restore
  that missed it), or is there but is not a usable Pi package (a half-written edit, a file deleted out from
  under it), was still mounted and pointed to; Pi refuses to start at all when even one of its `-e` extension
  paths does not exist or does not load, so the chat failed outright with "the chat's container failed to
  start". It is now left out of that run instead, the chat is told once ("an extension this chat was granted
  could not be found or loaded on the host and was left out: `<name>`. Reinstall or remove it on
  Extensions."), and it mounts again on its own the moment it is fixed.
- **Updating an extension could break an already-open chat, or leave one stuck failing to start.**
  Reinstalling a library extension under the same name swapped its content in place without changing
  anything a running container's bind mount or its signature cared about, so an open chat kept pointing at
  the old copy's files — and those were then deleted as part of the swap, right out from under it — while
  only getting a soft, in-place reload rather than a real restart. Installing (as an update), updating, or
  removing a library extension, and deleting a shared bundle, now close every chat currently using it and
  wait for its container to actually stop *before* touching the directory on disk, and a same-name reinstall
  now changes the container's signature too, so the chat's next message gets a freshly recreated container
  with the new content (what the agent had installed in it is carried over, same as any other settings
  change) instead of a stale or missing mount.

### Added
- **Scheduled tasks reach their owner.** A job has a `notify` setting (never, changes, always). A finished run is put in an
  inbox that the next reply of a chat of that key and agent shows at the top, once, and is sent to the alert webhook
  (`JOBS_NOTIFY_ALERTS`). With `changes` nothing is sent when the task answers `NO_CHANGE` or repeats its last report.
  Schedules an agent makes for itself default to `changes`; the operator's jobs to `never`.
- **Previous-run context.** A new session mode, `memory`, starts every run fresh but shows it its last three real reports, so
  a recurring check can compare without a conversation that grows forever. It is the default for an agent's own schedules.
- **Guards for unattended runs.** A job whose scheduled runs fail `JOBS_MAX_FAILURES` times in a row (default 3) is switched
  off and the owner is told; turning it on again resets the count. A job has a 24-hour spend cap (`AGENT_JOBS_DAILY_COST`,
  default $1, for schedules agents made; settable per job by the operator): over it, scheduled runs are skipped and the owner is
  told once. The Jobs page has the new fields.

### Added
- **Live progress of hand-offs.** While an agent waits for a colleague, what the colleague does appears in the waiting
  agent's reasoning stream (Open WebUI's "Thinking"): `[coder] ▸ started: …`, each tool it runs (`▸ bash: …`), failures,
  the first line of each message it writes (`› …`), a sign of life when it is quiet for 20 s, and `✓ done in 42s` or
  `✗ stopped: …`. A colleague's own colleagues are indented under it. `DELEGATE_PROGRESS` chooses off, tools or full
  (default); it works for every client because it uses the reasoning field, and also in jobs and the Playground.

- **Colleague messages in the reply.** With `DELEGATE_MESSAGES` = chat (the default), each finished message a colleague writes
  while the agent waits appears in the reply as `(coder): …`, and a colleague's own colleague as `(coder › tester): …`;
  tool calls stay in the reasoning stream. `thinking` keeps only the first line of each message in the reasoning, `off` shows
  none. Jobs and hand-offs never put them in their result. Each agent can override the setting for itself (Endpoints → edit →
  *colleague messages*); blank follows the setting.

### Fixed
- **Colleagues dying before they could report.** A streamed reply sent nothing while the agent waited on a colleague (or any
  long tool), so a proxy or client such as Open WebUI timed the idle connection out; the dropped connection aborted the
  orchestrator's turn and, with it, the colleague's. Streamed replies now send an invisible SSE comment every
  `STREAM_KEEPALIVE_MS` (15 s; 0 turns it off). A hand-off that fails now tells the caller what the colleague had written so
  far, what happened to its container (killed for memory, gone), and that its conversation is kept so it can be asked to
  continue, instead of only "it took too long".
- **A wedged Pi could pin a chat's session forever.** Only starting a container raced against a timeout; every later
  command (a prompt, an abort, a model switch) waited however long Pi took, with no backstop, so a stalled Pi (not
  crashed, just silent) never freed the session for reaping or for the key's session cap. `PI_COMMAND_TIMEOUT_MS`
  bounds one command's round trip, `PI_IDLE_TIMEOUT_MS` ends a turn that goes fully silent while something still
  waits on it, and `SPAWN_TIMEOUT_MS` is now a setting instead of fixed in code.
- **A container "recreate" or "remove" could race a message that resumed the same chat.** Stopping the old container
  and removing it were two separate steps; a message arriving in between could build and start a fresh container
  under the same name before the removal ran, which then destroyed it. `removeContainer` now checks the container's
  id is still the one it meant to remove, inside the same lock a concurrent rebuild uses, and skips the removal
  (telling the operator why) rather than destroying what was just resumed.
- **A schedule outlived the permission that made it.** Turning off an agent's own scheduling permission, the
  `AGENT_JOBS_ENABLED` switch, or the agent itself did not stop its jobs: they kept firing (or kept failing and
  eventually auto-disabling themselves, with the noise that makes). Such a job is now simply not queued on its due
  tick, and resumes on schedule, with no backlog, once the agent or its permission is back.
- **A hung `npm install` or `git clone` reported as a plain failure.** The extension library's host install killed a
  command that ran too long but then reported it the same as one that genuinely failed (`npm exited with code 1`),
  with no sign it was a timeout. It now says so (`npm timed out after 10 minutes`), and only when the timeout itself
  is what ended it — a coincidental matching exit code (the host killing it for memory, say) is not mistaken for one.

### Changed
- **One shared job tracker, instead of four copies.** The image build, host/container update, extension and package
  install jobs each kept their own copy of the same "one at a time" guard and log-trimming logic, which had already
  drifted (one kept 200 lines of log, the others 300). Both are now one small shared helper (`lib/jobtracker.mjs`);
  every job keeps 300 lines.
- **One shared package-source check**, instead of two copies that had already drifted in wording (`lib/packagesource.mjs`),
  used by both the extension library and a key's or agent's own Pi packages.

### Fixed (continued)
- **Force-removing an image whose stopped container refused to go** removed the image anyway, discarding the
  container-removal failure. It now stops and names the container, the same way the Containers page's own cleanup
  already did (the two had drifted).
- **Deleting a key could stick partway** if one of its teams failed to delete cleanly (its own agents and jobs
  already gone). `deleteTeamsOfKey` now tolerates one bad team the same way `deleteAgentsOfKey` already does.
- **A team's port being taken on restart was silent.** An agent's own port being taken raises an alert and an
  audit row, so a client with the old address learns to update it; a team's equivalent fallback did the same
  thing with neither. It now matches.
- **A wizard package install could be silently dropped.** The package job tracker is global, not per agent, so
  two agents created around the same time (or an operator installing a package elsewhere) could make the
  wizard's own install find the tracker busy — and it gave up with no log, no audit, while still reporting the
  package as queued. It now waits the busy job out, and a genuine failure is recorded, not swallowed.
- **A transient failure to reach the bridge socket at container start disabled a chat's model providers and
  its delegate, schedule and model-switch tools for the container's whole life**, with no retry. The one call
  this could happen to (fetching the model catalogue, before anything else loads) now retries a few times and,
  failing that, continues with an empty catalogue instead of taking the rest of the extension down with it.
- **A client that sends only images, with no explicit session id, got a brand-new session (and container) on
  every single request** — nothing to derive a stable id from. An image-only first message now seeds one from
  the image itself.

### Added (continued)
- **`AGENT_MAX_PER_KEY` / `TEAM_MAX_PER_KEY`** (both default 50): a cap on agent endpoints and teams per key,
  matching every sibling resource (jobs, schedules, delegation depth, team steps). Each endpoint opens its own
  port from `AGENT_PORT_RANGE`, which had no guard against a scripted bulk-create exhausting it.

### Changed (continued)
- Dashboard JSON responses across the API-key, agent, container and host-Pi routes, the bundle/package routes
  and the file-browser routes now go through one shared `sendJson(res, status, value, {noStore})` instead of
  each repeating the same three lines (one copy, in `lib/profiles.mjs`, had already drifted into its own
  same-shaped `sendJsonHttp` function). An unused `node:path` import was also removed from `lib/http.mjs`.

### Testing
- Direct coverage added for several things that previously had none: `chatCompletions` itself (streamed and
  non-streamed, `X-Session-Id` resumption, audio rejection, the spend-cap ordering) over a real HTTP request
  against a fully scripted container; the dashboard's brute-force login backoff (not just one wrong password);
  the SSRF guard's actual wiring (`fetchImage`/`guardedLookup`), not only the address blocklist; and the
  workspace file API (`/v1/piper/files`) and the dashboard's file browser (list, text edit with its conflict
  check, mkdir, move, delete, upload/download/delete, the workspace quota), both run against the real profile
  helper script rather than mocked away.

### Fixed
- **A failed RSS article extraction is discarded and simply tried again next time its feed is polled,
  instead of sitting forever as a `failed` entry waiting for someone to notice and click retry.** The
  guid is freed the moment the row is gone, so the next poll sees it as new again; the reason is still
  on record in the Log tab. `blocked` (a site deliberately refusing automated fetches) is unchanged —
  that one is worth a person's attention and is still kept, still retriable by hand.

### Changed (continued)
- **A newly created agent can now schedule its own recurring jobs from the start**, instead of needing
  an operator to flip its "may schedule recurring tasks for itself" switch by hand on every agent, one
  at a time, before it could use the scheduling tools at all. `agents.create()` now sets `can_schedule`
  on by default (an operator can still turn it off per agent, same as today); the one agent that
  already existed had its switch flipped the same way to match.

### Fixed (continued)
- **A long conversation could slow down or break in the client portal and dashboard Playground.**
  Every streamed delta re-rendered the entire message list from scratch instead of just the message
  still arriving, which got visibly slower the longer a chat ran; the browser's own stored copy of all
  conversations had no cap and could silently hit the browser's storage quota; and resending the whole
  history to a stateless external (non-agent) model every turn could eventually exceed the server's
  history limit outright. Streaming now redraws only the last message, stored conversations are capped
  and oldest-evicted before every save, and an external model is only ever sent its most recent 150
  messages.
- **The client portal was effectively unusable on a phone.** The layout never had a narrow-screen
  breakpoint: the message input stayed a single fixed-height line no matter how much was typed, and the
  chats/files/tools/skills rail had nowhere to go but stay permanently docked next to the chat, leaving
  almost no room for the conversation itself. A `@media (max-width: 760px)` layout now lets the message
  box grow with what's typed, and moves the rail behind a hamburger (☰) menu.
- **The first mobile pass left the rail docked while a panel opened as a second, overlapping layer
  beside it**, which looked broken and ghosted on a narrow screen — the rail and an open panel are now
  mutually exclusive full-screen overlays, never both on screen together.
- **Making a panel take the whole screen on mobile also covered the only things that could close it**
  (the backdrop and the rail button that opened it), so once Files, Skills, Tools or Chats was open on a
  phone there was no way to close it short of reloading the page. Each panel's header now has an
  explicit × close button.
- **The status pill overflowed the top bar on a phone**, running off the edge of the screen instead of
  wrapping or scrolling. It now also renders into a compact, horizontally-scrollable strip shown above
  the composer on mobile, with the original top-bar copy hidden there instead.

## [0.7.0] - 2026-10-01

### Added
- **Extension library and per-agent access.** Pi extensions (`npm:`, `git:` or `https://` packages) can be installed **on the
  host** from the dashboard into a library (`EXTENSIONS_ROOT`): the host's npm or git downloads them with install scripts off by
  default, git hooks disabled and an environment that holds nothing but `PATH`, and the result must be a Pi package. They are
  never run on the host: each is mounted read-only into the containers of the keys and agents it is granted to. Grants work at
  three levels, the global default, a key (all its agents) and an individual agent, each following the one above unless it has
  its own list. A new **Extensions** page has a Library tab (install, update, remove) and an Access tab (a matrix of who gets
  what, with the effective result). Settings: `EXTENSIONS_ENABLED`, `EXTENSIONS_ROOT`, `EXTENSION_MAX_BYTES`.
- **Agent creation wizard.** Agents → Wizard: an existing key or a new one made with the agent, and a template, identity, instructions and skills (leave template skills out, add
  your own), extensions (follow the key or its own list, plus packages to install into its profile), limits and hand-offs, then a
  review. The server validates it all in one place and removes the agent again if anything fails.
- **Template details and editing.** Click a template on Agents → Templates & import to see it in full and, for your own, change its
  fields and files; built-in templates can be copied to edit.
- **Playground file view.** A Files panel shows the workspace of the agent you are chatting with, refreshed after each answer, with a
  preview window for text, Markdown, images and downloads.
- **Playground.** A chat with any key's agent, first in the menu: streaming Markdown answers, collapsible thinking and tool calls,
  Stop, retry, copy, a list of chats with search, rename, delete and export, a model picker, phone-friendly. It runs as the chosen
  key or agent (their limits and spend apply), keeps the messages in the browser only, and needs a dashboard password. Setting:
  `PLAYGROUND_ENABLED`.

## [0.6.0] - 2026-10-01

### Added
- **Live view.** *watch* on the Agents page follows a running chat as it happens (messages, thinking, each tool call
  and its result), with an *interrupt* button and a Markdown/JSON transcript download. Needs a dashboard password;
  watches, interrupts and downloads are audited without content. Setting: `LIVE_VIEW_ENABLED`.
- **Spend per agent.** Spend records which agent endpoint a session belonged to; the Spend page has a "by key and
  agent" table and the Endpoints page shows each agent's spend today.

- **Packages and MCP servers from the dashboard.** The Profiles detail view installs and removes Pi packages (`npm:`,
  `git:` or `https://` sources only) and adds, removes, enables and tests MCP servers, each as Pi's own command in a
  throwaway container with only that profile mounted. Secrets are never written to `mcp.json` (only `${NAME}` references).
  Needs a dashboard password. Setting: `PACKAGES_ENABLED`.
- **Shared bundles from the dashboard.** Files → Bundles creates, edits and deletes the bundles under `SHARED_ROOT` with the
  same browser and editor, and reloads the live chats of every key that gets the bundle.
- **Hand-offs between agents.** An agent can be allowed to give tasks to the other agents of its key (`piper_agents`,
  `piper_delegate`), with a description for each agent, a depth limit, no loops, a timeout, and the cost on the key. The
  caller stopping stops the colleague. Settings: `DELEGATE_ENABLED`, `DELEGATE_MAX_DEPTH`, `DELEGATE_TIMEOUT_MS`.
- **Orchestrator template.** A built-in template whose agents may hand work to the other agents of their key and are shown the current
  list of colleagues, with descriptions, at the start of every turn: new agents are used on the next message. Templates, export,
  import and clone now carry the hand-offs switch.
- **Teams.** A chain of agents behind an OpenAI-compatible endpoint of its own: each step's instruction gets the task and the
  previous answer, progress streams as reasoning, and a failing step is named. Setting: `TEAM_MAX_STEPS`.
- **Agent templates, clone, export and import.** New agents can start from a template (five ship: architect, coder,
  researcher, reviewer, devops), an agent can be saved as a template, cloned, or exported to one JSON file and imported
  into any key. A bundle holds regular files only, is validated path by path and written by the profile helper, never
  carries keys, environment, mounts or network, and needs a dashboard password to import. Agents also gain a description.
  Settings: `EXPORT_MAX_BYTES`, `TEMPLATE_MAX_BYTES`.
- **Jobs.** Prompts an agent runs on its own: on a schedule (every N minutes or hours, daily, chosen weekdays, once),
  from a webhook with a per-job token, or asynchronously through `POST /v1/piper/jobs`. They run as the owning key and
  agent (its limits, spend cap and model list apply), never overlap, make up a missed run once, stop at a time limit
  and keep a history with results and cost. Finished runs can be POSTed to a signed webhook. A Jobs page manages them.
  Settings: `JOBS_ENABLED`, `JOBS_MAX_PARALLEL`, `JOBS_MIN_INTERVAL_MS`, `JOBS_MAX_PER_KEY`, `JOBS_RESULT_DAYS`.

### Fixed
- **Docker images that could not be removed.** An old image stayed because stopped containers (this gateway's, or another Piper gateway's
  on the same machine) still referred to it, and neither **remove** nor prune could touch it. Images now say what holds them (running,
  stopped, kept, from another gateway); **remove** names the stopped containers and removes them with your go-ahead; a new **clean up…**
  shows a plan with the reason and size of each candidate (and a list of what is not offered, and why) and removes only what you choose, then
  keeps the result on screen with the reason for anything that could not be removed; stopped chat containers that keep old images and saved
  states alive (each update keeps what a chat installed in a saved copy of the image, so the old builds stay behind them) are offered as
  the way to free them, never preselected, and the saved states and builds under them go in the same run; saved container states and unlabelled
  leftovers are listed; and unused superseded images are tidied automatically after a build and every few hours
  (`IMAGE_AUTO_PRUNE`), never one in use.
- The unit tests no longer fail when the host's Pi ends in `.0` (for example 1.0.0): the "an older Pi" in the container-version test was
  made by lowering the last digit, which stays 1.0.0 there. Checked against Pi 1.0.0 end to end (see below).
- `./piper.sh doctor` (and the check at the end of `deploy.sh`) no longer fails with a JSON error when the dashboard has a password: it
  signs in with `DASHBOARD_PASSWORD` when that is set, and otherwise says the network check was skipped because the dashboard is
  locked.

### Changed
- **Dashboard navigation.** The 15-item sidebar is now 12 items in four groups (Monitor, Build, Infrastructure, Admin), and the
  long pages are split into tabs: Agents (Agents, Teams, Templates & import, Create), Files & profiles (Files, Profiles &
  packages), Containers (Containers, Terminal, Images, Pi on this host, Events & command) and Help (Documentation, About).
  The old *Agents* page is **Live chats**, *Endpoints* is **Agents**, *API Management* is **API keys**; Terminal, Profiles,
  Documentation and About moved into tabs, and the live-chat and container counts show as badges in the sidebar. Links
  of earlier versions (`#endpoints`, `#terminal`, `#profiles`, `#docs`, `#about`) keep working; `#agents` now opens the
  new Agents page rather than the live chats.
- A chat request and a run without a client (`runAgentTurn`, the base for jobs, delegation and teams) now share one
  path for session limits, crashed-session replacement, spend cap and model allow-list.

## [0.5.0] - 2026-10-01

### Added
- **Terminal.** An interactive root shell inside a running container, from the dashboard, with full-screen programs
  (vim, top), resizing and Ctrl-C. It needs a dashboard password, checks the request's origin, limits how many are
  open and closes idle ones, and every open and close is recorded without what was typed. Jobs a shell started do
  not outlive it. Settings: allow terminals, idle time, how many at once.
- **File browser.** Browse a key's or an agent's workspace and profile: folders, upload with progress and drag and
  drop, download, rename and move, delete, new folders and files, and a text editor that refuses to overwrite a file
  an agent changed meanwhile. Profile edits respect locks and size limits; changes are audited by path, never content.

### Changed
- Model speed is timed from the request going out (the event before the reply is announced), so providers that hold
  their response until the first token now report a prompt speed too.
- The dashboard serves xterm.js and its fit addon (MIT, in `vendor/`, listed in `THIRD_PARTY.md` and on the About
  page) from the gateway; they load only when the Terminal page is opened.

## [0.4.0] - 2026-09-30

### Added
- **Persistent keys.** A key can have one container that lasts: packages and tools an agent installs survive new
  chats, reloads and gateway restarts. A changed setting rebuilds it from a saved copy of its state, so installs
  are kept; Reset starts clean.
- **Agent endpoints.** Named, permanent agents of an API key (an architect, a coder, a researcher), each with its
  own instructions, profile, container and OpenAI-compatible port. A port accepts only the key it belongs to and
  serves only the API. Spend and limits stay on the key.
- **Update container.** Rebuild a container with today's settings keeping what is installed, set its Pi to the
  version the gateway runs and update its extensions, for one container or all of them, with a live log.
- **Update the host's Pi** and its extensions from the dashboard, with the running, installed and newest versions
  side by side.
- **Audit log.** An Audit page with filters, paging and CSV export. Settings → Audit chooses what is recorded
  (sign-ins, settings changes, keys and profiles, operations, runtime events, and opt-in request and failed-auth
  logging), how long it is kept and how many rows. Secrets and message content are never written.
- **Resource usage** on the Overview: host CPU, memory, load and disk, the gateway process, and the containers
  added up, with charts and the heaviest containers.
- **Model speed.** The Agents table shows each running agent's average token generation speed and prompt
  processing speed, and the Overview has a per-model chart of both over the last hour, 6 hours, day or week, kept for
  a configurable number of days (only model names, token counts and times are stored).
- **Pi version per container and per live agent**, marked green when it matches the gateway's and red when it is
  behind. The host's extensions are shown as a table.
- **About** and **Documentation** pages: release notes and an administrator's wiki inside the dashboard.

### Changed
- A container's `/etc/resolv.conf`, `hosts` and `hostname` are files of its own, so what an agent sets (a
  resolver for Tor, a hosts entry) survives stops, restarts and rebuilds.
- `deploy.sh` finds an existing Pi on its own (environment, gateway setting, the `pi` command, `npm root -g`,
  nvm, fnm, asdf, volta) and uses it for the tests, the image build and the gateway.
- The gateway's Pi version means the version it loaded, not what is on disk, so images and containers never follow
  a version the gateway is not running.

### Fixed
- The test suite no longer depends on where the author's Pi is installed or on which folders a host has.

## [0.3.0] - 2026-09-30

### Added
- **Docker only.** Every chat runs Pi in its own container, a stock Pi with full rights inside it; the gateway
  decides what the container can reach. One workspace per API key, shared by its chats.
- **Network policy** per container: internet only (the host, the LAN and other containers are blocked by rules the
  gateway installs, and it fails closed), none, or open.
- **Containers page** with live CPU, memory and disk, stop, recreate, remove, a command box that refuses until a
  dashboard password is set, and an audit trail.
- **Per-key container settings**: memory, CPU, processes, network, image, mounts and environment, with credential
  folders refused as mounts.
- **Idle chats stop instead of ending**; stopped chats are ended after a retention period.
- **Docker events and a disk guard**, an alert webhook, and a watchdog that reports when the gateway stops answering.
- **Several images** (full and slim), built and pruned from the dashboard.
- **Backup and restore** that never deletes what it replaces, `deploy.sh` for a new host, and a systemd service with
  watchdog and backup timers.

### Changed
- Models configured for containers are called directly by Pi; the bridge serves the rest.
- The profile helper and the file API run in a throwaway container with one folder mounted.

### Removed
- The bubblewrap and in-process runners.

### Fixed
- `/health` answered with an empty body; a service `PATH` without `/usr/sbin` hid `iptables`; a refused upload could
  leave an empty temporary file; removing an image with a blank name matched every image.

## [0.2.0] - 2026-09-26

### Added
- **Resumable chats.** A restarted, evicted or crashed chat continues its Pi session instead of replaying the
  transcript; session ids are stored hashed.
- **Model allow-list** for all keys and per key, enforced wherever a model is chosen.
- **File API** for a key's shared folder, and dashboard download and upload.
- **Tool activity** can be shown in the stream, off by default, as a setting.
- `piper.sh` to start, stop and restart the gateway from a console.
- Extension settings kept per key, so extensions that store settings (web search providers, for one) keep them.
- A per-key shared folder, visible only to that key, with an optional size limit.

### Changed
- The code is split into modules. Shutdown hibernates every agent and records its spend.
- The model catalogue reloads when the host's Pi configuration changes; spend is recorded per model and per call.

## [0.1.0] - 2026-09-26

### Added
- First release: an OpenAI-compatible gateway that runs one sandboxed Pi agent per conversation behind
  `/v1/chat/completions`, with a model bridge that keeps provider credentials out of every sandbox, per-key
  profiles and shared bundles of skills and extensions, per-key limits, and a dashboard.
