# Snapmatch Game Design Summary

> **Status:** Target product design, not a description of shipped UI. Updated July 20, 2026.
> The eight-person, winner-stays room loop in this document supersedes the current single-Game
> product assumptions. The implementation gap is recorded below.

## Game promise

Snapmatch is a live social performance game staged like a fighting game. Eight named people share
one room: two perform on stage, the other six form the crowd, and the crowd decides who won. The
winner stays on stage, the next eligible challenger rotates in, and the room keeps building a
visible win streak.

The fantasy is a playful roast battle with the pace and clarity of an arcade match. Avatars, a
stage, and animated crowd energy create the game world; live webcam and microphone feeds carry the
human performance. The canvas remains present from the waiting room through the result so the
experience never collapses into a video-call grid or an admin dashboard.

The first slice is ephemeral. A person names a browser session and plays without seeing a login
screen. There is no persistent profile, progression, inventory, rank, or match history.

## Core design principles

- **One room, one stage, eight seats.** The stage and rotation are understandable at a glance.
- **Performance stays dominant.** Phase, prompt, media, vote, and safety controls support the
  canvas instead of replacing it.
- **The crowd matters.** Audience members watch, react, vote, and can choose whether to enter the
  challenger rotation.
- **Turns are unmistakable.** The active performer, microphone policy, timer, and next transition
  are always explicit.
- **Consent is part of the game UI.** Camera and microphone publication is requested, visible,
  optional where specified, and revocable; browser permission is never treated as automatic.
- **Phone first, desktop complete.** Portrait is the primary composition, with a deliberate
  landscape desktop and iPad experience rather than a stretched phone layout.

## Game vocabulary

| Term | Meaning |
| --- | --- |
| **World** | The shared entry namespace. The first slice uses one World, `main`. |
| **PlayerSession** | A named, tab-scoped player identity backed invisibly by browser-session Anonymous Auth. It is not an account or profile. |
| **Room** | The new eight-seat social container that owns the crowd, rotation, current stage, and streak context across multiple Games. This entity is a target design and does not exist in the current protocol. |
| **Game** | One UUID-scoped bout between exactly two performers. Its authoritative lifecycle is `pending` → `loading` → `in-game`. |
| **Left performer / Right performer** | The two people currently on stage. Left and Right remain stable labels throughout one Game. |
| **Audience** | Everyone in the Room who is not currently performing. Audience members may vote. |
| **Spectator-only** | An Audience preference that skips that person when selecting the next challenger. It is not a separate identity and does not remove voting access. |
| **MatchReport** | The short-lived, shared winner, tie, or no-contest result for one Game. |

## The eight-person room loop

The target Room has eight seats. The newest wireframe also explores opening with fewer people and
backfilling toward eight; the minimum start rule is not yet settled.

1. People enter the Room and appear around the live stage canvas.
2. Each person chooses **Stay in rotation** or **Spectate only**.
3. The first two eligible people are brought to the stage. The other Room members become the
   voting crowd.
4. The pair completes one full Game.
5. The crowd's aggregate vote determines the winner, tie, or no-contest.
6. On a winner, that performer stays on stage. The loser returns to the back of the crowd rotation.
7. The next eligible challenger enters, and another Game begins.
8. Spectator-only people are skipped until they opt back into rotation.

```mermaid
flowchart LR
  A["Named PlayerSession"] --> B["Join eight-seat Room"]
  B --> C["Two eligible players take the stage"]
  C --> D["One timed Game"]
  D --> E["Audience vote and MatchReport"]
  E --> F["Winner stays"]
  F --> G["Loser returns to the crowd"]
  G --> H["Next eligible challenger"]
  H --> D
```

The Room UI shows the current matchup, full rotation order, who is next, each person's
rotation/spectator preference, and the reigning performer's streak. The wireframe describes the
Room's best performer as the longest current win streak. The exact Room-ending and champion rule,
including streak ties, is still open and must not be inferred from the wireframe.

## One Game, end to end

The five player-facing beats are Queue, Reveal, Performance, Vote, and Report/Rotate. Underneath
those beats, the state machine uses the more precise steps below. This resolves four ambiguities in
the exploratory PDF: the opponent's solo turn is `snap-right`, not Comeback; Comeback is the final
simultaneous exchange; the binary vote buttons become the continuous slider; and Report is a
separate phase after Vote.

There are 90 seconds of live performance inside a 140-second sequence from Loading through the end
of MatchReport. Waiting in Queue has no fixed duration.

