# Snapmatch lobby-to-report wireframes

This is the low-fidelity, role-aware screen contract for
[ARE-73](https://linear.app/harwood/issue/ARE-73/wireframe-the-current-overwatch-inspired-lobby-to-report-flow).
It consumes the ratified domain, timing, role, vote, media, expiry, and trust decisions in
[STATE_ARCHITECTURE.md](./STATE_ARCHITECTURE.md). The contract has been reviewed as low fidelity;
it is not by itself proof of shipped browser behavior. A matching title or queue route may implement
the contract, while the blank rhombus slots remain intentional wireframes rather than production
Game/player graphics.

The immutable `connectionChecks/web` sentinel remains operational telemetry outside this screen
contract. These wireframes neither remove nor repurpose it. Runtime state ownership is defined in
`STATE_ARCHITECTURE.md`; production art and a media transport/provider remain separate work.

The flow borrows information hierarchy and pacing from the current Overwatch experience: a
character-led lobby, a decisive match-ready beat, symmetrical matchup staging, a compact phase HUD,
a short intermission, and a theatrical result. It does not copy Blizzard assets, characters,
silhouettes, logos, typography, wording, palette, cards, iconography, sound, motion, or trade dress.

Example names such as Ruckus, Nova, Kai, and Jules are fictional wireframe data. Asset labels in
braces are original Snapmatch placeholders, not instructions to reproduce reference artwork.

## Screen-to-state flow

~~~text
1 Automatic session bootstrap
  → 2 Snapmatch title / World lobby
  → 3 Game pending
  → 4 Loading             00:05
  → 5 Reveal              00:08
  → 6 Snap-left           00:30
  → 7 Intermission        00:05
  → 8 Snap-right          00:30
  → 9 Comeback            00:30
  → 10 Vote               00:20
  → 11 MatchReport        00:12
  → 12 Returned lobby
~~~

Every timed screen reads the committed phaseEndsAt and derives its countdown locally. Reaching zero
does not let the client invent the next state; the screen shows “Waiting for transition” until an
accepted revision arrives.

## Stable shell and role language

Whenever the performance allows, the shell keeps four stable regions:

1. top — World/Game identity, phase, countdown, connectivity, and sync state;
2. center — performers, stage, or video as the dominant content;
3. lower center — the single prompt or current decision;
4. bottom/edges — local role, media status, Leave, and safety controls.

The UI spells roles as **Left performer**, **Right performer**, and **Audience**. It never relies on
left/right color alone. The coordinator is the creator and Left performer; coordinator controls are
explicitly labeled rather than merely hidden from other roles.

## Frame 1 — automatic session bootstrap

Authoritative state: no PlayerSession, then creating, then PlayerSession/lobby. This transient state
sits under either the title URL or an invite URL; it is not a login or naming screen.

~~~text
┌────────────────────────────────────────────────────────────────────────┐
│ SNAPMATCH                                                    Settings  │
│                                                                        │
│                     {avatar-neutral silhouette}                        │
│                                                                        │
│                  Preparing this browser session…                      │
│                  Creating PLAYER.…                                    │
│                  No account or login required                          │
│                                                                        │
│                         [ Retry ]                                      │
└────────────────────────────────────────────────────────────────────────┘
~~~

Role behavior:

- Before creation there is no game role. Anonymous Auth happens behind the shell.
- First arrival creates a UUID PlayerSession, derives `PLAYER.#####`, caches the resumable same-tab
  identity, and submits create-session through the durable command boundary.
- A valid same-tab reload resumes only after local claim and remote binding validation. A
  duplicated/concurrent tab rotates to a new UUID and generated label.
- An invite arrival completes the same bootstrap before exact Game hydration.

Edge annotations:

- Creating/offline: preserve the route target and show Retry; never ask the player to type a name.
- Expired or binding lost: “That browser session ended. Creating a new player…”
- Duplicate `PLAYER.#####` labels remain legal and use the existing session discriminator where
  visual disambiguation is needed.

Accessibility and assets:

- Creation and retry status use one polite live region; focus is not moved during a successful
  automatic transition.
- The generated label is text, not an authentication claim, profile, rank, or match history.
- Asset: one original neutral avatar placeholder; no Overwatch hero or copied iconography.

Primary transition: accepted create-session resolves to frame 2 for the title URL or exact invite
hydration followed by frame 3 for a valid Game URL. Failure stays in the same shell.

## Frame 2 — Snapmatch title / World lobby

Authoritative state: PlayerSession/lobby in World main.

~~~text
┌────────────────────────────────────────────────────────────────────────┐
│ ● SNAPMATCH          HERO  LEADERBOARD  EVENTS  SHOP   PLAYER.12345 ✎ │
├────────────────────────────────────────────────────────────────────────┤
│                                                                        │
│  SNAP                                        ╱│╲  ╱│╲               │
│  MATCH                                       ╲│╱  ╲│╱               │
│  A social performance battle where           ╱│╲  ╱│╲               │
│  you roast and vote                           ╲│╱  ╲│╱               │
│                                                ╱│╲  ╱│╲               │
│  [ JOIN THE FIGHT ]   Create Room             ╲│╱  ╲│╱               │
│                                                ╱│╲  ╱│╲               │
│                                                ╲│╱  ╲│╱               │
└────────────────────────────────────────────────────────────────────────┘
~~~

Role behavior:

- Lobby players have no Game role.
- Join the Fight is the dominant matchmaking action. It round-robins across the current pending,
  non-full Games through exact discovery and revision-bound join commands. A Game whose two
  performer slots are filled opens the existing explicit audience-consent flow instead of
  disappearing or silently enrolling the player as audience. If no candidate accepts and fewer
  than eight Game queues are visible, it creates a UUID Game through the same durable command
  boundary. Navigation to the prospective match-queue shell is not evidence of accepted membership.
- The eight portrait rhombuses are a two-column by four-row virtual matchmaking scaffold. A pending
  Game occupies a Game-specific join slot; selecting an empty slot creates and enters a new Game.
  The client never fabricates empty Firestore Game documents because every authoritative Game needs
  a real creator and expires from pending after 60 seconds. Every rhombus visibly reports occupancy
  as `N/8`, including `0/8 · OPEN` and the inert `8/8 · FULL` state. The official client exposes
  eight queues with eight seats each, a bounded 64-seat surface; this is not a trusted global
  admission counter against racing or custom clients.
- Create Room remains a secondary visual affordance until a distinct product command is specified;
  it must not bypass the same create-game command boundary.
- A session with currentGameId never sees an active Create or Join action while reconciliation is
  deciding its current Game.

Edge annotations:

- Empty: keep all eight actionable rhombus slots, visibly show `0/8 · OPEN`, and label each empty
  slot as an action that opens a new Game.
- Reconnecting: preserve the last valid list as visually stale and disable mutation until the
  session binding is current.
- Full Game: keep its slot inert and expose “Full · 8/8.”
- Expired Game: remove it immediately even if the TTL document still exists.
- Remote Game with invalid schema: omit the card and expose one non-blocking data-error status.

Accessibility and assets:

- Game rhombuses are a semantic list with one descriptive action per slot. Pending Games identify
  the addressed Game and visible `N/8` occupancy; empty slots explain that they open a new Game.
- Short UUID labels expose the full UUID through accessible text and Copy action confirmation.
- Sync is icon plus text, never color alone.
- PP Mori provides the display/body hierarchy with the reviewed regular and semibold weights.
  Lucide supplies interface symbols such as the player edit affordance. Rhombuses remain original
  CSS wireframes while their text layer communicates occupancy and actions.

Primary actions: Join the Fight round-robins across non-full pending Games and creates a Game only
after those candidates are exhausted and fewer than eight queues exist; an occupied rhombus requests
join for its Game; an empty rhombus creates a Game. At eight active queues, the client directs the
player to an open seat instead of creating queue nine. The route may move to the frame-3 queue shell
after durable intent creation, but only confirmed membership may publish a Game role or authoritative
roster.

The implementation sends these intents through a projection-free prospective Game lane. A queue
route may render while it sends, but Jotai keeps the confirmed lobby projection until the
PlayerSession reports Game membership. A durable command or local Game namespace alone never
asserts accepted membership. The queue waits for the exact durable receipt; a rejected performer
race refreshes the addressed Game and presents an explicit spectator choice instead of remaining
stuck in a speculative Joining state.

Room rhombuses use client-side route navigation so the browser-session coordinator survives the
transition. If Back reaches the World while a join is still settling, the World disables new
matchmaking and compensates any late confirmed membership with one durable `leave-game`; it does not
subtract the local player cosmetically. The room's confirmed `N/8` count updates only after the
Firestore leave transaction, while each occupied rhombus shows elapsed queue time counting upward
from the Game's confirmed `createdAt`.

## Frame 3 — pending Game lobby

Authoritative state: Game/pending before its absolute 60-second `pendingEndsAt`, with a mutable
roster of at most 8 participants.

~~~text
┌────────────────────────────────────────────────────────────────────────┐
│ ● SNAPMATCH        INVITE: …/MATCH/550E… [copy]   PLAYER.12345 ✎ │
├────────────────────────────────────────────────────────────────────────┤
│                                                                        │
│  MATCH QUEUE                            ╱│╲  ╱│╲                 │
│  Players can join while the host        ╲│╱  ╲│╱                 │
│  gets the match ready                   ╱│╲  ╱│╲                 │
│                                           ╲│╱  ╲│╱                 │
│  [ ◷ 18s — WAITING ]  Leave             ╱│╲  ╱│╲                 │
│                                           ╲│╱  ╲│╱                 │
│                                           ╱│╲  ╱│╲  8 player slots │
│                                           ╲│╱  ╲│╱                 │
└────────────────────────────────────────────────────────────────────────┘
~~~

Coordinator variant:

- Sees start-loading and its exact disabled reason before pendingEndsAt.
- Start becomes the singular primary action only after two performers and required performer
  readiness exist.

Other performer variant:

- Sees frozen side preview, Set ready, Media setup, and Leave; never sees Start.

Audience variant:

- Sees “You are Audience,” optional media setup, and Leave; never sees Start.
- A player who lost the concurrent Right slot first sees a modal:
  “The Right performer spot was filled. Join as Audience instead?” with **Stay in lobby** and
  **Join as Audience**. No timer, preselection, or automatic acceptance is used.

Edge annotations:

- Full: 8/8 and no Join.
- At pendingEndsAt: keep the elapsed count-up value and display `CLOSED` while the authoritative
  transition settles; do not accept a new join or start based on a local timer alone.
- Creator Leave or expiry: “Game closed by coordinator”; everyone returns to frame 2.
- Roster changed under Start: preserve pending and show “Roster changed; review before starting.”
- Media denied by performer: identify the device and keep Start disabled.
- Media denied by audience: preserve membership; it does not block Start or future ballot.
- Reconnecting: display the committed role; disable role-changing commands until reconciled.

Accessibility and assets:

- The performer slots are labeled regions in DOM order Left then Right.
- The two-column by four-row portrait rhombuses map to the eight admitted player slots. They remain
  neutral wireframes, but each occupied slot visibly renders its immutable
  `displayNameSnapshot` and role while each empty slot renders `OPEN · SEAT N`. The same state
  remains available to assistive technology.
- Start's disabled reason is associated with the button.
- PP Mori supplies the reviewed type weights; Lucide supplies Copy and Timer. Slot graphics stay
  neutral original wireframes because avatars are assigned at loading.

The invite text is a real copy control and resolves to the exact Game URL. A direct visitor first
completes automatic session bootstrap, then the repository performs exact Firestore Game read → Zod
parse → atomic lobby IDB replica/checkpoint commit → Jotai reconciliation before a durable join
intent. The component and route never call Firestore directly.

Primary transition: coordinator Start Game → frame 4. Join and Leave stay in frames 2–3.

## Frame 4 — loading and roster lock

Authoritative state: Game/loading, fixed duration 5 seconds.

~~~text
┌────────────────────────────────────────────────────────────────────────┐
│                         MATCH READY                                    │
│                         Starting 00:05                   ● Synced       │
├────────────────────────────────────────────────────────────────────────┤
│                                                                        │
│  LEFT                    {The Barbershop}                         RIGHT  │
│  Ruckus                   Roster locked ✓                        Nova   │
│  {avatar concealed}       Catalog v1 ✓             {avatar concealed} │
│                                                                        │
│  Assets ✓   Left camera ✓   Left mic ✓   Right camera …   Right mic … │
│  Audience media: optional                                               │
│                                                                        │
│                   [ Open required permission ]                         │
└────────────────────────────────────────────────────────────────────────┘
~~~

Role behavior:

- Every role sees the same roster, five-second deadline, and asset/readiness facts.
- Only the affected performer receives the primary permission recovery action.
- Coordinator status is a label, not a skip or early-start control.

Edge annotations:

- New Join attempts reject as roster locked.
- A required performer permission or asset failure at zero produces a typed loading abort and
  direct return without a MatchReport; it never silently extends loading.
- An authoritative coordinator/performer disconnect uses the 15-second grace and, if unresolved,
  enters the shared no-contest report before return.
- Audience permission denial is shown as optional and cannot abort.
- Reconnect loads the remaining authoritative time; it never restarts five seconds.

Accessibility and assets:

- Readiness is a text checklist, not a spinner alone.
- Countdown announces “Loading, five seconds” once and the final 3, 2, 1 thresholds.
- Concealed avatars use original generic blocks, not borrowed character silhouettes.

Accepted begin-reveal → frame 5.

## Frame 5 — matchup reveal

Authoritative state: Game/in-game/reveal, fixed duration 8 seconds.

~~~text
┌────────────────────────────────────────────────────────────────────────┐
│ REVEAL                 GAME 550e…              ● Synced         00:08  │
├────────────────────────────────────────────────────────────────────────┤
│                                                                        │
│  {SNAP KING}                      VERSUS       {COMEBACK QUEEN}         │
│        RUCKUS                                      NOVA                │
│                                                                        │
│                         THE BARBERSHOP                                 │
│                                                                        │
│  PROMPT                                                               │
│  What would this player be hilariously useless at during a zombie     │
│  apocalypse?                                                          │
│                                                                        │
│                         Match begins in 8                              │
└────────────────────────────────────────────────────────────────────────┘
~~~

Role behavior:

- Coordinator, Right performer, and Audience see the same matchup, prompt, timer, and order.
- Both performer cameras may be visible; both microphones are muted by desired policy.
- There is no avatar selection in MVP. The two distinct assignments are already immutable.

Edge annotations:

- Media denial shows the original avatar fallback without changing Game phase.
- Reconnect skips entrance motion and renders the current remaining time.
- If coordinator/performer disconnect becomes authoritative, a 15-second recovery banner overlays
  without hiding Leave or the prompt; grace expiry produces no-contest.

Accessibility and assets:

- Reading order is phase, names/sides, stage, exact prompt, timer.
- The prompt remains selectable/readable and is never embedded only in canvas.
- Reduced motion uses a direct fade; no flashing versus stinger.
- Assets: the version-1 Snap King and Comeback Queen fixtures on The Barbershop stage.

Accepted timed advance → frame 6.

## Frame 6 — snap-left

Authoritative state: Game/in-game/snap-left, fixed duration 30 seconds.

~~~text
┌────────────────────────────────────────────────────────────────────────┐
│ SNAP · LEFT PERFORMER          GAME 550e…       ● Synced        00:30  │
├────────────────────────────────────────────────────────────────────────┤
│                                                                        │
│  ┌────────────────────────────────┐  ┌──────────────────────────────┐  │
│  │ LEFT VIDEO · ACTIVE           │  │ RIGHT REACTION VIDEO         │  │
│  │ Ruckus                        │  │ Nova                          │  │
│  │ Camera LIVE · Microphone LIVE │  │ Camera LIVE · Microphone MUTED│  │
│  └────────────────────────────────┘  └──────────────────────────────┘  │
│                                                                        │
│  PROMPT: What would this player be hilariously useless at during a     │
│          zombie apocalypse?                                            │
│                                                                        │
│  You are: LEFT PERFORMER   [ Media ] [ Safety ]              [ Leave ]│
└────────────────────────────────────────────────────────────────────────┘
~~~

Role variants:

- Left performer: active video is dominant; local mic/camera state and recovery control are shown.
- Right performer: sees the same layout and an explicit “Your microphone is muted” status. The
  active Left performer can see the Right reaction video.
- Audience: sees the same performance-first center with “You are Audience · view/listen only.”

Edge annotations:

- Right audio is never subscribed/published under the desired policy.
- Optional camera failure replaces that tile with Comeback Queen and “Video unavailable.”
- Active performer mic failure shows a persistent failure status; Game time continues unless the
  performer disconnect rule triggers.
- At zero, controls remain stable and the HUD says “Waiting for switch” until acceptance.

Accessibility and assets:

- Video tiles have side, name, live/muted text, captions/status, and avatar fallback.
- Active versus reaction uses size, heading, and status, not color alone.
- Countdown announces phase start, 10 seconds, 5 seconds, then 3, 2, 1.
- Prompt remains HTML text outside any Pixi/video surface.

Accepted timed advance → frame 7.

## Frame 7 — switch-sides intermission

Authoritative state: Game/in-game/intermission, fixed duration 5 seconds.

~~~text
┌────────────────────────────────────────────────────────────────────────┐
│                                                                        │
│                         SWITCH SIDES                                   │
│                            00:05                                       │
│                                                                        │
│                  Ruckus → microphone muted                             │
│                  Nova   → up next                                      │
│                                                                        │
│                   NEXT: RIGHT PERFORMER                                │
│                                                                        │
│          ● Synced                [ Safety ]                   [ Leave ] │
└────────────────────────────────────────────────────────────────────────┘
~~~

Role behavior:

- Every role sees the same next actor and timer.
- Both performer microphones are muted. Cameras may stay visible behind the accessible
  interstitial, but the text remains the focus.

Edge annotations:

- There is no menu, score, vote, or second readiness gate.
- Reconnect enters at the current time.
- At zero, show “Waiting for Right performer phase” until the accepted revision.

Accessibility and assets:

- Focus does not move automatically unless the current focused element disappears.
- A live region announces “Switch sides. Nova is next. Five seconds,” then 3, 2, 1.
- Reduced motion is a direct content swap.

Accepted timed advance → frame 8.

## Frame 8 — snap-right

Authoritative state: Game/in-game/snap-right, fixed duration 30 seconds.

~~~text
┌────────────────────────────────────────────────────────────────────────┐
│ SNAP · RIGHT PERFORMER         GAME 550e…       ● Synced        00:30  │
├────────────────────────────────────────────────────────────────────────┤
│                                                                        │
│  ┌──────────────────────────────┐  ┌────────────────────────────────┐  │
│  │ LEFT REACTION VIDEO          │  │ RIGHT VIDEO · ACTIVE           │  │
│  │ Ruckus                       │  │ Nova                           │  │
│  │ Camera LIVE · Mic MUTED      │  │ Camera LIVE · Microphone LIVE  │  │
│  └──────────────────────────────┘  └────────────────────────────────┘  │
│                                                                        │
│  PROMPT: What would this player be hilariously useless at during a     │
│          zombie apocalypse?                                            │
│                                                                        │
│  You are: RIGHT PERFORMER  [ Media ] [ Safety ]              [ Leave ]│
└────────────────────────────────────────────────────────────────────────┘
~~~

Role variants:

- Right performer is active and dominant without moving the stable Left/Right positions.
- Left performer is visible as a muted reaction and sees the active Right performer.
- Audience remains view/listen-only.

Edge and accessibility annotations mirror frame 6. The DOM order stays Left then Right even though
Right is active; active status and heading make the turn clear. There is no intermission after this
phase.

Accepted timed advance → frame 9.

## Frame 9 — comeback

Authoritative state: Game/in-game/comeback, fixed duration 30 seconds.

~~~text
┌────────────────────────────────────────────────────────────────────────┐
│ COMEBACK · BOTH LIVE           GAME 550e…       ● Synced        00:30  │
├────────────────────────────────────────────────────────────────────────┤
│                                                                        │
│  ┌────────────────────────────────┐  ┌──────────────────────────────┐  │
│  │ LEFT VIDEO · EQUAL            │  │ RIGHT VIDEO · EQUAL          │  │
│  │ Ruckus · Camera/Mic LIVE      │  │ Nova · Camera/Mic LIVE       │  │
│  └────────────────────────────────┘  └──────────────────────────────┘  │
│                                                                        │
│  PROMPT: What would this player be hilariously useless at during a     │
│          zombie apocalypse?                                            │
│                                                                        │
│  Audience: view/listen only   [ Media ] [ Safety ]           [ Leave ]│
└────────────────────────────────────────────────────────────────────────┘
~~~

Role variants:

- Both performers receive equal tile size and equivalent controls; neither is marked active.
- Audience sees and hears both performers but cannot publish reactions during Comeback.

Edge annotations:

- Echo/transport status belongs to the media controller and never changes phase truth.
- Either performer disconnect starts the visible 15-second grace. Grace expiry enters a
  no-contest report, not a forfeit winner.
- At zero, “Closing performance…” replaces the countdown while begin-vote settles.

Accessibility and assets:

- Equal headings and sizes communicate simultaneous agency.
- Captions/status identify both speakers.
- Safety and Leave remain keyboard reachable without crossing video focus traps.

Accepted begin-vote → frame 10.

## Frame 10 — audience vote

Authoritative state: Game/in-game/vote, fixed duration 20 seconds.

~~~text
┌────────────────────────────────────────────────────────────────────────┐
│ VOTE · AUDIENCE ONLY          Window 7c1a…      ● Synced        00:20  │
├────────────────────────────────────────────────────────────────────────┤
│                                                                        │
│  {SNAP KING} Ruckus                              Nova {COMEBACK QUEEN} │
│                                                                        │
│  LEFT                     NEUTRAL / TIE                     RIGHT       │
│  0.000        ├───────────────●───────────────┤            1.000       │
│                               0.500                                    │
│                                                                        │
│  Your value: 0.420 · Slightly favors Left                              │
│  ● Accepted · You may change it until the ballot locks                 │
│                                                                        │
│  [ Opt in to camera/mic reactions ]   Totals hidden          [ Leave ]│
└────────────────────────────────────────────────────────────────────────┘
~~~

Audience variant:

- Slider starts at neutral only as a UI value; no ballot exists until the player changes or
  explicitly confirms it.
- States are not-selected, saving, accepted, changed/saving, rejected, and locked.
- Pointer movement is local. Network updates occur on pointer release or keyboard settle and at
  most twice per second.
- The optional reaction control opens explicit **Not now** and **Allow camera and microphone**
  choices. Prior consent may be revoked. Denial never disables voting.

Performer variant:

~~~text
┌────────────────────────────────────────────────────────────────────────┐
│ VOTE · AUDIENCE ONLY                                    00:20          │
│                                                                        │
│                Audience voting is in progress                          │
│             Live totals are hidden until close                         │
│                                                                        │
│  {SNAP KING} Ruckus            VERSUS       Nova {COMEBACK QUEEN}      │
│  Camera visible · Mic muted                       Camera visible · muted│
│                                                                        │
│                   [ Safety ]                         [ Leave ]          │
└────────────────────────────────────────────────────────────────────────┘
~~~

Edge annotations:

- A disconnected audience member stays in eligible count; no quorum is required.
- Save rejected for wrong window/revision/deadline becomes locked with an explanation.
- At zero, disable slider editing immediately and show “Ballot locked · calculating report.”
- Live totals and other named ballots remain unavailable.
- Zero accepted ballots proceeds to no-contest.

Accessibility and assets:

- Native range semantics expose min 0, max 1, step 0.01, current numeric value, and descriptive
  aria-valuetext. Arrow keys move 0.01; Page Up/Down move 0.10; Home/End select 0/1.
- The center has an explicit Neutral/Tie label. A value such as 0.420 announces “0.42, slightly
  favors Left performer Ruckus.”
- Touch target is at least 44 CSS pixels high; visible focus does not depend on color.
- Accepted and locked changes use a polite live region.
- Assets are the immutable Game avatar snapshots and simple original slider marks.

Accepted close-vote-and-publish-report → frame 11.

## Frame 11 — MatchReport

Authoritative state: Game/in-game/report, fixed duration 12 seconds.

~~~text
┌────────────────────────────────────────────────────────────────────────┐
│                         LEFT PERFORMER WINS                             │
│                         Returning in 00:12               ● Verified    │
├────────────────────────────────────────────────────────────────────────┤
│                                                                        │
│                    {SNAP KING · WINNER STAGE}                           │
│                             RUCKUS                                     │
│                                                                        │
│  LEFT 0.62         ├──────────●──────────────────┤         0.38 RIGHT  │
│  4 of 6 eligible audience ballots received                             │
│  Exact result verified from the closed ballot set                      │
│                                                                        │
│                 Auto-returning to World: main                          │
│                    [ Safety ]                               [ Leave ]   │
└────────────────────────────────────────────────────────────────────────┘
~~~

Role behavior:

- Coordinator, Right performer, and Audience see the same outcome, timer, score, and participation
  count.
- No role sees a named individual's ballot in the main report.
- There is no acknowledgement, Play Again, or early Return action. All active sessions auto-return
  after 12 seconds. Leave remains an emergency/safety exit.

First-class variants:

~~~text
TIE
Exact aggregate is neutral · Left 0.50 / Right 0.50

NO CONTEST
No eligible ballots were received
or the Game ended after a coordinator/performer disconnect
No winner is named

VERIFICATION MISMATCH
Result could not be verified · no winner celebration
Returning everyone safely to the lobby
~~~

Edge annotations:

- Values that visually round to equal retain the exact winner label and offer a more-precision
  accessible detail.
- A disconnected participant who reloads before return receives the same committed report.
- Peer verification mismatch suppresses winner celebration, exposes recovery evidence, and still
  returns; a client cannot rewrite the report.
- Publication grants are revoked and native media tracks begin stopping.

Accessibility and assets:

- Outcome is the first heading and live announcement; animation never precedes the text.
- Result bar has an equivalent text and exact rational detail.
- Reduced motion replaces winner staging with a fade.
- Asset: original winning avatar and stage snapshot only; no rank, accolade, or Blizzard treatment.

Accepted automatic return-to-lobby → frame 12.

## Frame 12 — returned World lobby

Authoritative state: PlayerSession/lobby; previous Game logically expired.

~~~text
┌────────────────────────────────────────────────────────────────────────┐
│ WORLD: MAIN   Player: Ruckus   ● Synced              [ Create Game ]   │
├────────────────────────────────────────────────────────────────────────┤
│  Match complete · returned to lobby                                    │
│                                                                        │
│  {large Snapmatch avatar anchor}        OPEN GAMES                     │
│                                         ┌────────────────────────────┐ │
│  Ready for another Game                 │ No open Games              │ │
│                                         │ [ Create the first one ]   │ │
│  Camera: stopped                        └────────────────────────────┘ │
│  Microphone: stopped                                                   │
│                                                                        │
│  [ Media setup ] [ End session ]                                      │
└────────────────────────────────────────────────────────────────────────┘
~~~

Role behavior:

- All previous roles are cleared. Every returned player is simply a lobby session.
- The “Match complete” toast is nonpersistent, dismissible, and visible for four seconds unless
  focus/hover pauses it. It is not match history.

Edge annotations:

- The expired Game is absent even if Firestore TTL has not deleted it.
- A stale IDB route or outbox command cannot navigate back to the old Game.
- A returning session that expired during teardown lands on frame 1 with a typed explanation.
- Media status must say stopped before the lobby offers a new preview.

Accessibility and assets:

- Focus moves to the World heading after the route transition, not to a disappearing toast.
- Toast uses a polite status role and has no unique information required for the next action.
- Reuses the original lobby assets; no result artifact is persisted.

## Role/view matrix

| Screen | Coordinator / Left performer | Right performer | Audience |
| --- | --- | --- | --- |
| Session bootstrap and World | Same automatic session flow; no role yet | Same | Same |
| Pending | Start, readiness, roster, Copy, Leave | Ready/media/Leave | Optional media/Leave; explicit role-fallback consent |
| Loading/reveal | Same matchup and deadline; coordinator status label | Same matchup/deadline | Same matchup/deadline |
| Snap-left | Active live mic/video | Visible muted reaction | View/listen-only |
| Intermission | Muted; Left just finished | Muted; Right next | View/listen-only |
| Snap-right | Visible muted reaction | Active live mic/video | View/listen-only |
| Comeback | Equal live mic/video | Equal live mic/video | View/listen-only |
| Vote | “Audience is voting”; camera visible, mic muted | Same | Slider, own ballot state, optional reaction-media consent |
| Report | Same public report and verification | Same | Same |
| Return | Role cleared; lobby | Role cleared; lobby | Role cleared; lobby |

No role receives a different authoritative timer, matchup, outcome, or return deadline.

## Annotated interaction map

This table is the low-fidelity clickable-flow substitute. A prototype may use these exact targets
without adding intermediate product states.

| Frame | Intent or event | Accepted target | Rejection/edge target |
| --- | --- | --- | --- |
| 1 | Automatic session bootstrap | 2, or invite hydrate then 3 | Stay 1 with auth/session/retry message |
| 2 | Join the Fight or occupied active-Game rhombus | 3 | Stay 2 with full/expired/already-in-Game message |
| 3 | start-loading | 4 | Stay 3 with exact roster/readiness/revision reason |
| 3 | pendingEndsAt reached | 2 after accepted close/return | Stay 3 at zero while the authoritative close settles; reject join/start |
| 3 | Leave | 2 | Stay 3 while durable leave is pending; stop local media immediately |
| 3 | Accept audience fallback | 3 as Audience | 2 if declined, full, expired, or no longer pending |
| 4 | Five-second readiness deadline | 5 | 12 after typed abort; frame 11 no-contest only if in-game already began |
| 5 | Eight-second deadline | 6 | Remain 5 at zero pending transition; 11 on disconnect-grace abort |
| 6 | Thirty-second deadline | 7 | Remain 6 at zero pending transition; 11 on abort |
| 7 | Five-second deadline | 8 | Remain 7 at zero pending transition; 11 on abort |
| 8 | Thirty-second deadline | 9 | Remain 8 at zero pending transition; 11 on abort |
| 9 | Thirty-second deadline | 10 | Remain 9 at zero pending transition; 11 on abort |
| 10 | Ballot select/edit | Stay 10 with saving/accepted state | Stay 10 locked/rejected with reason |
| 10 | Twenty-second deadline | 11 | Remain 10 locked while close transaction settles |
| 11 | Twelve-second deadline | 12 | Remain 11 at zero while idempotent return settles |
| Any Game frame | Leave/Safety | Safe local media stop, then 2/12 per accepted domain result | Preserve recoverable pending state without hiding safety action |

## Edge-state coverage

| Edge state | Frames | Required presentation |
| --- | --- | --- |
| Empty | 1, 2 | Automatic-session shell with retry; eight actionable matchmaking rhombuses |
| Loading/saving | 1, 3, 10 | Session creation, Start intent, ballot saving with action-specific labels |
| Reconnecting/offline | All | Last valid content marked stale, durable pending count, Retry/Abandon where valid |
| Expired | 1, 2, 3, 12 | New-session explanation, expired Game removed, stale route redirected |
| Full | 2, 3 | 8/8, 6/6 Audience, Join disabled |
| Audience fallback consent | 3 | Explicit modal with neutral Stay in lobby default |
| Permission denied | 3, 4, 5–11 | Performer readiness blocker before start; avatar/status fallback during play; audience ballot unaffected |
| Coordinator/performer disconnect | 3–10 | 15-second grace banner after authoritative detection; resume or abort/no-contest |
| Audience disconnect | 3–11 | Presence changes; frozen vote eligibility and counts remain |
| Stale/wrong revision | 3–11 | Current committed state stays visible; intent is rejected, never applied to a later phase |
| Ballot rejected/locked | 10 | Own value, reason, close status; no totals |
| Winner/tie/no-contest | 11 | Distinct heading and non-color-only result |
| Verification mismatch | 11 | Suppress celebration, preserve exact evidence, return safely |
| Media failure | 4–11 | Named tile fallback and serialized status; no claim that permission can be forced |
| Aborted | 3–11 | Pending abort returns directly; in-game abort shows no-contest report then returns |

## Accessibility annotations

| Concern | Contract |
| --- | --- |
| Keyboard/focus | Every intent is reachable in DOM order. Route transitions focus the new h1; phase changes preserve focus when the control still exists. No video/canvas focus trap. |
| Countdown | Visible text plus polite announcements at phase entry, 10 s when applicable, 5 s, 3, 2, 1, and zero. No per-second announcements above those thresholds. |
| Slider | Range semantics, 0/0.5/1 labels, 0.01 arrow step, 0.10 Page step, Home/End, descriptive value text, accepted/locked live status, and 44 px touch target. |
| Left/right | Side headings, names, order, active/muted text, shape/size, and icons reinforce side. Color is supplementary only. |
| Video | Every tile has side, player name, camera/mic state, optional captions, focusable local controls, and an avatar fallback. |
| Names | Test 24-grapheme NFC names, mixed scripts, emoji grapheme clusters, duplicate names, wrapping, and truncation at 200% zoom. |
| Motion | prefers-reduced-motion replaces stingers, zooms, and stage movement with direct fades. No critical fact depends on animation. |
| Zoom/reflow | At 200% zoom, controls reflow without horizontal reading loss. Prompt, timer, safety, Leave, and current role remain visible. |
| Media consent | Permission purpose, requested devices, optional/required status, denial consequence, and revocation action are explicit. No prechecked audience opt-in. |
| Sync/error | Status uses text, icon, and live-region updates. Errors name the failed action and recovery without overwriting the last valid Game state. |
| Safety | Safety and Leave remain reachable in every Game phase and are never hidden behind video, animation, or a modal with no escape. |

## Responsive annotations

Desktop landscape is the first composition, but iPad landscape and portrait are first-class:

- at wide widths, performer tiles remain side by side and the lobby uses anchor/list columns;
- at narrow portrait widths, Left remains before Right in reading order and tiles stack without
  reversing side semantics;
- the compact phase/timer HUD becomes two rows before truncating a player name or hiding sync;
- the vote slider stays horizontal and full-width; labels move above/below rather than disappear;
- prompt text stays outside video overlays and can grow vertically;
- local controls collapse into a labeled sheet, while Safety and Leave remain directly reachable;
- loading checklists and report counts wrap as text, not clipped icon rows;
- virtual keyboard appearance on frame 1 keeps label, field, error, and submit visible;
- 200% zoom follows the same reflow rather than presenting a separate “desktop only” surface.

## Media and interaction decisions

| Former review gate | Final interaction decision |
| --- | --- |
| Inactive performer reaction | Visible to the active performer and Audience during each snap; camera may publish, microphone is revoked/muted. |
| Reveal audio | Both performer microphones muted; both cameras allowed with avatar fallback. |
| Comeback audience | View/listen-only. Audience reaction publication begins only as an explicit optional vote-phase request. |
| Vote performer media | Cameras may stay visible; microphones muted. |
| Vote audience media | Explicit prior or in-phase opt-in; optional; revocable; denial never affects ballot. |
| Report media | Publication revoked for every role and native tracks stop by lobby return. |
| Vote editing | Editable until the 20-second deadline; one effective accepted document per eligible session. |
| Audience disconnect | Remains eligible in the frozen count; no quorum. |
| Report return | Automatic after 12 seconds; no acknowledgement, early Return, rematch, or Play Again. |
| Loading readiness | Performers' camera/mic consent and required assets must pass by 5 seconds; audience media is optional. |
| Disconnect | Coordinator/performer receives 15 seconds after authoritative detection, then no-contest/abort. |

## Overwatch influence boundary

The official February 2026 Overwatch UI/UX announcement describes a hero-centric refresh of the
lobby, play cards, navigation, gallery, and social panel, including a selected character in the
lobby. The official Stadium surface labels the mode a round-based arena. Snapmatch uses those
high-level observations only as research inputs.

| Research pattern | Snapmatch synthesis | Explicitly prohibited |
| --- | --- | --- |
| Character-led lobby | Snapmatch title, one dominant Join the Fight action, and eight original active-Game wireframe slots | Blizzard characters, silhouettes, 3D scenes, menu layout, PLAY treatment |
| Large matchup character presentation | Symmetrical original avatar snapshots and clear Left/Right names | Hero Select cards, role icons, exact portrait crops or navigation |
| Round/intermission rhythm | Fixed 30/5/30 snap sequence with a text-first switch screen | Stadium Armory, items, cash, builds, maps, or terminology |
| Compact high-value HUD | Snapmatch Game, phase, sync, and countdown in a stable top region | Exact HUD geometry, typography, colors, icons, sound, or effects |
| Theatrical post-match staging | Original winner/tie/no-contest stage before exact aggregate detail | Play of the Game, Accolades, ranks, endorsements, requeue copy, or animations |
| Fast path back to activity | Automatic return to World lobby after 12 seconds | Dark patterns, forced rematch, hidden Leave, or copied navigation |

Official research links:

- [Overwatch Spotlight 2026 and UI/UX refresh](https://overwatch.blizzard.com/en-us/news/24246206/)
- [Current Overwatch Hero Select overview](https://overwatch.blizzard.com/en-us/news/24271881/)
- [Overwatch Stadium](https://overwatch.blizzard.com/en-us/stadium/)
- [Stadium round and intermission overview](https://overwatch.blizzard.com/en-us/news/24188046/)
- [Stadium HUD and strategy context](https://overwatch.blizzard.com/en-us/news/24191424/)
- [Current Post-Match Accolades overview](https://overwatch.blizzard.com/en-us/news/24266793/)

## Original asset inventory

| Asset | Low-fidelity source | Production constraint |
| --- | --- | --- |
| Snapmatch wordmark | Plain text | Original wordmark only; no Overwatch logo geometry or typography |
| Neutral session avatar | CSS block or original sketch | No borrowed character silhouette |
| Snap King and Comeback Queen | Version-1 original placeholder records snap-king and comeback-queen with accessible labels | Must match catalog contract and content hashes; no Blizzard character likeness |
| The Barbershop | Version-1 original barbershop geometric background placeholder | No copied map, lobby, arena, lighting, or palette |
| Prompt card | HTML text container | Contains the exact seed prompt; never rasterized |
| Status/sync/media icons | Lucide Copy, Hourglass, and edit symbols plus text | Icons supplement labels, retain the upstream license, and never replace accessible names |
| Slider | Native semantic range plus original styling | No borrowed competitive meter styling |
| Typography | PP Mori Regular/Semibold WOFF2 derived from the owner's local font files for the app bundle | Verify the project web/app redistribution license before a public release; do not imitate Overwatch typography |
| Motion | Simple fade/scale notes | Original timing/easing; reduced-motion fade; no copied stingers |
| Sound | None in low fidelity | A future original/licensed sound pass requires separate implementation and accessibility review |

No production art, media, audio, font license, or third-party UI asset provenance is approved by
this document. Lucide interface icons retain their upstream license and accessible text labels.

## ARE-73 acceptance traceability

### Twelve-state trace

| # | Authoritative state | Exact section | Role/action evidence |
| ---: | --- | --- | --- |
| 1 | No PlayerSession → creating → PlayerSession/lobby | [Frame 1 — automatic session bootstrap](#frame-1--automatic-session-bootstrap) | Invisible Auth, UUID/`PLAYER.#####`, cached resume/rotation, Retry |
| 2 | World main + PlayerSession/lobby | [Frame 2 — Snapmatch title / World lobby](#frame-2--snapmatch-title--world-lobby) | Join the Fight, eight active-Game rhombuses, full/expired/reconnecting variants |
| 3 | Game/pending + mutable eight-seat roster | [Frame 3 — pending Game lobby](#frame-3--pending-game-lobby) | 60-second pendingEndsAt, invite copy, eight player rhombuses, role/fallback behavior |
| 4 | Game/loading, 5 seconds | [Frame 4 — loading and roster lock](#frame-4--loading-and-roster-lock) | Shared readiness; performer-only recovery action; abort edge |
| 5 | Game/in-game/reveal, 8 seconds | [Frame 5 — matchup reveal](#frame-5--matchup-reveal) | Same matchup for all roles; immutable assets/prompt |
| 6 | Game/in-game/snap-left, 30 seconds | [Frame 6 — snap-left](#frame-6--snap-left) | Active Left, muted Right reaction, Audience view/listen |
| 7 | Game/in-game/intermission, 5 seconds | [Frame 7 — switch-sides intermission](#frame-7--switch-sides-intermission) | Same next actor/timer for all roles |
| 8 | Game/in-game/snap-right, 30 seconds | [Frame 8 — snap-right](#frame-8--snap-right) | Muted Left reaction, active Right, Audience view/listen |
| 9 | Game/in-game/comeback, 30 seconds | [Frame 9 — comeback](#frame-9--comeback) | Equal performers, Audience view/listen, disconnect edge |
| 10 | Game/in-game/vote, 20 seconds | [Frame 10 — audience vote](#frame-10--audience-vote) | Audience slider/media consent and performer no-slider variant |
| 11 | Game/in-game/report, 12 seconds | [Frame 11 — MatchReport](#frame-11--matchreport) | Shared winner/tie/no-contest/mismatch variants and automatic return |
| 12 | Game expired + PlayerSession/lobby | [Frame 12 — returned World lobby](#frame-12--returned-world-lobby) | Roles/media cleared, stale route rejected, next Create action |

### Acceptance-gate trace

| ARE-73 gate | Evidence |
| --- | --- |
| Every fixed domain state has a screen and every screen maps to authoritative state/phase | [Twelve-state trace](#twelve-state-trace), each frame's “Authoritative state” line, and [Annotated interaction map](#annotated-interaction-map) |
| Two performer roles and Audience have clear, testable differences | [Role/view matrix](#roleview-matrix) and role variants in Frames 3, 6, 8, 9, 10, and 11 |
| The 30/5/30 sequence is unmistakable | [Screen-to-state flow](#screen-to-state-flow) and Frames 6–8 |
| Slider communicates Left, neutral/tie, Right, editable, accepted, and locked | [Frame 10 — audience vote](#frame-10--audience-vote), its edge states, and slider row in [Accessibility annotations](#accessibility-annotations) |
| Media intent/status does not imply forced permission | Media sections in every relevant frame, [Media and interaction decisions](#media-and-interaction-decisions), and [STATE_ARCHITECTURE.md — Serializable media policy](./STATE_ARCHITECTURE.md#serializable-media-policy) |
| Winner/tie/no-contest and return-to-lobby are covered | [Frame 11 — MatchReport](#frame-11--matchreport), [Frame 12 — returned World lobby](#frame-12--returned-world-lobby), and [Edge-state coverage](#edge-state-coverage) |
| Current Overwatch influence is documented without copied trade dress | [Overwatch influence boundary](#overwatch-influence-boundary) and [Original asset inventory](#original-asset-inventory) |
| This wireframe artifact neither deploys domain Firebase traffic nor creates production assets | Opening status note and [Original asset inventory](#original-asset-inventory) |

### Deliverable trace

| Required deliverable | Location |
| --- | --- |
| Twelve low-fidelity desktop frames | Frames 1–12 and [Twelve-state trace](#twelve-state-trace) |
| Performer and Audience variants for snap, vote, and report | Frames 6, 8, 10, and 11 plus [Role/view matrix](#roleview-matrix) |
| Clickable transition prototype or annotated flow | [Annotated interaction map](#annotated-interaction-map) supplies the approved low-fi transition targets |
| State-to-screen matrix | [Twelve-state trace](#twelve-state-trace) |
| Responsive and accessibility annotations | [Accessibility annotations](#accessibility-annotations) and [Responsive annotations](#responsive-annotations) |
| Empty/loading/reconnecting/expired/permission-denied/aborted variants | [Edge-state coverage](#edge-state-coverage) and frame-level edge annotations |
| Original Snapmatch placeholder inventory | [Original asset inventory](#original-asset-inventory) |
| Interaction gates from ARE-70–72 | [Media and interaction decisions](#media-and-interaction-decisions); all listed gates have final values and none remains unresolved |

## Implementation relationship

The repository now implements the schemas, Rules/index definitions, IDB replica/outbox, automatic
UUID/`PLAYER.#####` session lifecycle, bounded Firestore repositories, immutable commands and exact
receipts,
transaction processor, lobby/Game pointer transitions, and derived Jotai state that these screens
consume. The active app and generator template carry the same state convention. Production still
runs with domain sync disabled, and domain Rules/indexes have not been deployed.

Exact invite discovery enters through Firestore → Zod → atomic lobby IDB commit → Jotai; no
component or route imports Firestore. Create/join egress is implemented through a projection-free
prospective Game lane; only confirmed PlayerSession membership can move the UI from lobby to Game.
Session teardown clears the rendered
identity before it awaits slow listener shutdown, then retires the lobby and every historical Game
namespace. A durable retirement intent survives reload, and replacement bootstrap cannot proceed
until every owned namespace succeeds. Root hydration suppresses all evidence owned by a retiring
identity before Jotai, and retained recovery evidence is never rendered. These runtime guarantees
constrain future screen implementation but do not make the wireframes shipped UI.

This document does not claim that Frames 1–12 are shipped UI. No new Playwright story or app
convergence coverage was added because the required ASK-FIRST feature-owner approval is absent.
When UI implementation begins, the first component slice remains Frame 1 and its Storybook states,
followed by World/Game lobby shells, the shared phase HUD, performer tile, slider, and report. Each
component schema must precede its inferred props type, and routes must compose only states
representable by STATE_ARCHITECTURE.md.
