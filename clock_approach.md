# 0001 — Clock-sync offset for buzz ordering

## Status
Accepted

## Context
Buzzerk's core promise is that the first Player to press wins. Players connect over the network on their own devices, so raw client timestamps are meaningless (device clocks drift by seconds and are user-settable, making the game trivially cheatable) and raw server arrival time penalizes Players with higher latency.

Options considered:
1. **Server arrival time** — simplest, uncheatable, but unfair under asymmetric latency (~20–100ms skew).
2. **Clock-sync offset** — on join, client and server exchange pings to estimate clock offset and latency; buzzes carry client timestamps that the server corrects using the measured offset.
3. **Countdown-relative timing** — clients report elapsed time since their local buzzer-open; measures reaction time rather than first press, changing game semantics.

## Decision
Use clock-sync offset (option 2). The game promise remains "first press wins," corrected for measurable clock skew.

## Consequences
- Requires a sync handshake at join and an offset stored per Player connection.
- Buzz ordering is decided by the server using corrected timestamps, not arrival order.
- Still theoretically gameable by manipulating the sync handshake, but hard in practice; acceptable for the product's casual-competitive positioning.
- Open question (tracked in CONTEXT.md): re-sync cadence when a Player's network conditions change mid-game, and tie-breaking on identical corrected timestamps.