| Step | Duration | Canvas and interface | Camera and microphone behavior |
| --- | ---: | --- | --- |
| **Queue / Room pending** | Open | The fighting stage remains live behind eight seat positions. Show occupancy, the player's place in rotation, the next matchup, and a **Stay in rotation / Spectate only** choice. | Local device preview only; no Room-wide publication grant. |
| **Loading** | 5 s | Bring the selected pair forward, lock the matchup, check assets and performer readiness, and prepare the stage without leaking the full reveal. | Request required performer camera/mic consent. Audience reaction media remains optional. |
| **Reveal** | 8 s | Present both names and automatically assigned avatars at equal weight, then the stage and one prompt. | Both performer cameras may be visible. Both microphones are muted. Audience watches and listens. |
| **Snap-left** | 30 s | Left performer is dominant; prompt and countdown stay visible. Right remains available as a reaction view. | Left camera and mic are live. Right camera may remain visible; Right mic is muted. Audience is view/listen only. |
| **Intermission** | 5 s | A full-stage **Switch sides** beat names who just finished and who is next. This is not a menu. | Both performer microphones are muted; cameras may remain visible. |
| **Snap-right** | 30 s | Mirror Snap-left without moving the persistent HUD or changing Left/Right semantics. | Right camera and mic are live. Left reaction camera may remain visible; Left mic is muted. |
| **Comeback** | 30 s | Both performers receive equal stage and video weight for the final simultaneous exchange. | Both performer cameras and microphones are live. Audience remains view/listen only. |
| **Vote** | 20 s | Freeze the performance framing, keep both sides visible, and give eligible Audience members the continuous vote slider. Performers see **Audience is voting** instead. | Performer mics are muted. Audience camera/mic reactions require explicit opt-in and never determine ballot eligibility. |
| **MatchReport** | 12 s | Lead with winner, tie, or no-contest; then show the aggregate bar, ballot participation, and the next rotation beat. | Publication is revoked and native media begins stopping or reconfiguring for the next Game. |
| **Rotate** | Untimed | Keep the winner on stage, move the loser to the back of the crowd, advance the next eligible challenger, and return to Loading. | Apply the next Game's role and consent policy; stale grants from the previous Game cannot carry forward. |

Each timed phase uses one shared deadline. Clients derive the visible countdown locally; they do
not write a countdown tick every second.

## Voting and result

Only Audience members vote. Each voter receives one horizontal slider:

- `0` fully favors the Left performer;
- `0.5` is an exact neutral/tie vote;
- `1` fully favors the Right performer;
- intermediate positions express degree of preference.

The ballot may be edited until the 20-second window locks. Live totals and named ballots remain
hidden. The result is the mean of all accepted sliders, not a count of which side received more
ballots: below `0.5` wins Left, above `0.5` wins Right, and exactly `0.5` is a tie. No accepted
ballots produces **no-contest**, which is distinct from a voted tie.

The result screen is theatrical but brief. It shows the outcome first, one aggregate left-to-right
bar second, and accepted-versus-eligible ballot count third. It does not reveal how a named person
voted. In the target Room loop, the next challenger transition replaces the current implementation's
automatic return to the World lobby.

## First-slice content

The first playable content set remains deliberately small:

- avatars: **Snap King** and **Comeback Queen**;
- stage: **The Barbershop**;
- prompt: **“What would this player be hilariously useless at during a zombie apocalypse?”**

Loading assigns the two distinct avatars automatically and snapshots the stage and prompt for the
Game. Player avatar selection is later scope.

Prompts should invite playful, fictional, situation-based roasting. They must not encourage attacks
on protected traits, threats, sexual humiliation, or targeted harassment. Leave and safety controls
remain reachable in every Game phase.

## Canvas and responsive screen contract

The canvas is the room. Even while people are waiting, it shows the stage, eight crowd positions,
the current or upcoming matchup, and ambient game motion. During a Game it becomes a full-bleed
fighting-stage scene with avatars and crowd silhouettes. Webcam, mic, phase, timer, prompt, vote,
sync, Leave, and safety controls float above it as accessible interface layers.

Avatars and webcams have different jobs: avatars embody the fighters inside the game world;
webcams carry the live face and reaction performance. A missing or denied camera falls back to the
assigned avatar without changing authoritative Game state.

On mobile portrait:

- the active performer and stage remain dominant;
- the inactive reaction camera uses a smaller, consistently placed tile;
- the phase/timer HUD reduces to two rows before hiding essential information;
- the prompt stays readable outside the video tiles;
- the vote slider remains horizontal and full width.

On desktop landscape:

- the stage widens rather than merely scaling up;
- both fighter positions and reaction cameras can remain visible;
- the full eight-person rotation may become a side rail;
- the same phase, prompt, vote, consent, Leave, and safety semantics remain intact.

Critical labels and controls belong in accessible DOM overlays, not only inside the canvas or video.
Left/Right cannot rely on color alone. Timers need restrained screen-reader announcements; video
tiles need names and live/muted state; the slider must support touch, pointer, keyboard, and
assistive technology; reduced motion replaces stingers with direct fades; and the layout must
reflow at 200% zoom.

The presentation may borrow high-level choreography from contemporary team and fighting games: a
character-led lobby, symmetrical matchup reveal, compact match HUD, decisive phase stingers, brief
intermission, and theatrical result. It must use original Snapmatch art, names, typography, colors,
copy, sound, and motion rather than copying another game's assets or trade dress.

