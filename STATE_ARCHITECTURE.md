# Snapmatch state architecture

This document is the normative product and state decision record for
[ARE-62](https://linear.app/harwood/issue/ARE-62/ratify-the-ephemeral-world-game-playersession-and-state-protocol).
It consumes
[ARE-68](https://linear.app/harwood/issue/ARE-68/model-the-ephemeral-snapmatch-world-and-match-lifecycle)
through
[ARE-72](https://linear.app/harwood/issue/ARE-72/specify-audience-voting-matchreport-teardown-and-lobby-return).
[WIREFRAMES.md](./WIREFRAMES.md) owns the corresponding screen and interaction contract for
[ARE-73](https://linear.app/harwood/issue/ARE-73/wireframe-the-current-overwatch-inspired-lobby-to-report-flow).

Status: **MVP decisions and the browser state pipeline are implemented; production domain sync
remains disabled.**

The repository has a browser Firebase client, an immutable `connectionChecks/web` sentinel, domain
schemas/reducers, Auth/session boundary, Security Rules/indexes, IDB replica/outbox, Jotai
projection, exact command/receipt reconciliation, and app/template runtime parity. The isolated
Security Rules suite passes 35 of 35 cases. The live Web SDK Auth/Firestore Emulator suite passes
its full three-principal flow with 1 test, 0 failures, and 280 assertions. Browser Playwright
convergence coverage has not been added because the required ASK-FIRST approval is absent.

The sentinel still proves connectivity only; it is not game state or authorization. Production
keeps `VITE_FIREBASE_DOMAIN_SYNC_ENABLED=false`. Hosting and the sentinel-only read are live;
domain Rules, indexes, and traffic have not been deployed.

### Planning-boundary correction

Several linked Linear descriptions predate the later implementation directive and say “no Firebase
connection,” “no Firebase resource,” or “do not add the Firebase SDK.” Those statements governed the
original specification pass, not the superseding implementation request. The resulting runtime is
still gated: production Hosting/sentinel behavior is live, while domain Rules/index deployment and
domain traffic remain an explicit owner checkpoint.

## Scope and fixed decisions

The MVP is an ephemeral, non-adversarial multiplayer game. It has no account UI, persistent
profile, progression, inventory, match history, rematch, host migration, performer replacement,
trusted reducer, or media provider.

| Decision | Ratified MVP behavior | Consequence |
| --- | --- | --- |
| World namespace | One public World with the fixed ID main | Regional, private, language, and player-selectable Worlds are future work. |
| Firestore deployment | Existing default database is Firestore Native, Standard edition, in nam5 | The domain model uses this database and does not create or select another region. |
| Identity | One UUID PlayerSession per browser tab, privately bound to Firebase Anonymous Auth with browser-session persistence | Auth UID is security plumbing, never public identity. First arrival, including an invite deep link, creates a UUID session and a resumable same-tab claim. A duplicate tab rotates to a new Auth principal and PlayerSession unless it holds an explicit same-tab resume claim. |
| Display name | The default is `PLAYER.#####`, deterministically derived from the PlayerSession UUID and validated by the NFC-normalized, trimmed, 2–24 visible-grapheme schema | The browser caches the session identity and submits the generated label through the session command boundary; there is no login or naming form in this slice. Duplicate labels are allowed. Names render as text, never HTML. |
| Capacity | 8 admitted participants per Game: exactly 2 performers and at most 6 audience members. The official lobby exposes at most 8 Game queues, or 64 visible seats. | The creator is performer-left. The first eligible joiner is performer-right. Later accepted joiners are audience. The lobby/query bound is not a trusted global admission counter against racing or custom clients. |
| Right-slot race | A concurrent loser receives an audience-role offer | The client must obtain explicit consent and submit a new join-as-audience command. No automatic fallback occurs. |
| Join boundary | Pending only | Loading and every in-game phase reject new and stale joins. |
| Pending window | Exactly 60 seconds from the server-accepted Game `createdAt` to `pendingEndsAt` | Lobby queries, exact invite hydration, and join/start admission preconditions use the absolute deadline. The queue UI derives elapsed time upward from `createdAt` and marks the queue closed at the deadline; leave/abort cleanup remains valid. |
| Loading | 5 seconds | The roster, roles, names, catalog version, two distinct avatars, one stage, and one prompt freeze at entry. Required performer readiness or asset failure aborts at the deadline. |
| In-game durations | reveal 8 s; snap-left 30 s; intermission 5 s; snap-right 30 s; comeback 30 s; vote 20 s; report 12 s | A coordinator proposes each absolute native Firestore start/end pair. Rules require the exact fixed duration and a start from request.time - 10 s through request.time + 2 s; the server-accepted snapshot is canonical. Clients derive countdowns without ticking Firestore writes. |
| Prompt | “What would this player be hilariously useless at during a zombie apocalypse?” | This exact text is the only seed prompt. It is snapshotted into a loading Game. |
| Seed catalog | Avatars snap-king / “Snap King” and comeback-queen / “Comeback Queen”; stage barbershop / “The Barbershop”; prompt zombie-apocalypse | These version-1 records are the only first-slice fixtures and remain original Snapmatch placeholders until production assets are approved. |
| Presence | Heartbeat every 30 s; lease 90 s | A heartbeat updates the session document only. The World document never receives heartbeat writes. Background recovery sends an immediate heartbeat when visible again. |
| Session maximum | Immutable private binding; 24 h maximum | Heartbeats renew only the 90 s public presence lease and never extend the binding. Binding expiry tears down the namespace and creates a fresh automatically labeled session. |
| Disconnect | Coordinator or performer gets a 15 s grace period after an authoritative disconnect marker or lease expiry | Reconnect within grace resumes the same role. Grace expiry ends a pending Game directly; loading/in-game publishes no-contest and returns. Host migration and replacement are deferred. |
| Audience disconnect | Eligibility freezes when vote begins and does not change | A disconnected audience member remains eligible, may reconnect and vote before close, and contributes no ballot if absent. |
| Media | Firestore carries serializable desired policy, grants, consent summaries, and status only | Native media, tracks, frames, device identifiers, permission tokens, sockets, and credentials never enter Firestore, IDB, or durable Jotai state. |
| Voting | Audience only; editable until close; exact integer positionMilli from 0 through 1000 | 0 favors left, 500 is exact neutral, and 1000 favors right. Live totals remain concealed. |
| Quorum | None | Every received eligible ballot counts. Zero ballots is no-contest, not a tie. |
| Report | Coordinator publishes an exact rational aggregate that peers can verify; report auto-returns everyone after 12 s | No individual named ballots appear in the main report. There is no manual acknowledgement or Play Again action. |
| Trust | The creator/coordinator is a non-adversarial browser client constrained by schemas, transactions, and Security Rules | The MVP is coordination, not cheat-resistant arbitration. Competitive integrity requires a future trusted reducer. |
| Logical expiry | Immediate at the accepted return, abort, abandon, or session-expiry operation | Local and remote queries ignore the record immediately; stale commands cannot revive it. |
| Physical cleanup | Active PlayerSession, Game, Participant, and Vote documents receive a non-null pre-scheduled `purgeAt`; terminal transitions replace it with exactly one hour after logical expiry | The pre-schedule makes abandoned active rows TTL-eligible, while `pendingEndsAt`/`endedAt`/`expiresAt` control behavior immediately. TTL delay never controls gameplay. Parent deletion is never assumed to delete subcollections. |
| Catalog authority | Deployment-seeded, read-only Firestore catalog under main, selected by a published catalog version | Game clients cannot publish catalog records. Loading snapshots selected content, so later publication cannot mutate an active Game. |
| Testing | Pure reducers use Bun; the 35-case Rules suite uses the Firestore Emulator; the live Web SDK suite passes its three-principal end-to-end flow; browser role workflows remain a recorded Playwright plan pending owner approval | Production receives only a bounded smoke check after emulator and controlled-project verification. |

### ARE-68 review-gate resolution

| # | Review gate | Final MVP decision |
| ---: | --- | --- |
| 1 | World topology | One public World, main. No regional/private selection. |
| 2 | Name policy | First arrival derives `PLAYER.#####` from the UUID PlayerSession. The value still passes the NFC, trimmed, 2–24 visible-grapheme boundary; duplicates/casing are allowed and unsafe control/format/markup characters are rejected. |
| 3 | Auth across tabs | Browser-session Anonymous Auth; one PlayerSession per tab; same-tab reload may resume; concurrent duplicate claim rotates the newer tab. |
| 4 | Capacity and late join | 8 per Game: 2 performers + 6 audience. The official lobby lists 8 queues / 64 seats without claiming a trusted global cap. Join is pending-only and closes at the authoritative 60-second `pendingEndsAt` or atomically at loading, whichever comes first. |
| 5 | Host disconnect | Fifteen-second grace after authoritative detection, then pending abort or in-progress no-contest/return. No host migration. |
| 6 | Performer disconnect | Same 15-second grace and same no-contest rule. No replacement or forfeit winner. |
| 7 | Phase durations | Loading 5, reveal 8, snap-left 30, intermission 5, snap-right 30, comeback 30, vote 20, report 12 seconds. |
| 8 | Media and consent | The phase table below is final. Media is serializable intent only. Performer consent is required before start; optional audience reaction publication requires explicit opt-in. |
| 9 | Ballot edits | One audience ballot document, editable until the 20-second deadline. |
| 10 | Tie, no-vote, quorum, visibility | Exact integer comparison; exact center is tie; zero ballots is no-contest; no minimum quorum; live totals hidden; report public to participants. |
| 11 | Catalog location | Deployment-seeded read-only Firestore catalogs under World main; active Games carry immutable snapshots. |
| 12 | Trusted reducer threshold | Browser coordinator is acceptable only for the non-adversarial MVP. Competitive stakes, hidden ballots, unattended timers, or adversarial integrity require a trusted reducer/scheduler. |
| 13 | Retention | Logical expiry is immediate. Active room/session documents carry pre-scheduled non-null `purgeAt`; a terminal transition resets it to exactly one hour after logical expiry. |
| 14 | Browser test plan | Bun pure tests and Rules/sync against Emulator are implemented. Role-based Playwright against Emulator with real IDB, fixed selectors, controlled permissions, reduced motion, and explicit offline/reconnect modes remains planned pending owner approval. |

### Name validation details

The current browser flow submits its generated `PLAYER.#####` label. The same boundary validates
that generated value and remains the contract for any future explicit rename flow.

Validation runs in this order:

1. normalize the submitted string with NFC;
2. trim leading and trailing Unicode whitespace;
3. reject Unicode general categories Cc, Cf, Cs, Zl, and Zp, including bidi controls;
4. reject less-than and greater-than characters as markup-control payloads;
5. count extended grapheme clusters with Intl.Segmenter and require 2–24;
6. preserve the remaining spelling and casing.

No client profanity regex or uniqueness rule is added. A verified-name or moderation system would
be a separate policy and restricted-data design. A short, non-identity session discriminator may
appear only when duplicate names need visual disambiguation.

## State taxonomy and authority

| State family | Canonical owner | Local representation | Write authority | Listener scope | Retention and offline behavior |
| --- | --- | --- | --- | --- | --- |
| World availability and catalog pointer | Firestore committed World document | Last valid IDB replica | Deployment authority; browser read-only | One World document while the app is active | World is durable configuration. Last valid copy may support an offline shell but cannot admit players or start games. |
| PlayerSession identity, membership, role, lease | Firestore after server acceptance | PlayerSession-scoped IDB replica plus checkpoint | Session principal for name/heartbeat/intent; coordinator only for constrained role/membership effects | Current session document; other names come from participant snapshots | Logical expiry is immediate. IDB may render an unexpired provisional session, then must reconcile. |
| Game, participants, phase, deadline, media intent | Firestore after server acceptance | Game-scoped committed base, outbox, recovery metadata | Coordinator commands under Rules; limited deterministic end/abort commands by active participants | Current Game plus at most 8 participants | Reload/reconnect continuity only. An expired remote Game wins over any local replica. |
| Votes and MatchReport | Firestore after server acceptance | Own ballot and closed report replica; pending ballot outbox | Eligible audience owns its ballot; coordinator closes and publishes; peers verify | Own vote during vote; closed votes only during report verification | No match history. Prune after return and retained recovery evidence. |
| Catalog records | Deployment-seeded Firestore catalog | Versioned IDB cache metadata and selected Game snapshot | Deployment authority only | One-time version query or exact selected-document reads | Catalog persists; the selected Game snapshot expires with the Game. |
| Device preferences and selected local devices | Device | IDB only | Current browser tab/device | None | Durable locally. Never uploaded. |
| Serializable media intent/status | Game control state for desired policy; browser controller for observed status | Replica for recovery; Jotai status projection | Coordinator publishes policy; each actor publishes bounded consent/readiness summary | Current Game and participants | Expires with Game. It never proves native media behavior. |
| Native media and transport objects | Browser media controller and future transport | Imperative memory only | Browser permission and user consent | Provider-specific, outside this model | Never durable and stopped on leave, abort, report, or listener teardown. |
| Hover, focus, panels, animation, countdown frames | React/Jotai in memory | None | Current component/tab | None | May disappear on reload. |
| Trusted arbitration, moderation, secrets | No MVP owner | None | Future trusted service | None | Explicitly out of scope. |

Firestore is canonical only for server-committed state that the MVP permits a browser client to
decide. It is not called an authoritative game server. IDB distinguishes the last committed base,
pending local intent, optimistic projection checkpoint, and sync metadata. Jotai never becomes an
independent durable source.

## Zod contract inventory

Every boundary starts with a Zod 4 schema, every TypeScript type is inferred with z.infer, and every
input is parsed rather than cast.

### Scalar and identifier schemas

| Schema | Constraint |
| --- | --- |
| WorldIdSchema | Literal main |
| PlayerSessionIdSchema | UUID branded PlayerSessionId |
| GameIdSchema | UUID branded GameId |
| AvatarIdSchema, StageIdSchema, PromptIdSchema | 1–96 lowercase alphanumeric/kebab characters, branded by entity |
| CommandIdSchema, MutationIdSchema, VotingWindowIdSchema, MediaGrantIdSchema | UUID brands |
| FirebaseAuthUidSchema | 20–128-character private security-boundary string; never included in public domain output |
| TabClaimIdHashSchema | 64 lowercase hexadecimal characters; the raw tab claim remains sessionStorage-only |
| SchemaVersionSchema | Positive safe integer; MVP writes version 1 |
| CatalogVersionSchema | Positive safe integer; the seed catalog writes version 1 |
| RevisionSchema | Nonnegative monotonically increasing safe integer |
| EpochMillisSchema | Nonnegative safe integer branded EpochMillis |
| ResolvedTimestampSchema | Strict object { state: resolved, epochMilliseconds: nonnegative safe integer } |
| PendingServerTimestampSchema | Strict local-only object { state: pending, localEstimateEpochMilliseconds: nonnegative safe integer } |
| IdbSafeTimestampSchema | Discriminated union of resolved and pending timestamps for outbox/retry metadata |
| PositionMilliSchema | Safe integer from 0 through 1000 inclusive |
| DisplayNameSchema | The NFC and grapheme policy above |

The Firebase adapter owns the codec from native Firestore Timestamp values to
ResolvedTimestampSchema. Domain and committed IDB records use the structured resolved object;
outbox/retry metadata may use IdbSafeTimestampSchema while a server value is pending. Writes that
require server time use the Firebase serverTimestamp sentinel only in the repository adapter. A
sentinel or pending local estimate never enters a committed domain record or counts as
acknowledgement.

### Discriminated unions

PlayerSessionSchema is discriminated by state:

~~~text
lobby { currentGameId: null, gameRole: null }
joining { currentGameId, gameRole: null }
game { currentGameId, gameRole: performer-left | performer-right | audience }
returning { currentGameId, gameRole: performer-left | performer-right | audience }
abandoned { abandonedAt, reason, currentGameId: null, gameRole: null }
expired { expiredAt, reason, currentGameId: null, gameRole: null }
~~~

GameSchema is composed as a discriminated union first by status, then by phase for in-game
variants. The wire fields remain flat:

~~~text
pending { phase: null, currentTurn: none, pendingEndsAt: createdAt + 60 s }
loading { phase: null, preparationStartedAt, preparationEndsAt }
in-game {
  phase:
    reveal       { currentTurn: none,  phaseStartedAt, phaseEndsAt }
    snap-left    { currentTurn: left,  phaseStartedAt, phaseEndsAt }
    intermission { currentTurn: none,  phaseStartedAt, phaseEndsAt }
    snap-right   { currentTurn: right, phaseStartedAt, phaseEndsAt }
    comeback     { currentTurn: both,  phaseStartedAt, phaseEndsAt }
    vote         { currentTurn: none,  phaseStartedAt, phaseEndsAt, votingWindowId }
    report       { currentTurn: none,  phaseStartedAt, phaseEndsAt, report }
}
~~~

An active Game requires endedAt, returnToLobbyAt, expiresAt, and endReason to be null. Its
`pendingEndsAt` is immutable and exactly 60 seconds after `createdAt`; its non-null `purgeAt` is
pre-scheduled after that pending boundary so an abandoned room is still cleanup-eligible.
GameSchema superRefine requires terminal fields to resolve atomically, resetting `purgeAt` to
exactly one hour after the logical end, without inventing a fourth top-level status:

- an ended pending/loading record retains its last control state, requires endReason and all end
  timestamps, and has no MatchReport;
- an ended in-game record must retain phase report and an immutable completed or no-contest
  MatchReport.

This covers creator cancellation and loading prerequisite failure without pretending a match was
played. An elapsed pending room uses the explicit `pending-expired` abort/end reason; in-game
disconnects still use the shared no-contest report/return choreography.

CommandSchema is discriminated by these exact wire-level kind values:

~~~text
create-session | heartbeat | abandon-session
create-game | join-as-performer | join-as-audience | leave-game
set-ready | start-loading | begin-reveal | advance-timed-phase
mark-disconnected | resume-participant | begin-vote | submit-ballot
close-vote-and-publish-report | abort-game | return-to-lobby
~~~

SyncLifecycleSchema is discriminated by state:

~~~text
booting | local-ready | authenticating | reconciling | synced
offline | sending | conflict | rejected | quarantined | dead-letter
~~~

### Public entity fields and ownership

Ownership codes in this matrix are:

- **A** — the bound actor may supply a validated intent;
- **C** — the coordinator may author the value in the non-adversarial MVP;
- **D** — deployment/catalog authority only;
- **F** — Firebase time-validated value: either request.time through serverTimestamp(), or a native
  Timestamp pair that Rules constrain to an exact duration and a start from request.time - 10
  seconds through request.time + 2 seconds;
- **I** — immutable after creation or roster lock;
- **R** — derived and never independently writable;
- **L** — local-only.

| Entity | Fields | Owner and rule |
| --- | --- | --- |
| World | id, schemaVersion, status, publishedCatalogVersion, policyVersion, createdAt, updatedAt | id/schemaVersion/createdAt are D+I; status and versions are D; timestamps are F. No roster, Game, heartbeat, or vote arrays. |
| SessionBinding | schemaVersion, playerSessionId, authUid, tabClaimIdHash, createdAt, expiresAt, purgeAt | authUid is private A+I and must equal request.auth.uid; never listable or copied to PlayerSession. Timestamps are F. |
| PlayerSession | id, schemaVersion, displayName, state, currentGameId, gameRole, revision, createdAt, updatedAt, lastSeenAt, leaseExpiresAt, expiresAt, purgeAt, mediaReadiness | id/generated name/create time are A+I after first Game join; heartbeat/lease and consent summary are A+F; Game membership/role changes are constrained C effects; expiry is A or C+F. Active `purgeAt` is non-null and later than the lease; terminal `purgeAt` is exactly one hour after expiry. |
| Game envelope | id, worldId, schemaVersion, revision, createdBySessionId, coordinatorSessionId, leftPerformerSessionId, rightPerformerSessionId, participantCount, audienceCount, status, phase, preparationStartedAt, preparationEndsAt, phaseStartedAt, phaseEndsAt, currentTurn, votingWindowId when voting, rosterLockedAt, catalogVersion, matchupSnapshot, mediaPolicy, report, endReason, createdAt, pendingEndsAt, updatedAt, endedAt, returnToLobbyAt, expiresAt, purgeAt, lastAcceptedCommandId | IDs/creator/Left performer are A+I; `pendingEndsAt` is F+I at exactly createdAt + 60 s; coordinator is creator C+I; Right performer and bounded counts update transactionally under C and become I at loading; revision/phase/media policy are C+F; roster/catalog/matchup become I at loading; report becomes I at close; end/expiry and the terminal cleanup reset are C+F or deterministic participant fallback after deadline. |
| Participant | schemaVersion, playerSessionId, displayNameSnapshot, role, performerSide, joinedAt, readyAt, rosterRevision, voteEligible, votingWindowId, mediaConsent, mediaReadiness, disconnectedAt, disconnectGraceEndsAt, expiresAt, purgeAt | Actor requests join/readiness/consent. C assigns role/side and freezes vote eligibility. Names/roles/sides become I at roster lock. Disconnect fields are C or constrained observer intent plus F. |
| Avatar | id, version, displayName, description, asset references and hashes, enabled, sortOrder, accessibilityLabel | D; browser read-only. No native image object. |
| Stage | id, version, displayName, description, asset references and hashes, enabled, accessibilityLabel | D; browser read-only. |
| Prompt | id, version, locale, text, category, target, safetyTier, enabled, moderationTags, publishedAt | D; browser read-only. The seed category is playful-roast and target is opponent. |
| Vote | schemaVersion, playerSessionId, gameId, votingWindowId, expectedGameRevision, expectedPhase, positionMilli, commandId, submittedAt, updatedAt, expiresAt, purgeAt | Bound eligible A owns one document. Identity/window are I. positionMilli may change only during the same open window. Timestamps are F. |
| MatchReport | schemaVersion, gameId, closedGameRevision, reportRevision, votingWindowId, performer snapshots, eligibleAudienceCount, connectedAudienceCount, receivedBallotCount, sumPositionMilli, leftScore, rightScore, outcome, winnerSessionId, calculatedAt, publishedAt, coordinatorSessionId, commandId, reportEndsAt, returnToLobbyAt, expiresAt | C publishes from the closed set; peers R-verify. Scores are exact rational objects. The report is embedded in the report-phase Game and is I after acceptance. |
| Command | schemaVersion, commandId, actorSessionId, worldId, targetType, targetId, gameId, kind, expectedGameRevision, expectedGameStatus, expectedGamePhase, payloadHash, clientCreatedAt, submittedAt, notAfter, typed payload, expiresAt, purgeAt | A creates one immutable, actor-bound command document from the durable IDB outbox. submittedAt is F and gives the processor a deterministic order; commandId and payload are I. The processor validates current remote preconditions rather than trusting them. |
| CommandReceipt | schemaVersion, commandId, actorSessionId, targetType, targetId, commandKind, payloadHash, outcome, acceptedRevision, acceptedAt or rejectedAt, rejection metadata, expiresAt, purgeAt | Created by the authorized command transaction/processor; commandId and payloadHash bind it to the immutable command. Actor may get its receipt; receipts are not listable lobby data. |

The Game matchup snapshot contains both performer names, two distinct avatar records with versions
and asset metadata, one stage record, and the exact prompt record. Its content target is below
100 KiB, leaving substantial room under Firestore's document limit. Descriptions and asset
metadata remain bounded by their eventual schemas. Participant and vote membership stays in
subcollections; the Game never grows participant or vote arrays.

### Application-owned durable records

| IDB record | Required fields | Purpose |
| --- | --- | --- |
| ActiveSessionPointer | schemaVersion, namespaceKey, authUid, worldId, playerSessionId, gameId, tabClaimIdHash, claimedAt, updatedAt | Selects one tab-bound namespace without scanning another Auth principal's records. |
| CommittedReplicaRecord | schemaVersion, namespaceKey, authUid, worldId, playerSessionId, gameId, recordKey, entityType, entityId, committedRevision, committedAt, value, expiresAt | Last Zod-valid server-committed base. |
| OutboxEntry | schemaVersion, namespaceKey, authUid, worldId, playerSessionId, gameId, command, orderingEpochMilliseconds, status, receipt, attemptCount, nextAttemptAt, lastError, status-specific quarantine/dead-letter fields | Durable typed intent. Status is queued, sending, acknowledged, rejected, quarantined, or dead-letter. |
| ProjectionCheckpoint | schemaVersion, namespace fields, committedRevision, pendingCommandIds, projectionHash, updatedAt | Lets Jotai reproduce the optimistic projection without confusing it with remote acceptance. |
| SyncCheckpoint | schemaVersion, namespace fields, listenerGeneration, lastServerRevision, lastReceiptId, lastSuccessfulSyncAt, retryCount, nextRetryAt | Restart and observability metadata; never gameplay authority. |
| RetirementIntent | schemaVersion, canonical lobby namespace fields, tabClaimIdHash, reason, stagedAt | Reload-safe fail-closed barrier. It remains until every namespace owned by that Auth/World/PlayerSession retires successfully. |
| RecoveryRecord, TombstoneRecord, QuarantineRecord | schemaVersion, namespace fields, typed evidence or entity identity, action/revision, event time, retainUntil | Preserve bounded recovery, deletion, and invalid-version evidence without reviving remote state. |
| DeviceSettings | current schema fields only | Device-owned preferences; no PlayerSession or Game identity. |

Separate from IDB, the tab-scoped sessionStorage identity slot holds either a strict resumable
StoredSessionClaim or a strict StoredRetirementMarker, never both. The marker contains only the
sanitized retirement intent, cannot pass claim resumption, and is removed only after the matching
version-5 IDB intent and every owned namespace retire successfully. Root hydration unions both
sources of retirement truth and suppresses their owned pointers, domain rows, quarantine evidence,
and hydration issues before Jotai publication, independently of the domain-sync flag. If a corrupt
row no longer has parseable value fields, hydration recovers its owner from a compound/checkpoint
physical key or an active-pointer/tab-claim key.

Committed replicas and tombstones use compound `[namespaceKey, recordKey]` IDB keys. This preserves
one canonical Firestore path independently in concurrent lobby and Game lanes; removing the Game
lane cannot erase the lobby row needed for a confirmed return. Rotating or expiring a session tears
down its listeners and drains durable retirement intents before a replacement identity can
bootstrap. Old namespaces may retain bounded recovery evidence but can never render as the new
session.

The current database is IDB version 5. Version 4 introduced those compound physical keys. Its
v3-to-v4 versionchange transaction reads the legacy replica and tombstone stores, validates each row
against the current shared schema, recreates both stores with compound key paths, and rekeys valid
rows. It retains invalid legacy rows as typed `invalid-local-row` quarantine evidence instead of
letting a forged namespace claim or ambiguous key enter hydration. Version 5 adds the
`retirementIntents` store without changing the v4 physical-key contract. Every durable
namespace-bearing schema recomputes the one canonical key from Auth UID, World, PlayerSession, and
Game-or-lobby identity. A committed replica must bind `entityId` to its parsed value and `recordKey`
to the canonical Firestore document path; tombstones enforce the same namespace/entity/path
relationship. Hydration and runtime repairs re-read each observed row in the repair transaction and
delete it only when it still matches, preserving a newer cross-tab replacement. Only a row actually
moved to quarantine enters the published hydration-issue list. Runtime quarantine records the
canonical owning namespace so enumeration and retirement can find it.

## Firestore paths, listeners, indexes, and cost

### Path and access matrix

| Path | Purpose | Browser writer | Listener/read pattern | Index and query plan | Expiry |
| --- | --- | --- | --- | --- | --- |
| worlds/main | Low-churn public World and catalog pointer | None | One document listener after Auth readiness | Document lookup; no composite index | Persistent |
| worlds/main/sessionBindings/{playerSessionId} | Private Auth-principal binding | Bound anonymous principal on create only; immutable afterward | Exact get by owner; Rules-only gets for authorization; list denied | Document lookup | Hard 24 h maximum; purgeAt +1 h. Abandon terminates the public session without mutating the binding. |
| worlds/main/players/{playerSessionId} | Public automatically labeled session, membership, role, lease | Bound principal for heartbeat/consent; constrained coordinator membership effects | Current session document only; no global player listener | Exact get. Future operational queries are out of MVP | Active purgeAt is non-null and later than the lease; accepted end sets expiresAt and resets purgeAt to +1 h |
| worlds/main/games/{gameId} | Small active Game control snapshot and embedded report; `participantCount` supplies the lobby's visible `N/8` occupancy | Creator/coordinator commands; constrained end fallback | Lobby query for pending, unended Games ordered by deadline; Jotai removes logical expiry exactly at `pendingEndsAt`; an invite performs one exact repository-owned get; membership starts the current-Game listener | Composite: status ASC, endedAt ASC, pendingEndsAt DESC; lobby query is limited to the 8 visible matchmaking queues | pendingEndsAt is createdAt +60 s; active purgeAt is pre-scheduled after pendingEndsAt; accepted end sets expiresAt and resets purgeAt to +1 h |
| worlds/main/games/{gameId}/participants/{playerSessionId} | Bounded roster and role snapshot | Actor intent plus coordinator-assigned constrained fields | One current-Game collection listener constrained to `expiresAt == null`, maximum 8 active docs; Jotai orders by joinedAt then ID | Single-field active filter; no participant composite required | Active purgeAt follows the Game cleanup boundary; terminal expiry resets it to +1 h |
| worlds/main/games/{gameId}/votes/{playerSessionId} | One effective audience ballot | Bound eligible audience actor | Exact own ballot during vote; all closed ballots read once in report for peer verification | Document IDs from frozen participant set; no live aggregate query | Active purgeAt follows the Game cleanup boundary; terminal expiry resets it to +1 h |
| worlds/main/games/{gameId}/commands/{commandId} | Immutable typed Game command submitted from an IDB outbox | Bound participant actor; update/delete denied | Active coordinator drains server-confirmed rolling 50-document pages in server-created order; after coordinator grace, an active participant may process only abort-game/return-to-lobby; exact sibling-receipt reads determine processed state | Order by submittedAt ASC then document ID ASC. Each live page advances with its exact ephemeral QueryDocumentSnapshot cursor. Restart begins at the oldest page and exact receipts make replay idempotent; no durable pseudo-cursor or unreceipted field is invented. | expiresAt equals notAfter; purgeAt +1 h |
| worlds/main/games/{gameId}/receipts/{commandId} | Idempotency evidence for Game commands | Created only in the atomic command transaction | Exact get on retry/ack loss; no listener or list | Random UUID document lookup | Same logical Game expiry; purgeAt +1 h |
| worlds/main/sessionBindings/{playerSessionId}/commands/{commandId} | Immutable private session-only command | Bound anonymous principal; update/delete denied | Exact get/processing within the bound session; list denied to other principals | Random UUID document lookup | Session expiry; purgeAt +1 h |
| worlds/main/sessionBindings/{playerSessionId}/receipts/{commandId} | Idempotency evidence for session-only commands | Bound actor transaction | Exact get only | Random UUID document lookup | Session expiry; purgeAt +1 h |
| worlds/main/avatars/{avatarId} | Read-only avatar catalog | None | One-time query for published version during lobby/loading | Composite: version ASC, enabled ASC, sortOrder ASC | Persistent |
| worlds/main/stages/{stageId} | Read-only stage catalog | None | One-time query for published version | Composite: version ASC, enabled ASC | Persistent |
| worlds/main/prompts/{promptId} | Read-only prompt catalog | None | One-time query for version, locale, category, and enabled | Composite: version ASC, locale ASC, category ASC, enabled ASC | Persistent |

Security Rules use collection-specific allowlists and default denial. Public PlayerSession and Game
reads never reveal authUid, tab claims, device IDs, moderation data, or private recovery evidence.
Catalog and World writes require deployment authority outside the browser app.

### Index exemptions and hotspot review

`firestore.indexes.json` implements the pending-Games composite plus `purgeAt` TTL
overrides for every ephemeral collection group. Single-field exemptions for never-queried catalog
descriptions, prompt text, moderation metadata, asset metadata, matchup snapshot text/assets,
report performer snapshots, CommandReceipt payloadHash, and bounded diagnostics remain part of the
controlled-project index review. The checked-in index file is not deployed to production.

Random UUIDs avoid sequential-document hotspots. Heartbeats spread across PlayerSession documents,
ballots spread across at most 6 voter documents, and Game transitions write one Game at phase
boundaries rather than every second. The bounded 8-player end transaction is well below
Firestore's 500-write batch limit. Controlled-project verification must still exercise concurrent
heartbeats and a max-roster return transaction under contention.

### Structural cost envelope

This is an operation count, not a billing promise.

| Activity at the 8-player cap | Expected Firestore operations |
| --- | --- |
| Initial active-Game subscription per client | 1 Game + up to 8 participants + 1 own PlayerSession = at most 10 initial document reads |
| Initial subscriptions across all 8 clients | At most 80 initial document reads, plus listener changes |
| Presence | 8 sessions × 2 heartbeats/minute = 16 writes/minute while all are active |
| Game command processing | One immutable command write; one coordinator-listener read; exact receipt read only on replay/recovery; accepted processing writes bounded entity effects plus one receipt |
| Fixed timed sequence | 140 seconds from loading start through report end; nine accepted control edges after pending, each with one immutable command, one Game update, and one receipt before retry overhead |
| Ballots | At most 6 initial ballot mutations, each represented by an immutable command, the actor's Vote update, and a receipt. UI movement is local; network delivery occurs on pointer/key settle and is rate-limited to at most 2 accepted edits/second per voter during the 20-second window. |
| Vote close | At most 1 Game + 6 participant + 6 ballot reads in the coordinator transaction, then bounded Game/report and receipt writes; retries repeat reads on contention |
| Report verification | Up to 6 closed ballot reads per verifying client; no live aggregate listener |
| Return to lobby | 1 command + 1 Game + up to 8 PlayerSession updates + 1 receipt in one idempotent transaction; participant/vote documents expire logically without synchronous deletion |
| Lobby | One pending, unended Games query ordered by deadline and limited to 8 documents; Jotai filters exact logical expiry, and exact invite hydration adds one addressed Game read committed through IDB before publication |

Heartbeat and lobby-listener fan-out dominate the early cost model. Before raising the participant
cap, removing the lobby query limit, shortening the heartbeat, or opening multiple Worlds, the
product must repeat the contention, Rules, and billing review.

## Identity, presence, and role protocol

### One session per tab

1. Local IDB hydration first unions every version-5 retirement intent with this tab's strict
   sessionStorage retirement marker and suppresses all owned pointer/domain/evidence rows. It then
   renders only the non-retiring namespace named by a valid resumable claim.
2. Firebase Auth initializes with browserSessionPersistence after local render. When no resumable
   identity exists, the runtime generates a UUID PlayerSession, derives `PLAYER.#####` from its
   suffix, and caches the resumable same-tab claim before submitting the durable create-session
   command. Title and invite routes share this bootstrap; neither presents login or naming UI.
3. A same-tab reload presents the cached tab claim and resumes only when the Auth UID, private
   SessionBinding, unexpired PlayerSession, and claim hash all match.
4. A BroadcastChannel claim handshake detects a simultaneously active tab using the same claim.
   The newer tab rotates Firebase Anonymous Auth, tab claim, PlayerSession ID, IDB namespace, and
   media controller before rendering shared state.
5. Opening or duplicating a tab therefore creates a separately labeled session unless a
   non-concurrent, explicit resume claim succeeds.
6. Token/binding loss never guesses ownership. The tab synchronously replaces its resumable
   sessionStorage claim with a strict, sanitized `retirement-pending` marker, stages the version-5
   IDB retirement intent, closes old listeners, enumerates every namespace owned by the
   Auth/World/PlayerSession across all namespace stores, and attempts the lobby plus every historical
   Game lane even if another lane fails. It deletes pointers, replicas, pending commands, receipts,
   tombstones, quarantine, and prior recovery rows, then writes exactly one sanitized typed
   RecoveryRecord per retired namespace. Neither the marker nor the intent can resume a session;
   they clear only after every lane succeeds. Reload and replacement bootstrap retry unfinished work
   before anonymous Auth acquisition. RecoveryRecords are retained for one hour as cleanup-only
   evidence and never rendered by the new session.
7. A binding expires no later than 24 hours after creation. Heartbeats renew only the 90-second
   public lease. Binding expiry forces teardown and a fresh automatically labeled session even if
   the tab stayed open.

Two distinct BroadcastChannel protocols stay non-authoritative. The session-claim channel carries
only bounded claim probe/ownership/release metadata and detects concurrent reuse before shared state
renders. The replica channel carries only namespace and committed-revision invalidations after an
IDB commit. A receiving tab rereads IDB; neither channel's payload is trusted as domain state.
Because each PlayerSession has one active tab, each namespace has one flusher. Remote receipt
idempotency still makes duplicate delivery harmless across reload and crash recovery.

### Presence and disconnect

A foreground active tab sends Heartbeat every 30 seconds. It creates one stable client heartbeatAt,
proposes leaseExpiresAt = heartbeatAt + 90 seconds, and reuses that pair through retries. Rules
derive heartbeatAt from the proposed lease, require it to fall between request.time - 10 seconds and
request.time + 2 seconds, and require the processor to write updatedAt and lastSeenAt = heartbeatAt.
The command document's submittedAt remains serverTimestamp(), observed by Rules as request.time.
Only the server-confirmed PlayerSession snapshot is canonical. Visibility restoration and network
reconnection trigger one immediate heartbeat, then resume the cadence. Timer throttling never
extends a lease locally.

The participant disconnectedAt marker comes from either an approved future media/control transport
signal or the authoritative lease boundary. disconnectGraceEndsAt is exactly 15 seconds later. A
coordinator or performer who renews the same session before grace ends clears the marker and keeps
the frozen role. If grace expires before a report is published, an active participant may submit
abort-game against the current revision and marker. The accepted result is no-contest and the normal
12-second report/return sequence. In pending, the Game aborts and returns immediately because no
match report exists.

This does not pretend Firestore offers onDisconnect. With heartbeat-only detection, absence becomes
authoritative at lease expiry, so an abrupt loss may take 90 seconds to detect before the 15-second
grace begins. A future media transport can mark loss earlier but cannot weaken the same grace rule.

Audience disconnect never changes the frozen voteEligible value. Media permission denial never
changes role or vote eligibility.

### Session transition table

| From → to | Actor/command | Preconditions | Atomic or ordered effects | Failure, retry, and expiry |
| --- | --- | --- | --- | --- |
| absent → lobby | Runtime / create-session | Anonymous Auth ready; fresh UUID, derived schema-valid `PLAYER.#####`, and tab claim | Cache the resumable identity; create private binding and public PlayerSession revision 0 with a validated 90 s lease, pre-scheduled purgeAt, and receipt | Collision retries with a new UUID/label. Permission or validation failure keeps the title/invite shell and exposes Retry; there is no name form. |
| lobby → lobby | Actor / heartbeat | Binding matches, is inside its 24 h maximum, and session is not logically expired | Update lastSeenAt and leaseExpiresAt only; semantic revision does not change | Retryable offline. A late heartbeat cannot revive expired state or extend the binding. |
| lobby → pending Game | Actor / create-game | One active session, no currentGameId | Transaction creates Game revision 0 with pendingEndsAt = createdAt + 60 s and pre-scheduled purgeAt, creates the performer-left/coordinator participant, updates session membership, and writes receipt | Duplicate command returns receipt. Contention/revision failure preserves lobby. |
| lobby → invite hydrated | Repository / exact Game get | Valid Game UUID, confirmed lobby pointer, Game remains pending before pendingEndsAt | Firestore get → Zod parse → atomic lobby IDB replica/checkpoint commit → Jotai reconciliation | Missing, invalid, full, or expired target stays in lobby with a typed error. Route/component code never imports Firestore. |
| lobby → joining | Actor / join-as-performer | Target Game pending before pendingEndsAt, capacity available, no current Game | Record durable local intent; remote transaction decides right slot | Stale/wrong state rejects. No optimistic performer role is shown as accepted. |
| joining → game/right | Coordinator transaction / accepted join | Right slot open | Create participant, update Game revision, update session role, write receipt | Exactly one concurrent join wins. |
| joining → lobby + offer | Reconciliation / right slot lost | Game still pending before pendingEndsAt and audience count below 6 | Show a typed audience fallback offer; no remote membership exists yet | Offer expires when pendingEndsAt arrives or capacity fills. |
| lobby + offer → game/audience | Actor / join-as-audience | Explicit consent, before pendingEndsAt, capacity below 8 | Transaction creates audience participant, updates Game/session revision, writes receipt | No automatic fallback. Retry is idempotent. |
| game/pending → lobby | Actor / leave-game | Game still pending | Remove or expire participant, clear session membership, update Game roster revision; creator leave aborts Game and returns everyone | After loading, Leave becomes an abort/safety exit and cannot rewrite roster. |
| expired game/pending → returning → lobby | Coordinator / abort-game (`pending-expired`) | Game remains pending and authoritative time is at or after pendingEndsAt | End the Game, clear every active membership, expire roster documents, reset terminal purgeAt, and write the exact receipt | This cleanup remains legal after admission closes; it cannot be submitted early or by a non-coordinator. |
| game → game | Actor / set-ready | Same Game, pending/loading, bound participant | Update participant readiness/consent summary only | Permission denial is typed; audience denial does not block loading. |
| game → returning → lobby | Coordinator or fallback / return-to-lobby | report deadline reached or accepted abort | End Game, clear every active session role/Game, expire children, revoke media, commit receipt; route after IDB commit | Duplicate/reload safe. Partial local publication is forbidden. |
| any active → abandoned | Actor / abandon-session | Bound Auth principal | Tear down media/listeners, reject namespace commands, clear membership through leave-game/abort-game, mark expiry | Offline abandon is local immediately and remote best effort; old state cannot hydrate into a new session. |
| any active → expired | Lease/reconciliation / ExpireSession | Lease plus grace policy or remote expiry | Mark logical expiry, cancel retries, return/abort as required, and reset purgeAt to the logical end +1 h | TTL deletion is eventual. |
| cached session → lobby/game | Boot reconciliation / Resume | Auth, binding, tab claim, lease, Game, revision, and expiry all validate | Commit remote snapshot to IDB, reapply still-valid outbox, then publish Jotai | Any mismatch rotates or returns to lobby; local data never recreates remote state. |

## Game state machine

The pending and phase deadlines are authoritative. `pendingEndsAt` is exactly 60 seconds after
accepted creation; once reached, join/start admission preconditions fail even if the Game document
awaits eventual TTL cleanup, while leave/abort cleanup remains valid. A client may display zero while waiting for an accepted transition,
but it cannot locally enter the next phase. Transition commands carry the expected Game revision,
expected status/phase, actor PlayerSession ID, stable command ID, and notAfter.

| Edge | Duration of next state | Authorized command | Preconditions | Atomic effects | Media policy key | Failure behavior |
| --- | ---: | --- | --- | --- | --- | --- |
| pending → loading | 5 s | Coordinator / start-loading | Before pendingEndsAt; pending revision matches; coordinator active; exactly two performers; at most 6 audience; required performer consent present | Freeze roster/roles/names, assign two distinct enabled avatars plus one stage/prompt from published version, set rosterLockedAt and preparation deadline | loading | A request at/after pendingEndsAt rejects; asset or performer readiness failure at deadline aborts to lobby; audience media denial is non-blocking. |
| loading → reveal | 8 s | Coordinator / begin-reveal | Loading deadline reached; frozen snapshot valid; required assets ready | Increment revision; commit the Rules-validated proposed start/end pair; preserve matchup | reveal | Late/wrong revision rejects. Coordinator/performer disconnect follows 15 s grace then no-contest. |
| reveal → snap-left | 30 s | Coordinator / advance-timed-phase | Reveal deadline reached | Turn left; commit the next Rules-validated proposed start/end pair | snap-left | No early transition. Duplicate receipt acknowledges without a second edge. |
| snap-left → intermission | 5 s | Coordinator / advance-timed-phase | Snap-left deadline reached | Turn none; mute performer publication intent | intermission | Stale command dead-letters after the edge. |
| intermission → snap-right | 30 s | Coordinator / advance-timed-phase | Intermission deadline reached | Turn right; reverse grants | snap-right | Same strict revision/phase handling. |
| snap-right → comeback | 30 s | Coordinator / advance-timed-phase | Snap-right deadline reached | Turn both; no second intermission | comeback | Same strict handling. |
| comeback → vote | 20 s | Coordinator / begin-vote | Comeback deadline reached; performers still valid | Freeze vote eligibility on audience participants, create UUID votingWindowId, set vote deadline, hide totals | vote | Disconnected audience remains eligible. No quorum check runs. |
| vote → report | 12 s | Coordinator / close-vote-and-publish-report | Vote deadline reached; current revision/window; coordinator active or still in grace | Transaction reads frozen participant set and their current ballot docs, freezes close checkpoint, computes report, enters report, writes receipt | report | A concurrent ballot either commits before the transaction's stable read or retries and rejects against report; all clients see one set. Zero ballots yields no-contest. |
| report → ended/lobby | — | Active participant / return-to-lobby after deadline; coordinator may submit | Report deadline reached and report immutable | Set endedAt/returnToLobbyAt/expiresAt, clear all active PlayerSessions, expire children, revoke policy, receipt | ended | No acknowledgement gate and no manual early return. Every reconciled client routes to main. |
| pending → expired | — | Creator / leave-game or constrained abort-game | Creator gone/abandoned or explicit cancel | End pending Game and return participants without MatchReport | ended | Host migration is deferred. |
| loading through vote → report/no-contest | 12 s | Active participant / abort-game after disconnect grace | Authoritative coordinator/performer disconnect marker passed grace | Publish no-contest report, revoke active publication grants, then normal auto-return | report | Replacement and forfeit winner are deferred; no player is declared winner. A non-disconnect loading prerequisite failure ends without a MatchReport. |

Advance commands use notAfter = current phaseEndsAt + 15 seconds. Ballot commands use notAfter =
vote phaseEndsAt. Pending join/ready commands use the earlier of the current pending validity
boundary and 30 seconds after client creation. Server request time, not the client clock, decides
acceptance.

### Clock and deadline behavior

- The browser Web SDK cannot atomically resolve phaseStartedAt with serverTimestamp() and derive
  phaseEndsAt = phaseStartedAt + a duration in the same write. For loading preparation, every timed
  phase, and report return, the coordinator therefore proposes both fields as native Firestore
  Timestamps in one transaction.
- Rules require the proposed start to be between request.time - 10 seconds (network-delay allowance)
  and request.time + 2 seconds (future-bias cap), and require end - start to equal the state
  machine's fixed duration exactly. A start/end pair is not
  canonical when proposed, while locally pending, or merely acknowledged by the client call; it is
  canonical only when observed in a server-confirmed snapshot after Rules accept the transaction.
- The asymmetric phase-anchor window is an explicit non-adversarial MVP limit: a coordinator can
  backdate a phase by up to 10 seconds or future-date it by up to 2 seconds. Eliminating that bounded
  client influence, guaranteeing timers without a connected client, or defending against a
  malicious coordinator requires a trusted reducer/scheduler.
- Command submittedAt uses serverTimestamp(), observed by Rules as request.time. Other audit fields
  follow their operation-specific Rules contract. A heartbeat uses one stable native heartbeatAt:
  updatedAt and lastSeenAt equal that value, leaseExpiresAt is exactly 90 seconds later, and Rules
  bound heartbeatAt to request.time - 10 seconds through request.time + 2 seconds. Derived phase,
  grace, expiry, return, and purge pairs use native Timestamps whose exact offsets are validated
  against their anchor fields.
- Clients derive remaining time from phaseEndsAt and a measured server offset, clamp at zero, and
  never write seconds remaining.
- A locally pending serverTimestamp() or proposed phase pair retains the last committed phase and
  shows “Synchronizing timer”; a local estimate is never promoted into committed state.
- Reconnect loads the current remote phase and deadline. It does not replay missed animations.
- Background throttling may delay the coordinator request. The phase remains at zero until the
  remote edge commits.
- Firestore TTL never advances a phase.
- Without a connected eligible client, autonomous advancement is not guaranteed. This is a known
  browser-coordinator limitation and the trigger for a future scheduler.

## Serializable media policy

Each Game phase stores one mediaPolicy object with a key and serializable policy revision. Participant
documents may carry consent and observed status summaries such as permission-needed, connecting,
live, muted, denied, or failed. These summaries never prove what native media is doing.

| State/phase | Left performer | Right performer | Audience | Failure and consent behavior |
| --- | --- | --- | --- | --- |
| Pending | Local camera/mic preview only | Local camera/mic preview only | Local opt-in preview only | No publication grant. Performers must consent before Start; audience consent is optional. |
| Loading | Request camera+mic permission; publication held | Same | Request optional vote-phase reaction consent | Denied performer permission aborts at 5 s deadline. Audience denial preserves role and voting. |
| Reveal | Camera publish allowed; mic muted | Camera publish allowed; mic muted | Subscribe view/listen only | Both performer reaction videos are visible. No browser permission is forced. |
| Snap-left | Camera+mic publish allowed | Camera publish allowed; mic revoked/muted | Subscribe view/listen only | Right reaction video is visible to left and audience, but right cannot be heard. |
| Intermission | Camera publish allowed; mic muted | Camera publish allowed; mic muted | Subscribe view/listen only | Permission/status stays visible without blocking the interstitial. |
| Snap-right | Camera publish allowed; mic revoked/muted | Camera+mic publish allowed | Subscribe view/listen only | Mirrors snap-left. |
| Comeback | Camera+mic publish allowed | Camera+mic publish allowed | Subscribe view/listen only | Both performers receive equal visual weight. Audience cannot publish reactions yet. |
| Vote | Camera publish allowed; mic muted | Camera publish allowed; mic muted | Camera+mic publication requested only from members who explicitly opted in; otherwise subscribe-only | Consent can be declined or revoked without invalidating the ballot. |
| Report | Publication revoked; controller begins stopping tracks | Publication revoked | Publication revoked | Result uses avatar fallbacks. All tracks stop no later than lobby return. |
| End/lobby | No Game publication | No Game publication | No Game publication | Listener teardown cancels grants and transport retries. |

Safety and Leave remain available in every Game screen. Leaving stops local publication
immediately even before the remote command settles. Safety reports, if introduced, use a separate,
restricted domain and retention policy.

## Voting and report mathematics

The UI's normalized value is positionMilli / 1000. Firestore and IDB persist only the integer.
For N accepted ballots with positions p:

~~~text
sumPositionMilli = Σp
scoreDenominator = N × 1000
rightScore = { numerator: sumPositionMilli, denominator: scoreDenominator }
leftScore  = { numerator: scoreDenominator - sumPositionMilli, denominator: scoreDenominator }
~~~

Outcome uses exact integer comparison:

~~~text
N = 0                         → no-contest
2 × sumPositionMilli < N×1000 → left
2 × sumPositionMilli > N×1000 → right
2 × sumPositionMilli = N×1000 → tie
~~~

| Accepted positionMilli values | Exact calculation | Outcome | Display note |
| --- | --- | --- | --- |
| none | N = 0 | no-contest | Never present this as a tie or 0.50 score. |
| 0, 500, 1000 | sum 1500; denominator 3000 | tie | Left 0.50, right 0.50. |
| 0, 250, 750 | sum 1000; denominator 3000 | left | Left 0.667, right 0.333 after display rounding. |
| 499, 500 | sum 999; denominator 2000 | left | Both may round to 0.50 at two decimals; the winner label follows exact integers and the UI exposes more precision on request. |
| 1000, 1000, 0 | sum 2000; denominator 3000 | right | Left 0.333, right 0.667. |

The report stores the exact rational objects, eligible count, connected-at-close count, received
count, sum, window, and closed revision. Display rounding never changes the outcome. Closed ballots
are readable only to Game participants during report/recovery so peers can recompute the same pure
aggregate. The main UI never names individual ballots.

## Command durability and reconciliation

Create-game, join-as-performer, and join-as-audience need a Game-scoped outbox before the confirmed
PlayerSession has `currentGameId`. A bounded prospective Game lane therefore sends only those
already-durable establishment commands while the confirmed pointer remains in the lobby. Its state
is projection-free: neither its optimistic Game namespace nor its listener snapshots publish to
Jotai. When the confirmed PlayerSession reports membership, the host stops that prospective lane
and starts the normal confirmed Game lane in one serialized handoff. Failure or rejection leaves the
player on the last confirmed lobby projection. Queue controls wait for the exact durable command
receipt; a rejected performer race re-reads the addressed Game and exposes the explicit audience
choice instead of leaving the route in a speculative joining state.

The durable outbox admits only one queued or sending Game establishment per Auth/World/PlayerSession
across prospective namespaces. The referenced same-Game performer offer plus audience-consent
follow-up is the sole exception. Returning to a lobby pointer rescans every owned namespace so an
older durable establishment cannot remain stranded after a confirmed-Game handoff. Route intent is
also reconciled against confirmed membership: Home compensates a late post-navigation join with one
exact `leave-game`, and a different match route leaves the current pending Game before joining its
target. History navigation may enqueue that leave early, but Firestore-confirmed membership and the
durable command/receipt path—not component lifetime—own correctness.

Invite discovery is remote ingress, not optimistic establishment and not a route-owned Firestore
read. The application facade asks the repository for the exact Game UUID; the repository decodes
the Firestore document through `GameSchema`, commits the lobby replica and sync checkpoint in one
IDB transaction, and only then reconciles Jotai. A valid result may then seed the same durable join
command path above. Missing, malformed, or deadline-expired Games never enter the projection. A
full Game may enter as validated read-only invite evidence so the route can explain that admission
is closed, but it cannot produce a join command.

### Write sequence and definitions

1. The UI emits a domain intent to the application command facade; components and routes do not
   import or call Firestore.
2. Zod parses the command and all preconditions.
3. The command receives a stable UUID, base revision, and notAfter.
4. One IDB transaction writes the command and optimistic projection checkpoint.
5. **Durable** means that IDB transaction committed.
6. Jotai publishes the parsed optimistic projection only when the active confirmed pointer owns the
   namespace. Prospective Game establishment stays projection-free.
7. BroadcastChannel sends a post-commit invalidation.
8. The sync coordinator creates one immutable Firestore command document outside every IDB
   transaction. Rules validate actor/session binding, shape, and deadline envelope and require
   submittedAt to be serverTimestamp(), observed by Rules as request.time.
9. **Sent** means the command document is server-confirmed. An SDK local echo or accepted client call
   is not enough.
10. The active browser coordinator consumes Game commands in server-created order, parses them with
    the shared schema, and runs the pure reducer. It drains only server-confirmed rolling
    50-document pages ordered by `submittedAt` then document ID, using the exact last
    `QueryDocumentSnapshot` only as the live page cursor. Restart intentionally replays from the
    oldest page through the tail; exact sibling receipts are the idempotency authority. After an
    authoritative coordinator disconnect and 15-second grace, another active participant may
    process only abort-game and return-to-lobby.
11. One Firestore transaction validates current revision/status/phase/role/window, applies the
    entity effects, and creates one immutable accepted or application-rejected sibling receipt.
12. Session-only create/heartbeat/abandon commands use the same command/receipt shape but the bound
    actor processes them transactionally against its private binding and PlayerSession.
13. A server-confirmed receipt and resulting snapshot with matching command ID are decoded and
    reconciled.
14. One IDB transaction updates the committed base and marks the matching command acknowledged or
    rejected.
15. **Acknowledged** means that reconciliation transaction committed.
16. Jotai publishes the new base plus any remaining valid optimistic commands.
17. The acknowledged outbox row becomes **safe to remove** only after its receipt and base revision
    are checkpointed; bounded receipt metadata remains for duplicate recovery.

hasPendingWrites true and fromCache true are provisional Firestore metadata, never acknowledgement.
Debouncing may coalesce network ballot/settings delivery, but never delays durable command creation.
A Rules-denied command creation has no remote receipt; the SDK permission denial becomes a typed
local rejection. A remote rejected receipt exists only when an authorized, persisted command fails
application-level revision, status, phase, role, window, or expiry validation.

### Event and lifecycle table

| Event | Durable action | Remote action | Jotai result | Cancellation/terminal rule |
| --- | --- | --- | --- | --- |
| IDB boot | Decode/migrate each namespace; union IDB and sessionStorage retirement markers; compare-and-repair bad/expired rows independently | None | Suppress retiring pointers/domain/quarantine/issues; render the last valid non-retiring base and pending markers; never publish RecoveryRecords | Root Suspense waits for IDB only. Physical keys/tab hashes recover ownership for invalid rows. A cross-tab replacement that no longer matches the observed row survives repair, and only rows actually quarantined become hydration issues. |
| Auth ready | Record auth lifecycle metadata | Resolve anonymous principal and private binding | authenticating → reconciling | Binding mismatch rotates session; it never adopts another namespace. |
| Initial snapshot | Parse and atomically store valid remote entities | Start scoped listeners after auth | Replace provisional base, then reapply valid intents | Invalid remote is quarantined; last valid base remains. |
| Local command | Atomic outbox + projection checkpoint | None yet | Optimistic state appears after durability | Parse/IDB failure prevents visibility and send. |
| Send | Mark attempt outside entity transaction | Transaction/batch writes entity + receipt | sending | Offline/retryable errors schedule bounded backoff before notAfter. |
| Acknowledgement | Commit remote base + receipt + ack status | Exact receipt/snapshot get as needed | synced or next pending projection | Only matching command ID clears pending state. |
| Remote snapshot while pending | Store new committed base; run pure reducer over still-valid commands | Listener only | Rebased projection or explicit conflict | Strict phase/revision commands reject rather than silently rebase. |
| Duplicate replay | Read existing receipt; checkpoint acknowledgement | No second domain mutation | synced | Same command ID with different payload hash is quarantined. |
| Stale intent | Mark dead-letter with evidence | Do not send, or accept remote rejection | recoverable stale-action message | Expired Game/phase commands never eventually sync. |
| Permission/Rules rejection | Preserve base and command evidence | None after rejection | rejected with recovery action | Retry only after a new command; do not loop. |
| Transport failure | Update retry metadata | Retry with same command ID | offline/pending | Stop at notAfter, namespace teardown, or explicit cancel. |
| Invalid remote payload | Quarantine raw metadata, not arbitrary executable objects | Unsubscribe affected entity if unsafe | recoverable invalid-data state over last valid base | Future schema is never cast or written to IDB as valid. |
| Corrupt local row | Re-read, then quarantine/delete only if the row still matches the observed value; runtime quarantine keeps the canonical namespace | Fetch remote if available | local-repair status | One bad record never fails all root hydration, and repair never deletes a newer cross-tab replacement. |
| Delete/expiry | Commit tombstone/expiry base and reject target intents | Remote end/expiry wins | lobby/recovery | Local state cannot recreate or unexpire remote data. |
| Local reset | Delete selected local namespace after teardown | None | fresh local/auth flow | Reset is not remote delete. |
| Session abandon, binding expiry, or principal loss | Replace the resumable claim synchronously with a strict sanitized `retirement-pending` marker; begin version-5 IDB intent staging and the stop barrier; clear the rendered pointer, in-memory session, and claim ownership; publish rotation-required before awaiting slow shutdown; scan every namespace store; attempt lobby and every historical Game lane; retain one sanitized typed RecoveryRecord per namespace for 1 h | Best-effort abandon/leave where ownership still validates | no old domain state | Teardown fails closed before slow listener shutdown. The sessionStorage marker cannot resume; it and the IDB intent survive reload and clear only after every lane succeeds. Replacement bootstrap drains them first; recovery is cleanup-only and unpublished. |
| Duplicate claim in a newer tab | Stop the copied lane before shared state renders; rotate principal, PlayerSession, and claim | None under the copied identity | fresh-session flow | The older tab and its namespace remain active and untouched. |
| Multi-tab invalidation | Receiving tab rereads IDB after commit | None | Converges from durable data | Never trust BroadcastChannel payload state. |
| Game end | Commit ended Game/report, clear current membership, prune valid outbox | Unsubscribe after accepted return | World lobby | Late snapshots/commands cannot route back to Game. |

### Conflict policy

| Conflict | Policy |
| --- | --- |
| Matching remote and local revision | Acknowledge only the matching command/receipt; do not rewrite unrelated data. |
| Remote Game phase/revision advanced | Remote base wins. Re-evaluate each pending command; strict phase commands become rejected/dead-letter rather than rebased. |
| Concurrent right-performer joins | Firestore transaction serializes the slot. One becomes right; losers return to lobby with an explicit audience offer. |
| Concurrent audience joins at cap | Transaction counts/validates bounded pending roster. Excess joins reject as full. |
| Heartbeat versus session membership transaction | Heartbeat merges only presence fields and does not increment semantic revision; membership transaction retries on document contention. |
| Ballot edits | Same actor/window overwrites one vote document; last server-accepted value before close counts. |
| Ballot update versus close-vote-and-publish-report | Close transaction reads the Game and frozen ballots. A changed read retries; after phase becomes report, a retried ballot rejects. |
| Duplicate command | Immutable receipt makes it idempotent. Payload-hash mismatch is quarantine, not overwrite. |
| Remote missing/expired, local active | Remote expiry wins; preserve recovery evidence, dead-letter commands, stop media, and return to lobby. |
| Remote-only active state | Parse, commit to IDB, then publish Jotai. |
| Corrupt local, valid remote | Quarantine local row and rebuild from remote. |
| Valid local, invalid remote | Preserve last valid local base as read-only recovery; quarantine remote evidence and stop affected writes. |
| Local reset versus remote state | Reset clears local data only. Reconciliation may fetch still-active remote state after explicit re-auth/resume. |
| Simultaneous tabs | Each tab owns a distinct PlayerSession. A duplicate claim rotates the newer tab before shared state renders. |

Blind writes are allowed only for actor-owned heartbeat fields whose Rules validate binding and
server time. Catalog deployment uses controlled batches. Game creation, join, role assignment,
semantic session changes, every phase edge, vote close/report, abort, and return use a transaction
against authoritative revision and phase. Ballot writes are transactions against the Game/window
because deadline and phase must be rechecked.

## Jotai projection and recovery

One repository/sync coordinator parses Firestore and IDB and feeds one pure reducer. Components,
routes, Pixi objects, and media controllers never import Firestore.

Required atoms:

- activeWorldAtom
- currentPlayerSessionAtom
- openPendingGamesAtom
- activeGameAtom
- participantsAtom
- gameStatusAtom
- gamePhaseAtom
- currentTurnAtom
- phaseDeadlineAtom
- derivedPhaseTimeRemainingAtom
- participantRoleAtom
- desiredMediaPolicyAtom
- serializableMediaStatusAtom
- ballotAtom
- matchReportAtom
- syncLifecycleAtom
- pendingCommandsAtom
- recoverableGameErrorAtom

| Failure class | Jotai-visible state | Automatic behavior | User recovery |
| --- | --- | --- | --- |
| Offline/retryable transport | offline with pending count | Keep base/outbox; retry before command deadline | Reconnect or abandon pending action |
| Auth required/lost | authenticating or session-rotation-required | Teardown old namespace; attempt anonymous Auth once | Create a fresh automatically labeled session if binding cannot resume |
| Permission denied | rejected with command kind and safe base | Stop retry | Return to lobby, retry as a new valid command, or report configuration issue |
| Quota/resource exhaustion | service-unavailable with durable pending | Bounded backoff before notAfter | Wait/reconnect; stale gameplay intent expires visibly |
| Invalid remote payload | quarantined | Preserve last valid base; suspend target writes | Return to lobby or reload after deployment repair |
| Stale revision/phase | conflict or stale-action | Reject/dead-letter strict command | Acknowledge current phase; reissue only a newly valid intent |
| Dead-letter | dead-letter with reason and timestamp | Never auto-send | Dismiss evidence after returning to safe state |
| Local corruption | local-repair | Quarantine row and refetch | Reset only the affected namespace if refetch fails |
| Game/session expired | expired | Stop media/listeners/retries; route lobby | Create/join a new Game |
| Media denial/failure | serializable denied/failed status | Apply avatar fallback; do not alter ballot eligibility | Retry permission from an explicit control or continue without optional publication |

## Cleanup, migration, rollout, and rollback

### Cleanup contract

- accepted end/abort sets endedAt, returnToLobbyAt, and expiresAt to the logical boundary;
- session abandon/expiry sets its state and expiresAt immediately;
- active PlayerSession, Game, Participant, and Vote documents have a non-null pre-scheduled purgeAt;
  the Game/children schedule is later than its 60-second pendingEndsAt and the PlayerSession schedule
  is later than its active lease, so abandoned active rows still become TTL-eligible;
- each immutable SessionBinding, Command, and CommandReceipt has purgeAt exactly one hour after its
  own expiresAt; each terminal PlayerSession, Game, Participant, and Vote resets purgeAt to exactly
  one hour after logical expiry, replacing its active pre-schedule;
- Firestore TTL is configured on purgeAt for each ephemeral collection group through repository
  fieldOverrides in firestore.indexes.json;
- a cleanup delay does not make a record active, listable, joinable, resumable, or writable;
- deleting a Game never stands in for deleting its participants, votes, or receipts;
- IDB prunes Game replicas, ballots, participant rows, and acknowledged outbox entries after the
  return checkpoint, retaining typed rejected/dead-letter evidence only until its bounded
  retainUntil;
- root hydration atomically deletes expired dead-letter and terminal outbox rows, stored receipts
  after receipt.purgeAt, tombstones, and recovery records before publishing Jotai state; retained
  RecoveryRecords are inspected for cleanup only and never enter that published state; retirement
  intents and the strict sessionStorage marker also suppress all identity-owned domain/evidence rows
  from that state;
- session retirement is stricter: delete every hydrateable/raw namespace row and retain only one
  sanitized, non-rendered RecoveryRecord per retired namespace for one hour: accepted abandon uses
  `abandoned-intent`/`dismiss`, binding expiry uses `expired`/`rotate-session`, and principal or
  stored-identity rejection uses `rejected`/`rotate-session`; a durable retirement intent survives
  reload and blocks replacement bootstrap until all owned namespaces have succeeded;
- safety reports, if ever added, use another collection and retention policy.

purgeAt is the time a document becomes eligible for TTL cleanup, not a deletion deadline. Firestore
documents TTL deletion as typically occurring within 24 hours after expiration, and deleting a
parent document does not delete its subcollections. Correctness therefore uses endedAt/expiresAt
and the 60-second pendingEndsAt immediately and gives every ephemeral parent and child its own
purgeAt policy. See
[Firestore TTL](https://firebase.google.com/docs/firestore/ttl) and
[Firestore index definitions](https://firebase.google.com/docs/reference/firestore/indexes).

### Schema and catalog migration

MVP writes schemaVersion 1. Remote future versions are quarantined until a decoder exists. The
current local database is IDB version 5. The v3-to-v4 migration validates and rekeys every legacy
replica/tombstone row into `[namespaceKey, recordKey]`; malformed rows become typed quarantine
evidence. The v4-to-v5 hop adds durable retirement intents so identity cleanup can resume after a
reload. All migrations and compare-and-repair work complete before publication, and one bad record
does not invalidate other namespaces or delete a newer cross-tab replacement. Catalog records are
versioned and immutable; World publishes one catalog version; loading snapshots exact versions and
content. There is no migration from sample progress into PlayerSession or match history.

### Rollout status

| Stage | Current evidence |
| --- | --- |
| Domain contract and authorization | Zod schemas, pure reducers, catalog fixtures, deny-by-default Rules, and index definitions are implemented. The isolated Emulator Rules suite passes 35 of 35 cases. |
| Durable browser state | IDB version 5 retains v4 compound `[namespaceKey, recordKey]` replica/tombstone identity and its validating v3 rescue migration, then adds durable retirement intents. It implements all-store session namespace enumeration, exact compare-and-repair guards, physical-key ownership recovery, namespace-bound runtime quarantine, pre-publication retiring-identity suppression, hydration-time evidence expiry, atomic outbox/projection checkpoints, exact receipt settlement, cleanup-only recovery, and post-commit BroadcastChannel invalidation. |
| Session and presence | The session runtime implements automatic UUID/`PLAYER.#####` identity bootstrap, anonymous principal acquisition, validated cached same-tab resume, newer-duplicate principal/PlayerSession/claim rotation, durable create/heartbeat/abandon commands, 30-second foreground heartbeats, a 90-second lease, a fixed 24-hour binding limit, and reload-safe all-namespace retirement before replacement bootstrap. |
| Remote synchronization | Confirmed listeners, bounded repositories, exact invite Firestore → Zod → IDB → Jotai hydration, immutable command creation, the projection-free prospective Game egress lane, rolling 50-document command-feed drain, transaction processing, retry/dead-letter policy, exact receipt subscriptions, revision-aware reconciliation, and confirmed lobby/Game pointer switching are implemented behind the domain flag. |
| Reactive projection | Jotai derives World, session, open Games, active Game, participants, phase/turn/deadline, media, ballot, report, pending commands, and recoverable errors from the durable projection. Retired RecoveryRecords remain cleanup-only and unpublished. Its visible-page phase clock is memory-only. |
| Generator parity | State runtime/tests are byte-identical except four app-scope `{{name}}` substitutions: IDB database, replica-invalidation channel, session-claim storage key, and session-claim channel. The template also keeps Firebase disabled. `scripts/check-template.sh` renders, lints, typechecks, and unit-tests a disposable app. |
| Emulator convergence | `bun run test:runtime-emulator` passes 1 test with 280 assertions across three anonymous principals, exact receipts, heartbeat, roles, phases, vote/report, late denial, return, and abandon. Browser Playwright convergence tests remain unadded pending ASK-FIRST approval. |
| Production | Firebase Hosting and the immutable sentinel read are live. `VITE_FIREBASE_DOMAIN_SYNC_ENABLED=false`; domain Rules/indexes and traffic are not deployed. Controlled-project and owner rollout checkpoints remain open. |

### Rollback

Rollback never falls back to a local-first shared Game. That would fork participants.

1. Set the World status to draining to reject new Game creation while active Games finish, or paused
   for an immediate stop.
2. If immediate, use the existing deterministic abort/no-contest/return operation for active Games.
3. Deploy the build-time domain kill switch off and Rules that deny new domain mutations while
   preserving bounded reads needed to reconcile return/recovery.
4. Tear down listeners and media; retain last valid IDB base and rejection evidence.
5. Roll back schema readers only if they still decode every committed schema version.
6. Do not delete production documents as a rollback mechanism. Let logical expiry and TTL clean up.
7. Keep connectionChecks/web available only as its existing connectivity smoke proof.

## Security and trust boundaries

- Anonymous Auth proves continuity of a private principal, not a real person, age, unique human, or
  durable account.
- Rules bind session-owned writes, validate allowlisted shapes, immutable fields, role, phase,
  revision, deadline, numeric range, and cross-document membership where expressible.
- Rules cannot prove that microphones obeyed policy, randomness was fair, a browser coordinator
  included every ballot honestly, a person used only one tab, or an aggregate over arbitrary
  documents is correct.
- Peers verify the coordinator's exact report from the frozen ballot set and surface mismatch, but
  that is detection in a non-adversarial room, not tamper-resistant arbitration.
- A trusted reducer/scheduler becomes required before competitive stakes, hidden ballots,
  unattended advancement, adversarial rooms, moderation enforcement, rewards, or persistent
  records.
- Firebase Web configuration is public client configuration. Admin credentials, service-account
  keys, private keys, FIREBASE_TOKEN, media credentials, and server secrets never enter the browser,
  repository, CI logs, or Firestore public documents.
- Domain Rules remain deny-by-default. They are never weakened to make a test or smoke check pass.

## Test coverage and approval record

The repository implements the Bun, Rules, and live Web SDK tiers below. The browser Playwright plan
remains a contract only: no new story or app convergence tests were added because the required
feature-owner approval is absent.

| Tier | Status | Fixture and network mode | Required assertions |
| --- | --- | --- | --- |
| Bun unit | Implemented | Pure Zod schemas, transition reducer, vote aggregate, command validator, IDB/session/coordinator/reconciliation logic; no network | Legal/illegal edges, fixed durations, name boundaries, exact vote math, stale/duplicate commands, disconnect grace, expiry, migration, receipt reconciliation |
| Firestore Rules unit | Passing 35/35 | Emulator with isolated main World, anonymous principals, controlled timestamps, and bounded roster | Cross-session denial, binding privacy, role/cap enforcement, absent-receipt privacy, begin-vote atomicity/expression budget, wrong phase/revision/window, ballot/report/end authorization, expiry, catalog, and default denial |
| Live Web SDK integration | Passing: 1 test, 0 failures, 280 assertions | Three real anonymous Auth principals and Firestore Web SDKs against the `demo-snapmatch` emulators | Create-session idempotence, heartbeat, Game/receipt listener, role fallback, readiness, disconnect/resume, every phase, vote, exact 750/250 report, late denial, immutable report, return, and all-session abandon |
| Playwright story | Planned; owner approval absent | Component stories with deterministic schema fixtures; no production Firebase | Name input, pending role offer, timers, media denied/fallback, slider keyboard/touch states, winner/tie/no-contest, 200% zoom and reduced motion |
| Playwright app convergence | Planned; owner approval absent | Full browser against Emulator with real IndexedDB; one page per PlayerSession tab | Create/name, role allocation, loading-to-report timing, offline/reconnect, receipt convergence, vote/report/return, stale Game cannot resurrect |
| Production smoke | Not authorized for domain traffic | Bounded deployed-app check only after rollout approval | Designated disposable namespace, cross-session denial, cleanup fields, and logical expiry; never a load test |

The live Web SDK test uses Rules-disabled admin access only to seed World main and advance fixed
deadline timestamps. Real anonymous clients create every session, command, offer, vote, receipt,
report, and cleanup effect. The one happy lifecycle does not invoke leave-game or abort-game; Rules,
reducer, and processor tests cover those alternate terminal paths.

The recorded Playwright plan uses accessible role/name selectors plus stable data-domain-state
values for phase, participant role, ballot state, and sync lifecycle. Media uses browser permission
fixtures and a fake future transport boundary; tests never serialize fake MediaStream objects.
Reduced motion, online/offline/reconnect, permission-denied, and emulator modes remain requirements
for the owner-approved browser pass.

## Linear acceptance traceability

This matrix maps every ARE-68 through ARE-72 acceptance gate to a durable section. ARE-73 and its
twelve frames are traced in the matching section of WIREFRAMES.md.

### ARE-68 — domain epic

| Acceptance gate | Evidence in this specification |
| --- | --- |
| Every entity, role, phase, transition, timer, command, media intent, vote, report, and expiry has one schema/owner | [State taxonomy and authority](#state-taxonomy-and-authority), [Zod contract inventory](#zod-contract-inventory), [Game state machine](#game-state-machine), [Serializable media policy](#serializable-media-policy), and [Voting and report mathematics](#voting-and-report-mathematics) |
| Fixed decisions are distinct from unresolved proposals | [Scope and fixed decisions](#scope-and-fixed-decisions) ratifies every product gate and records the existing nam5 database deployment fact. |
| ARE-61–67 no longer assume durable profiles or exclude shared Game state | [Planning-boundary correction](#planning-boundary-correction), [Implementation trace](#implementation-trace), and the parent task's Linear update pass; these files introduce no profile/history path. |
| ARE-62 consumes ARE-69–72 before ratification | This document's opening ownership statement and [Implementation trace](#implementation-trace) explicitly identify those inputs. |
| Overwatch influence is choreography, not copied trade dress | [WIREFRAMES.md — Overwatch influence boundary](./WIREFRAMES.md#overwatch-influence-boundary) and [Original asset inventory](./WIREFRAMES.md#original-asset-inventory) |
| Runtime rollout preserves the production boundary | [Planning-boundary correction](#planning-boundary-correction) separates implemented domain code from live Hosting/sentinel behavior and the undeployed Rules/index/traffic checkpoint. |

### ARE-69 — schema and path model

| Acceptance gate | Evidence in this specification |
| --- | --- |
| All entity shapes and identifiers have a named Zod source of truth | [Scalar and identifier schemas](#scalar-and-identifier-schemas), [Discriminated unions](#discriminated-unions), and [Public entity fields and ownership](#public-entity-fields-and-ownership) |
| PlayerSession and Game are sibling World collections; membership does not own session lifetime | [Path and access matrix](#path-and-access-matrix) and [State taxonomy and authority](#state-taxonomy-and-authority) |
| Game has no unbounded participant/vote arrays or per-second writes | [Public entity fields and ownership](#public-entity-fields-and-ownership), [Index exemptions and hotspot review](#index-exemptions-and-hotspot-review), and [Clock and deadline behavior](#clock-and-deadline-behavior) |
| Two performers, up to 6 audience, immutable reveal, continuous vote, report, and expiry are unambiguous | [Scope and fixed decisions](#scope-and-fixed-decisions), [Discriminated unions](#discriminated-unions), and [Game state machine](#game-state-machine) |
| Active versus expired state is queryable before TTL | [Cleanup contract](#cleanup-contract) and the Game/listener row in [Path and access matrix](#path-and-access-matrix) |
| Native media cannot enter persisted state | [Serializable media policy](#serializable-media-policy) and the media rows in [State taxonomy and authority](#state-taxonomy-and-authority) |
| Implementation remains gated from production domain traffic | [Planning-boundary correction](#planning-boundary-correction) and [Rollout status](#rollout-status) |

### ARE-70 — session, presence, membership, and roles

| Acceptance gate | Evidence in this specification |
| --- | --- |
| An automatically labeled browser session reaches lobby without visible login or naming UI | [One session per tab](#one-session-per-tab), [Session transition table](#session-transition-table), and [WIREFRAMES.md — Frame 1](./WIREFRAMES.md#frame-1--automatic-session-bootstrap) |
| Security principal, domain session, display name, and future profile are distinct | [Scope and fixed decisions](#scope-and-fixed-decisions), [Name validation details](#name-validation-details), and SessionBinding/PlayerSession rows in [Public entity fields and ownership](#public-entity-fields-and-ownership) |
| Exactly two performers and all other admitted players are audience | [Scope and fixed decisions](#scope-and-fixed-decisions), [Session transition table](#session-transition-table), and [WIREFRAMES.md — Frame 3](./WIREFRAMES.md#frame-3--pending-game-lobby) |
| Joins, including stale offline intent, fail after pending | [Game state machine](#game-state-machine), [Conflict policy](#conflict-policy), and [Event and lifecycle table](#event-and-lifecycle-table) |
| Roster and reveal inputs are immutable after loading | Pending-to-loading edge in [Game state machine](#game-state-machine) and Game/Participant rows in [Public entity fields and ownership](#public-entity-fields-and-ownership) |
| Reload, abandon, expiry, reconnect, end, and lobby return are deterministic | [Session transition table](#session-transition-table), [Event and lifecycle table](#event-and-lifecycle-table), and [Cleanup contract](#cleanup-contract) |
| Presence avoids TTL and imaginary onDisconnect correctness | [Presence and disconnect](#presence-and-disconnect) and [Structural cost envelope](#structural-cost-envelope) |
| Native media/device data is not durable and production domain traffic stays gated | [Serializable media policy](#serializable-media-policy), [Planning-boundary correction](#planning-boundary-correction), and [Rollout status](#rollout-status) |

### ARE-71 — phase, timer, coordinator, and media

| Acceptance gate | Evidence in this specification |
| --- | --- |
| Only valid ordered transitions are representable | [Discriminated unions](#discriminated-unions) and [Game state machine](#game-state-machine) |
| Snap-left/intermission/snap-right are exactly 30/5/30 | [Scope and fixed decisions](#scope-and-fixed-decisions), [Game state machine](#game-state-machine), and Frames 6–8 in WIREFRAMES.md |
| Reveal/comeback/vote/report durations are explicit | [Scope and fixed decisions](#scope-and-fixed-decisions) and [Game state machine](#game-state-machine) |
| Countdown has no per-second Firestore writes | [Clock and deadline behavior](#clock-and-deadline-behavior) and [Index exemptions and hotspot review](#index-exemptions-and-hotspot-review) |
| Duplicate, late, wrong-role, revision, and phase commands cannot alter a later phase | [Command durability and reconciliation](#command-durability-and-reconciliation) and [Conflict policy](#conflict-policy) |
| One serializable media policy exists per phase; native media stays outside persistence | [Serializable media policy](#serializable-media-policy) |
| Disconnect/media failure is explicit and recoverable or terminal | [Presence and disconnect](#presence-and-disconnect), [Jotai projection and recovery](#jotai-projection-and-recovery), and [WIREFRAMES.md — Edge-state coverage](./WIREFRAMES.md#edge-state-coverage) |
| Browser-coordinator integrity limit and planning boundary are prominent | [Security and trust boundaries](#security-and-trust-boundaries) and [Planning-boundary correction](#planning-boundary-correction) |

### ARE-72 — voting, report, teardown, and return

| Acceptance gate | Evidence in this specification |
| --- | --- |
| Continuous 0–1 UI contract is exact | [Voting and report mathematics](#voting-and-report-mathematics) and [WIREFRAMES.md — Frame 10](./WIREFRAMES.md#frame-10--audience-vote) |
| One effective audience ballot per window; performers cannot vote | Vote/Participant rows in [Public entity fields and ownership](#public-entity-fields-and-ownership), [Game state machine](#game-state-machine), and Frame 10 role variants |
| Aggregate is deterministic and precision-safe with tie/no-vote behavior | [Voting and report mathematics](#voting-and-report-mathematics), including exact examples |
| Late/replayed ballots cannot affect report | [Conflict policy](#conflict-policy), [Event and lifecycle table](#event-and-lifecycle-table), and vote-to-report edge in [Game state machine](#game-state-machine) |
| Coordinator aggregation trust limit is explicit | [Security and trust boundaries](#security-and-trust-boundaries) |
| Report returns every session and expires Game before TTL | report/end edges in [Game state machine](#game-state-machine), [Cleanup contract](#cleanup-contract), and [WIREFRAMES.md — Frames 11–12](./WIREFRAMES.md#frame-11--matchreport) |
| No history, profile score, or media payload is created | [Scope and fixed decisions](#scope-and-fixed-decisions), [State taxonomy and authority](#state-taxonomy-and-authority), and [Serializable media policy](#serializable-media-policy) |
| Implemented domain resources remain undeployed | [Planning-boundary correction](#planning-boundary-correction) and [Rollout status](#rollout-status) |

## Implementation trace

| Issue | Decision supplied here | Implemented evidence or remaining boundary |
| --- | --- | --- |
| ARE-68 | Complete MVP domain, review gates, scope, trust, and lifecycle | This file and WIREFRAMES.md are the ratified product and low-fi screen contracts. |
| ARE-69 | Zod inventory, identifiers, entity fields, paths, ownership, catalog seed, versioning, indexes, size/hotspot review | Shared schemas, fixtures, Rules, and index definitions implement the model. |
| ARE-70 | Automatic `PLAYER.#####` identity, one-tab cached sessions, 30/90 presence, eight-seat capacity, explicit audience consent, roles, disconnect/reconnect | The session runtime, private binding Rules, repositories, and pointer transitions implement the state boundary. The corresponding screens remain wireframes. |
| ARE-71 | Nested discriminated control state, all durations, command/deadline protocol, Jotai projection, media matrix, 15 s grace | The pure reducer, command processor, coordinator, confirmed listeners, derived atoms, and tests implement the state mechanics. |
| ARE-72 | Frozen eligibility, editable integer ballot, no quorum, zero-vote no-contest, exact report, 12 s return, one-hour cleanup | Reducer/Rules/processor logic implements ballot, exact report, teardown, and lobby return. |
| ARE-62 | Twelve remote-first architecture gates | The gates are resolved here and represented in schemas, IDB, Firestore adapters, Rules, and Jotai. |
| ARE-73 | Twelve-screen contract | WIREFRAMES.md is reviewed low fidelity, not shipped UI. Browser implementation and Playwright coverage remain separate owner-approved work. |

### ARE-61 architecture-gate resolution

| Gate | Resolution |
| --- | --- |
| 1. Remote scope | Active World, PlayerSession, Game, Participant, control phase, Vote, MatchReport, receipts, and expiry. Device settings remain local; progress/history is excluded. |
| 2. Identity | Invisible browser-session Anonymous Auth privately binds one UUID PlayerSession per tab; first arrival derives and caches its `PLAYER.#####` label. |
| 3. Data model/region/listeners/cost/indexes | The existing database is Firestore Native, Standard edition, in nam5. Paths, bounded listeners, composites, exemptions, operation envelope, and hotspot rules are defined above. |
| 4. Conflict policy | Strict domain reducer/transaction policy is defined per conflict; no undocumented last-write-wins. |
| 5. Durable cache | Custom IDB is the sole durable app cache/outbox. Firestore must use memoryLocalCache. |
| 6. Resume matrix | Cached-only, remote-only, matching, advanced/expired, corrupt-local, invalid-remote, binding-loss, and multi-tab outcomes are explicit. |
| 7. Intent durability | IDB command and projection commit before Jotai visibility or network send. Only sends may coalesce. |
| 8. Multi-tab | One session/flusher per tab namespace; duplicate claims rotate through a metadata-only claim channel; the separate replica BroadcastChannel carries post-commit invalidation only. |
| 9. Delete/reset/recovery | Logical pending/end/expiry wins immediately; active rows have a non-null cleanup pre-schedule, terminal TTL eligibility is +1 h, reset is local-only, and rejection/dead-letter evidence is typed. |
| 10. Trusted boundary | Browser coordinator is non-adversarial. Trusted scheduling/aggregation is required for adversarial or competitive use. |
| 11. Playwright | Tier, fixtures, selectors, network modes, emulator use, media fakes, accessibility, and assertions are recorded above. |
| 12. Production/rollback | Emulator → controlled project → five-phase rollout → production checkpoint; drain/pause, abort, kill switch, restrictive Rules, and no local-first fallback form the rollback. |

Read-only Firebase CLI metadata verifies the existing default database as FIRESTORE_NATIVE,
STANDARD, location nam5. The implementation uses that database definition and does not create a
second database or select another region.
