# Buzzerk — Go + HTMX build task list

Stack: Go (net/http + gorilla/websocket or coder/websocket) · HTMX + `ws` extension · `templ` for typed templates (fallback: `html/template`) · CSS custom properties for design tokens · SQLite optional, in-memory first.

Screens follow `buzzerk_design.md`. Fairness model follows `clock_approach.md`. Every color/font/radius/easing must resolve through a CSS token — no hardcoded values.

---

## Phase 0 — Project scaffolding
- [ ] `go mod init github.com/merlin/buzzerk`
- [ ] Directory layout:
  - `cmd/buzzerkd/` — server entrypoint
  - `internal/room/` — room + player + game state
  - `internal/buzz/` — buzz ordering, clock-sync
  - `internal/hub/` — WS hub, per-room broadcast
  - `internal/httpx/` — handlers, routes
  - `web/templates/` — templ or html/template files
  - `web/static/` — CSS, fonts, tiny JS shim
- [ ] Pick templating: `templ` (typed, compiled) vs `html/template` — decide up front, don't mix.
- [ ] Pick WS lib: `coder/websocket` (modern, ctx-native) or `gorilla/websocket` (battle-tested). One only.
- [ ] Add `air` or `reflex` for live-reload during dev.
- [ ] `Makefile`: `run`, `test`, `templ`, `css` targets.
- [ ] `.editorconfig` + `.golangci.yml` with basic linters (errcheck, staticcheck, revive).

## Phase 1 — Design system in CSS
- [ ] `web/static/tokens.css`: every token from `buzzerk_design.md` as a `:root` custom property.
  - `--color-surface-base`, `--color-surface-raised`, `--color-text-primary`
  - `--color-action-buzzer`, `--color-state-armed`, `--color-accent-win`, `--color-state-fail`
  - `--color-border-hairline`
  - `--radius-sm/md/lg`
  - `--motion-easing-snap` (spring/elastic curve), `--motion-duration-brief`
- [ ] Load fonts: Bebas Neue (`font.display`), Space Grotesk (`font.body`). Self-host under `web/static/fonts/`, don't hit Google Fonts at runtime.
- [ ] Base component classes (no framework):
  - `.buzzer` — three states: `.is-idle` (breathing loop), `.is-locked-won` (flash + shake + slam), `.is-locked-other` (disabled/greyed)
  - `.armed-indicator` — dot + label, breathing
  - `.toggle` — track colors per token
  - `.option-card` — unselected/selected variants
  - `.judgment-correct` / `.judgment-incorrect` pills
  - `.multiplier-chip` — selected/unselected
  - `.mute-chip`
  - `.leaderboard-row` — flat, no podium
  - `.hazard` — repeating-linear-gradient for lockout
- [ ] Enforce sentence case via CSS (`text-transform: none`) — no `uppercase` anywhere.
- [ ] Display type: allow `.tilt-1` (-1°) through `.tilt-3` (-3°) utility classes.
- [ ] Reduced-motion block: every keyframe animation needs a `@media (prefers-reduced-motion: reduce)` static-frame fallback.
- [ ] Minimum sizes on host shared-display templates: body ≥ 16px, display ≥ 32px (encode as component-level rules, not global).

## Phase 2 — Domain model
- [ ] `internal/room/room.go`: `Room{Code, HostID, Players map[PlayerID]*Player, State GameState, RebuzzRule, CurrentBuzz *Buzz, History []Round}`.
- [ ] `Player{ID, Name, Score, JoinedAt, ClockOffset time.Duration, LastSeen time.Time, Conn *Connection}`.
- [ ] `GameState` enum: `Idle`, `Armed`, `Locked`, `Judging`, `Closed`.
- [ ] `Buzz{PlayerID, ClientTS, ServerRecvTS, CorrectedTS time.Time}` — corrected = client + player.ClockOffset.
- [ ] Room code generator: 4-char, avoid confusable chars (no 0/O, 1/I).
- [ ] Concurrency: single mutation goroutine per room (actor pattern) or `sync.Mutex` on Room. Prefer actor — makes race-free buzz ordering trivial.

## Phase 3 — Static-ish screens (HTTP + templates)
Build every screen against dummy data first; wire real state in later phases.
- [ ] Landing / host creates room → returns room code + host token cookie.
- [ ] `/join` — player enters code + name.
- [ ] `/room/:code/lobby` — player waiting view (mobile).
- [ ] `/room/:code/host/lobby` — host shared-display view.
- [ ] `/room/:code/play` — buzzer screen (idle/armed).
- [ ] `/room/:code/play` locked-won variant.
- [ ] `/room/:code/play` locked-other variant.
- [ ] `/room/:code/host/game` — host shared display, open vs locked variants.
- [ ] `/room/:code/host/judge` — host mobile judgment controls (correct/incorrect + multiplier).
- [ ] `/room/:code/host/score-edit` — manual score edit (host mobile).
- [ ] `/room/:code/standings` — leaderboard.
- [ ] `/room/:code/end` — game over.
- [ ] `/room/:code/reconnect` — reconnect view.
- [ ] `/room/:code/closed` — room closed view.
- [ ] Host vs player template separation: distinct base layouts for mobile-single-column vs shared-display-wide.

