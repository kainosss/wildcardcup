# Product

<!-- impeccable:product-schema 1 -->

## Platform

web

## Users
- **Primary:** the sole tournament organiser, who also plays in the tournament. On competition day they run everything from one Android phone in Chrome, outdoors on the courts, often straight after finishing their own match. Players report scores to them verbally, and they key results in.
- **Secondary (Stage 5):** players and spectators reading a public, read-only page on their own phones.

## Product Purpose
Run The Wildcard Cup, an annual social-but-competitive pickleball tournament, with as little organiser time as possible:
- 16 doubles teams in 2 random pools of 8;
- 56 pool games over 7 rounds on 8 courts;
- semi-finals, Bronze and Grand Final;
- the optional Wildcard Plate.

Success means a result is recorded in under five seconds, and a round of eight results is entered between games without the organiser hunting through menus. Results are never lost or duplicated.

## Positioning
A competition-day control panel built for this exact format. It is not a general tournament platform or an admin dashboard. The whole flow is fixed:
1. enter 16 teams;
2. draw pools;
3. start a round;
4. key eight scores;
5. start the next round.

Every screen serves that loop.

## Operating Context
- Bright outdoor sunlight, one-handed use, intermittent mobile data.
- The organiser is often sweaty and standing, and is interrupted mid-entry.
- Scores are heard verbally ("Sam and Alex won 11–7").
- People identify teams **by player names**; team names are optional and secondary.

## Capabilities and Constraints
- The format is fixed:
  - 16 teams of 2; pools A and B of 8;
  - 7 rounds, 8 matches per round;
  - courts 1–4 for Pool A and 5–8 for Pool B;
  - games to 11, first to 11 by default, or win by two capped at 15.
- Backend and engine are complete (Stage 2): atomic, idempotent commands; standings derived from results; withdrawals as labelled 11–0 forfeits; audit history.
- Stage 3 scope is the organiser interface only. The championship bracket, Plate, public portal, export and demo tools are later stages and must not appear as working before they exist.
- React SPA, plain CSS, minimal dependencies. Android Chrome is the primary test browser; iOS Safari and desktop must also work. Widths from 320px up.

## Brand Commitments
- Name: **The Wildcard Cup**; the backdraw is **The Wildcard Plate**.
- There are no existing logo, colours or assets. The identity is new, and must be adaptable for future annual editions.
- Personality: competitive, social, fun, slightly unconventional.

## Evidence on Hand
No real player data or photography. Fictional names are used for local testing only.

## Product Principles
1. The current round's outstanding courts are always one tap away.
2. Never show a result as saved until the server confirms it; never lose a typed score.
3. Player names lead; numbers (court, score) are the largest things on screen.
4. Routine actions need no confirmation; destructive or consequential ones always do.
5. Later-stage features are absent or clearly marked, never faked.

## Accessibility & Inclusion
- Outdoor readability: high contrast (WCAG AA minimum, AAA for scores and court numbers where practical).
- Large touch targets (≥ 48px).
- State is never shown by colour alone.
- Respect reduced motion.