## Signature interaction and later concepts

The wireframe tests **Snap to unlock mic** and a crowd snap meter as signature interactions. These
are interaction hypotheses, not authoritative phase transitions. The timed media grant still owns
whose microphone may publish, and any gesture version needs an equally clear tap, keyboard, and
assistive fallback before it can become an MVP requirement.

Recording indicators, auto-marked moments, **Save Clip**, Rematch, public/crew/ranked room filters,
chat, progression, and rewards also appear in older concepts. They are later exploration, not part
of the current first-slice contract. Recording or clipping additionally requires an explicit
consent, storage, retention, and deletion design.

## Current implementation versus this target

The completed Linear work established and tested the single-Game state pipeline, but it did not
ship the game screens or the new Room loop.

| Area | Current implementation/reviewed contract | Target introduced here |
| --- | --- | --- |
| Container | One ephemeral Game; no parent Room/series | One eight-seat Room coordinating multiple UUID Games |
| Capacity | Two performers plus up to fourteen Audience | Eight people total: two on stage and six in the crowd |
| Selection | Creator is Left; first eligible joiner is Right | Two eligible players are selected from an explicit rotation |
| Audience choice | No direct spectator-only preference | Stay in rotation or Spectate only |
| After Report | Roles clear, Game expires, everyone returns to World lobby | Winner stays, loser rotates back, next challenger enters |
| Presentation | Reviewed low-fi desktop-first lobby-to-report frames | Mobile-first, canvas-backed Room and Game flow with a complete desktop layout |

Implemented and emulator-tested foundations include the Zod domain contracts, revisioned reducer,
anonymous named sessions, Security Rules/index definitions, Firestore repositories, IDB
replica/outbox, receipt reconciliation, and Jotai projection. Production domain synchronization is
still disabled, and the lobby, canvas, media transport, role screens, vote, report, and rotation UI
are not shipped.

The eight-person Room therefore requires a coordinated follow-up to the state schema, Rules,
Firestore/IDB/Jotai orchestration, wireframe contract, and tests. Until that work lands,
[`STATE_ARCHITECTURE.md`](../STATE_ARCHITECTURE.md) remains normative for existing code and
[`WIREFRAMES.md`](../WIREFRAMES.md) remains the reviewed single-Game low-fidelity contract.

## Decisions still required

1. Minimum people needed to open a Room and the exact backfill/freeze policy.
2. Initial challenger order and where a spectator re-enters after opting back into rotation.
3. When the Room ends, how its champion is chosen, and how equal win streaks are resolved.
4. Coordinator ownership across Games, especially when the original coordinator loses, leaves, or
   disconnects.
5. Whether avatars, stage, and prompt persist for the Room or are reassigned per Game.
6. Tie and no-contest rotation behavior.
7. Whether every Game receives the full 12-second MatchReport or the Room needs a shorter
   between-challenger result and a separate final champion report.

## MVP success criterion

The loop succeeds when the people in an eight-player Room can understand who is on stage, who is
next, and whether each person is in the rotation; complete the two solo snaps and simultaneous
Comeback; cast an accessible audience vote; see a trustworthy result; and move into the next
challenger without losing the fighting-game atmosphere. The experience should remain legible and
exciting on both a phone and a desktop before progression, clips, ranked play, or persistent
identity are added.

## Design sources

- [ARE-68 — Model the ephemeral Snapmatch world and match lifecycle](https://linear.app/harwood/issue/ARE-68/model-the-ephemeral-snapmatch-world-and-match-lifecycle)
- [ARE-69 — Define the World, PlayerSession, Game, and catalog schemas](https://linear.app/harwood/issue/ARE-69/define-the-world-playersession-game-and-catalog-schemas)
- [ARE-70 — Specify named player sessions, presence, lobby membership, and roles](https://linear.app/harwood/issue/ARE-70/specify-named-player-sessions-presence-lobby-membership-and-roles)
- [ARE-71 — Specify the match phase, timer, coordinator, and media-control state machine](https://linear.app/harwood/issue/ARE-71/specify-the-match-phase-timer-coordinator-and-media-control-state)
- [ARE-72 — Specify audience voting, MatchReport, teardown, and lobby return](https://linear.app/harwood/issue/ARE-72/specify-audience-voting-matchreport-teardown-and-lobby-return)
- [ARE-73 — Wireframe the current Overwatch-inspired lobby-to-report flow](https://linear.app/harwood/issue/ARE-73/wireframe-the-current-overwatch-inspired-lobby-to-report-flow)
- *SnapMatch core loop wireframes* (provided low-fidelity PDF)
- [Original Snap Match MVP concept deck](https://docs.google.com/presentation/d/1XJl6uJAXYzQ1EpXRDwxZnBjBQwhrc4p03Fs7EnmDGR0/edit) — background concept source, not the current MVP contract