## Phase 4 — WebSocket transport
- [ ] `/ws?room=CODE&player=ID` upgrade endpoint.
- [ ] Hub-per-room: fan-out channel, register/unregister on connect/disconnect.
- [ ] HTMX integration: include `htmx.org` + `ws` extension. Server pushes `<div hx-swap-oob="innerHTML:#target">…</div>` fragments; each screen has stable IDs to receive OOB updates.
- [ ] Message envelope: JSON in (`{type, ...}`), HTML out. Never send JSON to browser — HTMX consumes markup.
- [ ] Heartbeat: server pings every 15s; client (HTMX default) responds. Drop stale connections.

## Phase 5 — Clock-sync handshake
- [ ] `web/static/clocksync.js` — the *only* custom JS. Small. On WS open:
  1. Send N (=7) `sync` frames with `client_send_ts`.
  2. Server replies with `server_recv_ts` + `server_send_ts`.
  3. Client computes offset per NTP-style formula, takes median across N samples, sends final `sync_done` with computed offset.
- [ ] Server stores `player.ClockOffset`.
- [ ] Buzz frame carries raw `client_ts` — server does `corrected = client_ts + offset` at receive time.
- [ ] Log offset + RTT per player for debugging.
- [ ] Open question tracked in code comment: re-sync cadence and tie-breaker (spec says server decides; default = lower player ID wins tie).

## Phase 6 — Buzz mechanics
- [ ] Host action `arm` → room.State = Armed, broadcast open-state fragment to all player screens.
- [ ] Player buzz frame `{type: "buzz", client_ts}` — server:
  1. Reject if state != Armed.
  2. Compute corrected timestamp.
  3. Compare-and-swap into `Room.CurrentBuzz` (only first wins).
  4. Transition to Locked.
  5. Broadcast: winner gets `locked-won` fragment (flash + shake + slam), others get `locked-other`, host gets judgment panel.
- [ ] All animations triggered by class presence in returned fragment — no client-side animation orchestration.
- [ ] Idempotency: server ignores repeat `buzz` from same player in same round.

## Phase 7 — Judgment + scoring
- [ ] Host judgment frame `{type: "judge", verdict: "correct"|"incorrect", multiplier: 1|2|3}`.
- [ ] Correct → `player.Score += base * multiplier`, broadcast standings fragment, transition to Idle.
- [ ] Incorrect → apply penalty per re-buzz rule setting:
  - Rule A: locked out for this question, others re-buzz.
  - Rule B: round ends.
- [ ] Multiplier chip UI drives the frame payload.
- [ ] Standings row uses `font.display` for the score in `--color-state-armed`.

## Phase 8 — Reconnect + lifecycle
- [ ] Player-side: on WS close, HTMX ws-ext auto-reconnects; server matches by cookie/token, restores state, resends current screen fragment.
- [ ] Reconnect screen shown only if server-side session state can't be found (room ended, code invalid).
- [ ] Host disconnect: room enters "host away" state, players see notice, 60s grace before closing room.
- [ ] Room close: broadcast `closed` fragment, terminate hub goroutine, GC state.

## Phase 9 — Polish
- [ ] Sound/mute chip: state in `localStorage`, always visible on buzz-adjacent screens per spec ("never buried in a menu").
- [ ] Audit every animation for reduced-motion fallback (grep for `@keyframes`, verify pair).
- [ ] Verify sentence case in every template (no `uppercase` classes, no ALL CAPS strings).
- [ ] Verify tilt (-1° to -3°) only on hero display type moments (logo, "you're up!", "game over"), never on body/UI.
- [ ] Hairline borders in `--color-border-hairline` on all card frames.
- [ ] Cross-browser smoke on iOS Safari + Android Chrome — those are the player devices.

## Phase 10 — Testing (integration-heavy per your standards)
- [ ] Integration: two players join, both buzz with simulated latency skew (player B faster hand, slower network) — player B should still win.
- [ ] Integration: correct + 2x multiplier updates leaderboard fragment for all clients.
- [ ] Integration: incorrect under rule A locks out buzzer for the offender only; re-arm works.
- [ ] Integration: player reconnect mid-round restores their current screen.
- [ ] Unit: median-offset calc from N sync samples.
- [ ] Unit: buzz idempotency (repeat buzz from same player, same round → single record).

## Phase 11 — Deploy prep (optional, do last)
- [ ] `Dockerfile`: multi-stage, distroless final image.
- [ ] `/healthz` endpoint.
- [ ] Config via env (`PORT`, `ROOM_TTL`, `LOG_LEVEL`).
- [ ] Structured logging (`log/slog`) with room code + player ID fields.
- [ ] Graceful shutdown: close hubs, drain WS.

---

## Open decisions to lock in before Phase 3
1. **Templating**: `templ` vs `html/template`. `templ` = better DX, extra build step. `html/template` = zero build. Recommend `templ`.
2. **WS lib**: `coder/websocket` vs `gorilla/websocket`. Recommend `coder/websocket` — context-native, actively maintained.
3. **Persistence**: in-memory only for MVP, add SQLite only if room resume across server restart is a requirement.
4. **Room TTL**: how long an idle room lingers. Default 30 min.
5. **Tie-breaker rule** (from `clock_approach.md` open question): lowest player ID wins on identical corrected timestamps. Document in code.
