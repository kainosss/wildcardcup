// Championship finals and the Wildcard Plate.
//
// Every knockout match records where each side comes from (its "source"):
//   Q:A1 / Q:B2   pool qualifier (pool, place)
//   S:3           Plate seed 3
//   W:<slot>      winner of another match
//   L:<slot>      loser of another match
// After every command, reconcileKnockouts() recomputes who should be in each match
// from those sources, in bracket order. Filling an empty slot or awarding a walkover
// is routine; replacing a team, discarding a result or restarting a match is a
// consequential change that the organiser must confirm before it is applied.

import { activeMatchOnCourt } from './courts';
import { computePoolStandings, type TeamRecord, type TieGroup } from './standings';
import {
  FORFEIT_WIN_SCORE,
  POOLS,
  type EngineContext,
  type Match,
  type PoolId,
  type ResultAuditEntry,
  type Team,
  type TournamentEvent,
  type TournamentState,
} from './types';

export const SLOT = { SF1: 'C-SF1', SF2: 'C-SF2', BRONZE: 'C-BR', FINAL: 'C-GF' } as const;
export const CHAMPIONSHIP_COURTS: readonly number[] = [1, 2];
export const PLATE_COURTS: readonly number[] = [3, 4, 5, 6, 7, 8];
export const PLATE_MIN_ENTRANTS = 2;
export const PLATE_MAX_ENTRANTS = 12;
export const FINALS_STAGES = ['finals', 'grand_final', 'completed'] as const;
export const GF_PAUSE_NOTE = 'Paused for the Grand Final';

export const isFinalsStage = (s: TournamentState['stage']) => (FINALS_STAGES as readonly string[]).includes(s);

// ---------------------------------------------------------------- championship

interface FixtureSpec {
  competition: 'championship' | 'plate';
  slot: string;
  round: number;
  court: number | null;
  sourceA: string;
  sourceB: string;
}

export function championshipFixtures(): FixtureSpec[] {
  return [
    { competition: 'championship', slot: SLOT.SF1, round: 1, court: 1, sourceA: 'Q:A1', sourceB: 'Q:B2' },
    { competition: 'championship', slot: SLOT.SF2, round: 1, court: 2, sourceA: 'Q:B1', sourceB: 'Q:A2' },
    { competition: 'championship', slot: SLOT.BRONZE, round: 2, court: 2, sourceA: `L:${SLOT.SF1}`, sourceB: `L:${SLOT.SF2}` },
    { competition: 'championship', slot: SLOT.FINAL, round: 3, court: 1, sourceA: `W:${SLOT.SF1}`, sourceB: `W:${SLOT.SF2}` },
  ];
}

export function newMatch(ctx: EngineContext, f: FixtureSpec): Match {
  return {
    id: ctx.newId(),
    competition: f.competition,
    slot: f.slot,
    pool: null,
    round: f.round,
    teamAId: null,
    teamBId: null,
    court: f.court,
    status: 'scheduled',
    scoreA: null,
    scoreB: null,
    winnerTeamId: null,
    resultType: null,
    revision: 0,
    updatedAt: ctx.now,
    sourceA: f.sourceA,
    sourceB: f.sourceB,
  };
}

/**
 * pending: the match feeding this side has not finished;
 * tie: an unresolved tie decides who takes this place (the bracket holds still until it is resolved);
 * none: nobody can take this place (e.g. a withdrawn qualifier with nobody eligible behind).
 */
type Side = { kind: 'pending' } | { kind: 'tie' } | { kind: 'none' } | { kind: 'team'; teamId: string };
const PENDING: Side = { kind: 'pending' };
const TIE: Side = { kind: 'tie' };
const NONE: Side = { kind: 'none' };

/** Pool qualifier by place, from current standings. */
export function qualifier(state: TournamentState, pool: PoolId, place: number): Side {
  const row = computePoolStandings(state, pool).rows[place - 1];
  if (!row || row.withdrawn) return NONE;
  if (row.tied) return TIE;
  return { kind: 'team', teamId: row.teamId };
}

/** The (up to) four championship qualifiers by source key. */
export function qualifierIds(state: TournamentState): Set<string> {
  const ids = new Set<string>();
  for (const p of POOLS) {
    for (const place of [1, 2]) {
      const q = qualifier(state, p, place);
      if (q.kind === 'team') ids.add(q.teamId);
    }
  }
  return ids;
}

// ---------------------------------------------------------------- Plate seeding

export interface SeedRow extends TeamRecord {
  pool: PoolId;
  position: number;
}

/** Teams that could enter the Plate now: not championship qualifiers, not withdrawn. */
export function plateEligible(state: TournamentState): SeedRow[] {
  const q = qualifierIds(state);
  const out: SeedRow[] = [];
  for (const p of POOLS) {
    for (const row of computePoolStandings(state, p).rows) {
      const t = state.teams.find((x) => x.id === row.teamId)!;
      if (q.has(row.teamId) || t.withdrawnAt) continue;
      out.push({ ...row, pool: p, position: row.position });
    }
  }
  return sortSeeds(out);
}

/** Entered teams still in the Plate (a later correction may have made one a championship qualifier). */
export function plateEntrants(state: TournamentState): SeedRow[] {
  const q = qualifierIds(state);
  const entered = new Set(state.plateEntries.filter((e) => e.choice === 'entered').map((e) => e.teamId));
  const out: SeedRow[] = [];
  for (const p of POOLS) {
    for (const row of computePoolStandings(state, p).rows) {
      if (!entered.has(row.teamId) || q.has(row.teamId) || row.withdrawn) continue;
      out.push({ ...row, pool: p, position: row.position });
    }
  }
  return sortSeeds(out);
}

/** Seeding: pool position, wins, point difference, points scored. Equal on all four = a tie. */
function sortSeeds(rows: SeedRow[]): SeedRow[] {
  return rows.sort(
    (a, b) => a.position - b.position || b.wins - a.wins || b.diff - a.diff || b.pointsFor - a.pointsFor || a.pool.localeCompare(b.pool),
  );
}

const sameSeedKey = (a: SeedRow, b: SeedRow) => a.position === b.position && a.wins === b.wins && a.diff === b.diff && a.pointsFor === b.pointsFor;

export interface PlateSeeding {
  /** Seed order (index 0 = seed 1). Teams in an unresolved tie are listed provisionally. */
  order: SeedRow[];
  /** Teams whose seed waits for an organiser decision. */
  pendingTeamIds: Set<string>;
  ties: TieGroup[];
}

export function plateSeeding(state: TournamentState, rows: SeedRow[]): PlateSeeding {
  const order: SeedRow[] = [];
  const pending = new Set<string>();
  const ties: TieGroup[] = [];
  let i = 0;
  while (i < rows.length) {
    let j = i + 1;
    while (j < rows.length && sameSeedKey(rows[i]!, rows[j]!)) j++;
    const group = rows.slice(i, j);
    if (group.length === 1) order.push(group[0]!);
    else {
      const ids = group.map((r) => r.teamId);
      const r = group[0]!;
      const key = `plate|${[...ids].sort().join(',')}|p${r.position}:${r.wins}:${r.diff}:${r.pointsFor}`;
      const manual = state.tiebreaks.find(
        (t) => t.context === 'plate' && t.groupKey === key && t.orderedTeamIds.length === ids.length && t.orderedTeamIds.every((id) => ids.includes(id)),
      );
      if (manual) for (const id of manual.orderedTeamIds) order.push(group.find((r) => r.teamId === id)!);
      else {
        order.push(...group);
        ids.forEach((id) => pending.add(id));
      }
      ties.push({ context: 'plate', groupKey: key, teamIds: (manual?.orderedTeamIds ?? ids).slice(), position: i + 1, requiresResolution: !manual, resolved: !!manual });
    }
    i = j;
  }
  return { order, pendingTeamIds: pending, ties };
}

// ---------------------------------------------------------------- Plate bracket

/** Standard seeded bracket lines: 1 v 16, 8 v 9, 4 v 13 … so top seeds can only meet late. */
export function seedLines(size: number): number[] {
  let lines = [1];
  while (lines.length < size) {
    const n = lines.length * 2;
    lines = lines.flatMap((s) => [s, n + 1 - s]);
  }
  return lines;
}

export function bracketSize(n: number): number {
  let b = 1;
  while (b < n) b *= 2;
  return b;
}

export function plateRoundName(slotsInRound: number): string {
  if (slotsInRound >= 16) return 'Opening round';
  if (slotsInRound === 8) return 'Quarter-final';
  if (slotsInRound === 4) return 'Semi-final';
  return 'Final';
}

/**
 * Opening-round lines, adjusted to avoid same-pool pairings where possible by
 * swapping two teams of the same seeding tier (same pool place, e.g. seeds 5 and 6)
 * — never moving a team into or out of a bye, and never across tiers.
 */
export function plateLines(n: number, poolOfSeed: (seed: number) => PoolId | null): number[] {
  const size = bracketSize(n);
  const base = seedLines(size);
  const opening = (lines: number[]) => {
    const pairs: [number, number][] = [];
    for (let i = 0; i < lines.length; i += 2) if (lines[i]! <= n && lines[i + 1]! <= n) pairs.push([lines[i]!, lines[i + 1]!]);
    return pairs;
  };
  const playing = new Set(opening(base).flat());
  const tiers: [number, number][] = [];
  for (let s = 1; s + 1 <= n; s += 2) if (playing.has(s) && playing.has(s + 1)) tiers.push([s, s + 1]);
  const samePool = (lines: number[]) => opening(lines).filter(([a, b]) => poolOfSeed(a) !== null && poolOfSeed(a) === poolOfSeed(b)).length;

  // Fewest same-pool pairings, then fewest swaps, then swaps as far down the seeding as possible.
  let best = base;
  let bestKey = [samePool(base), 0, 0];
  for (let mask = 1; mask < 1 << tiers.length && samePool(base) > 0; mask++) {
    const lines = base.slice();
    let swaps = 0;
    let topWeight = 0;
    tiers.forEach(([x, y], k) => {
      if (!(mask & (1 << k))) return;
      const ix = lines.indexOf(x);
      const iy = lines.indexOf(y);
      lines[ix] = y;
      lines[iy] = x;
      swaps++;
      topWeight += 2 ** (tiers.length - k); // swapping a higher tier costs more than all lower tiers together
    });
    const key = [samePool(lines), swaps, topWeight];
    if (key[0]! < bestKey[0]! || (key[0] === bestKey[0] && (key[1]! < bestKey[1]! || (key[1] === bestKey[1] && key[2]! < bestKey[2]!)))) {
      best = lines;
      bestKey = key;
    }
  }
  return best;
}

/** n − 1 matches; byes go to the top seeds and create no match at all. */
export function plateFixtures(n: number, generation: number, poolOfSeed: (seed: number) => PoolId | null): FixtureSpec[] {
  if (n < PLATE_MIN_ENTRANTS) return [];
  const lines = plateLines(n, poolOfSeed);
  let entries: string[] = lines.map((s) => (s <= n ? `S:${s}` : ''));
  const out: FixtureSpec[] = [];
  let round = 1;
  while (entries.length > 1) {
    const next: string[] = [];
    let k = 0;
    for (let i = 0; i < entries.length; i += 2) {
      const a = entries[i]!;
      const b = entries[i + 1]!;
      if (a && b) {
        const slot = `P${generation}-R${round}-M${++k}`;
        out.push({ competition: 'plate', slot, round, court: null, sourceA: a, sourceB: b });
        next.push(`W:${slot}`);
      } else next.push(a || b);
    }
    entries = next;
    round++;
  }
  return out;
}

export const plateGenerationOf = (m: Match) => (m.competition === 'plate' ? Number(/^P(\d+)-/.exec(m.slot)?.[1] ?? 0) : 0);

export function currentPlateMatches(state: TournamentState): Match[] {
  return state.matches
    .filter((m) => m.competition === 'plate' && plateGenerationOf(m) === state.plateGeneration)
    .sort((a, b) => a.round - b.round || slotIndex(a) - slotIndex(b));
}

const slotIndex = (m: Match) => Number(/-M(\d+)$/.exec(m.slot)?.[1] ?? 0);

export const championshipMatches = (state: TournamentState) =>
  state.matches.filter((m) => m.competition === 'championship').sort((a, b) => a.round - b.round || a.slot.localeCompare(b.slot));

export function plateSize(state: TournamentState): number {
  return new Set(currentPlateMatches(state).flatMap((m) => [m.sourceA, m.sourceB]).filter((s) => s?.startsWith('S:'))).size;
}

/** Builds (or rebuilds) the Plate bracket for the current entrants. Old fixtures are voided, never deleted. */
export function buildPlate(state: TournamentState, ctx: EngineContext, audit: ResultAuditEntry[], reason: string): number {
  voidPlate(state, ctx, audit, reason);
  const rows = plateEntrants(state);
  const seeding = plateSeeding(state, rows);
  state.plateGeneration++;
  const poolOf = (seed: number) => seeding.order[seed - 1]?.pool ?? null;
  for (const f of plateFixtures(rows.length, state.plateGeneration, poolOf)) state.matches.push(newMatch(ctx, f));
  return rows.length;
}

/** Voids every unfinished or finished fixture of the current Plate generation; finished results go to the audit log. */
export function voidPlate(state: TournamentState, ctx: EngineContext, audit: ResultAuditEntry[], reason: string) {
  for (const m of currentPlateMatches(state)) voidMatch(m, ctx, audit, reason);
}

function voidMatch(m: Match, ctx: EngineContext, audit: ResultAuditEntry[], reason: string) {
  if (m.status === 'void') return;
  if (m.status === 'completed') audit.push({ matchId: m.id, action: 'voided', oldA: m.scoreA, oldB: m.scoreB, newA: null, newB: null, reason });
  m.status = 'void';
  m.scoreA = m.scoreB = null;
  m.winnerTeamId = null;
  m.resultType = null;
  m.court = null;
  m.revision++;
  m.updatedAt = ctx.now;
}

// ---------------------------------------------------------------- reconciliation

export interface BracketChange {
  matchId: string;
  slot: string;
  kind: 'filled' | 'participants' | 'result_discarded' | 'restarted' | 'walkover' | 'void' | 'forfeit_reverted' | 'rebuilt' | 'plate_skipped';
  consequential: boolean;
  before: { teamA: string | null; teamB: string | null; scoreA: number | null; scoreB: number | null; status: Match['status'] };
  after: { teamA: string | null; teamB: string | null; status: Match['status'] };
}

function resolver(state: TournamentState) {
  const bySlot = new Map(state.matches.filter((m) => m.competition !== 'pool').map((m) => [m.slot, m]));
  let seeding: PlateSeeding | null = null;
  return (src: string | null | undefined): Side => {
    if (!src) return NONE;
    const [kind, ref] = [src.slice(0, 1), src.slice(2)];
    if (kind === 'Q') return qualifier(state, ref.slice(0, 1) as PoolId, Number(ref.slice(1)));
    if (kind === 'S') {
      seeding ??= plateSeeding(state, plateEntrants(state));
      const row = seeding.order[Number(ref) - 1];
      if (!row) return NONE;
      return seeding.pendingTeamIds.has(row.teamId) ? TIE : { kind: 'team', teamId: row.teamId };
    }
    const m = bySlot.get(ref);
    if (!m || m.status === 'void') return NONE;
    if (m.status !== 'completed') return PENDING;
    const id = kind === 'W' ? m.winnerTeamId : m.winnerTeamId === m.teamAId ? m.teamBId : m.teamAId;
    return id ? { kind: 'team', teamId: id } : NONE;
  };
}

const snapshot = (m: Match): BracketChange['before'] => ({ teamA: m.teamAId, teamB: m.teamBId, scoreA: m.scoreA, scoreB: m.scoreB, status: m.status });

/** Competitions whose bracket is on hold because an unresolved tie decides a place in it. */
export function frozenCompetitions(state: TournamentState): { championship: boolean; plate: boolean } {
  const resolve = resolver(state);
  const tied = (list: Match[]) => list.some((m) => resolve(m.sourceA).kind === 'tie' || resolve(m.sourceB).kind === 'tie');
  return {
    championship: tied(championshipMatches(state)),
    plate: state.plateStatus === 'active' && tied(currentPlateMatches(state)),
  };
}

/**
 * Brings every knockout match in line with its sources. Returns what changed.
 * Played results are kept whenever the same two teams are still in the match.
 * A competition whose places wait on an unresolved tie is left exactly as it is.
 */
export function reconcileKnockouts(state: TournamentState, ctx: EngineContext, audit: ResultAuditEntry[]): BracketChange[] {
  const changes: BracketChange[] = [];
  const team = (id: string | null) => (id ? state.teams.find((t) => t.id === id) : undefined);
  const active = (id: string | null) => !!id && !team(id)!.withdrawnAt;
  const frozen = frozenCompetitions(state);
  const matches = [
    ...(frozen.championship ? [] : championshipMatches(state)),
    ...(state.plateStatus === 'active' && !frozen.plate ? currentPlateMatches(state) : []),
  ];

  for (const m of matches) {
    // Resolve against the state as updated so far (earlier rounds first).
    const resolve = resolver(state);
    const sa = resolve(m.sourceA);
    const sb = resolve(m.sourceB);
    const ta = sa.kind === 'team' ? sa.teamId : null;
    const tb = sb.kind === 'team' ? sb.teamId : null;
    const sameTeams = m.teamAId === ta && m.teamBId === tb;
    const before = snapshot(m);

    type Desired = { status: 'scheduled' | 'keep' | 'walkover' | 'void'; winner?: string };
    let d: Desired;
    if (sa.kind === 'pending' || sb.kind === 'pending' || sa.kind === 'tie' || sb.kind === 'tie') {
      d = { status: sameTeams && m.status === 'scheduled' ? 'keep' : 'scheduled' };
    }
    else if (sameTeams && m.status === 'completed' && m.resultType === 'played') d = { status: 'keep' };
    else if (active(ta) && active(tb)) d = { status: sameTeams && (m.status === 'scheduled' || m.status === 'in_progress') ? 'keep' : 'scheduled' };
    else if (active(ta) || active(tb)) {
      const winner = active(ta) ? ta! : tb!;
      d = sameTeams && m.status === 'completed' && m.resultType === 'forfeit' && m.winnerTeamId === winner ? { status: 'keep' } : { status: 'walkover', winner };
    } else d = { status: sameTeams && m.status === 'void' ? 'keep' : 'void' };
    if (d.status === 'keep') continue;

    // Consequences of leaving the current state.
    const replaced = (m.teamAId !== null && m.teamAId !== ta) || (m.teamBId !== null && m.teamBId !== tb);
    let kind: BracketChange['kind'] = 'filled';
    let consequential = replaced;
    if (m.status === 'completed' && m.resultType === 'played') {
      kind = 'result_discarded';
      consequential = true;
      audit.push({ matchId: m.id, action: 'voided', oldA: m.scoreA, oldB: m.scoreB, newA: null, newB: null, reason: 'Bracket changed by a correction' });
    } else if (m.status === 'completed' && m.resultType === 'forfeit') {
      kind = 'forfeit_reverted';
      audit.push({ matchId: m.id, action: 'forfeit_reverted', oldA: m.scoreA, oldB: m.scoreB, newA: null, newB: null, reason: 'Walkover no longer applies' });
    } else if (m.status === 'in_progress' && d.status === 'scheduled') {
      kind = 'restarted';
      consequential = true;
    } else if (replaced) kind = 'participants';

    m.teamAId = ta;
    m.teamBId = tb;
    m.scoreA = m.scoreB = null;
    m.winnerTeamId = null;
    m.resultType = null;
    if (d.status === 'scheduled') m.status = 'scheduled';
    else if (d.status === 'void') {
      m.status = 'void';
      if (kind === 'filled') kind = 'void';
    } else {
      const winnerIsA = d.winner === ta;
      m.status = 'completed';
      m.resultType = 'forfeit';
      m.winnerTeamId = d.winner!;
      m.scoreA = winnerIsA ? FORFEIT_WIN_SCORE : 0;
      m.scoreB = winnerIsA ? 0 : FORFEIT_WIN_SCORE;
      const loser = winnerIsA ? tb : ta;
      audit.push({
        matchId: m.id,
        action: 'forfeited',
        oldA: null,
        oldB: null,
        newA: m.scoreA,
        newB: m.scoreB,
        reason: loser ? `Walkover: ${teamName(team(loser))} withdrew` : 'Walkover: no opponent',
      });
      if (kind === 'filled') kind = 'walkover';
    }
    m.revision++;
    m.updatedAt = ctx.now;
    changes.push({ matchId: m.id, slot: m.slot, kind, consequential, before, after: { teamA: ta, teamB: tb, status: m.status } });
  }
  return changes;
}

const teamName = (t: Team | undefined) => (t ? `${t.players[0].displayName} & ${t.players[1].displayName}` : 'A team');

/**
 * Rebuilds the Plate when its entrant count no longer matches the bracket
 * (a correction moved an entrant into the championship). Consequential.
 */
export function checkPlateStructure(state: TournamentState, ctx: EngineContext, audit: ResultAuditEntry[], events: TournamentEvent[]): BracketChange[] {
  if (state.plateStatus !== 'active') return [];
  const n = plateEntrants(state).length;
  const size = plateSize(state);
  if (n === size) return [];
  const old = currentPlateMatches(state);
  const changes: BracketChange[] = old.map((m) => ({
    matchId: m.id,
    slot: m.slot,
    kind: 'rebuilt',
    consequential: true,
    before: snapshot(m),
    after: { teamA: null, teamB: null, status: 'void' },
  }));
  if (n < PLATE_MIN_ENTRANTS) {
    voidPlate(state, ctx, audit, 'Wildcard Plate no longer has enough entrants');
    state.plateStatus = 'skipped';
    events.push({ type: 'plate_skipped', payload: { reason: 'not_enough_entrants_after_correction' } });
    changes.push({ matchId: '', slot: 'plate', kind: 'plate_skipped', consequential: true, before: { teamA: null, teamB: null, scoreA: null, scoreB: null, status: 'scheduled' }, after: { teamA: null, teamB: null, status: 'void' } });
  } else {
    buildPlate(state, ctx, audit, 'Wildcard Plate rebuilt after a correction');
    events.push({ type: 'plate_rebuilt', payload: { entrants: n, generation: state.plateGeneration } });
  }
  return changes;
}

// ---------------------------------------------------------------- courts

/** Gives ready Plate matches a free court (3–8 by default). Matches never start on their own. */
export function allocatePlateCourts(state: TournamentState) {
  if (state.plateStatus !== 'active') return;
  const plate = currentPlateMatches(state);
  const available = (n: number) => state.courts.find((c) => c.number === n)?.manualStatus === 'available';
  for (const m of plate) {
    if (m.status !== 'scheduled') continue;
    const ready = !!m.teamAId && !!m.teamBId;
    if (!ready || (m.court !== null && !available(m.court))) m.court = null;
  }
  const held = () =>
    new Set(state.matches.filter((m) => m.court !== null && (m.status === 'in_progress' || (m.status === 'scheduled' && m.competition !== 'pool'))).map((m) => m.court!));
  for (const m of plate) {
    if (m.status !== 'scheduled' || !m.teamAId || !m.teamBId || m.court !== null) continue;
    const taken = held();
    const court = PLATE_COURTS.find((c) => available(c) && !taken.has(c) && !activeMatchOnCourt(state.matches, c));
    if (court === undefined) break;
    m.court = court;
  }
}

/** Ready = both teams known, a court assigned, not started. */
export const isReady = (m: Match) => m.status === 'scheduled' && !!m.teamAId && !!m.teamBId && m.court !== null;

// ---------------------------------------------------------------- completion

/** Every championship fixture (semis, Bronze, Grand Final) is decided or cannot be played. */
export function championshipComplete(state: TournamentState): boolean {
  const champ = championshipMatches(state);
  return champ.length > 0 && champ.every((m) => m.status === 'completed' || m.status === 'void');
}

export function plateComplete(state: TournamentState): boolean {
  if (state.plateStatus === 'skipped' || state.plateStatus === 'closed') return true;
  if (state.plateStatus !== 'active') return false;
  const plate = currentPlateMatches(state);
  return plate.length > 0 && plate.every((m) => m.status === 'completed' || m.status === 'void');
}

/** finals ↔ grand_final ↔ completed, derived from the fixtures. */
export function updateFinalsStage(state: TournamentState, events: TournamentEvent[]) {
  if (!isFinalsStage(state.stage)) return;
  const gf = state.matches.find((m) => m.slot === SLOT.FINAL);
  const from = state.stage;
  let to: TournamentState['stage'] = 'finals';
  if (gf?.status === 'in_progress') to = 'grand_final';
  else if (championshipComplete(state) && plateComplete(state)) to = 'completed';
  if (from === to) return;
  state.stage = to;
  if (from === 'grand_final') {
    // Social courts paused for the Grand Final go back to social play.
    for (const c of state.courts) {
      if (c.manualStatus === 'unavailable' && c.note === GF_PAUSE_NOTE) {
        c.manualStatus = 'social';
        c.note = null;
      }
    }
  }
  if (to === 'grand_final') events.push({ type: 'grand_final_started', payload: { matchId: gf!.id } });
  else if (to === 'completed') events.push({ type: 'tournament_completed', payload: {} });
  else if (from === 'completed') events.push({ type: 'tournament_reopened', payload: {} });
}

// ---------------------------------------------------------------- Grand Final readiness

export interface GrandFinalReadiness {
  matchId: string | null;
  teamsKnown: boolean;
  bronzeDone: boolean;
  /** Other competitive matches still being played. */
  inProgress: string[];
  socialCourts: number[];
}

export function grandFinalReadiness(state: TournamentState): GrandFinalReadiness {
  const gf = state.matches.find((m) => m.slot === SLOT.FINAL);
  const br = state.matches.find((m) => m.slot === SLOT.BRONZE);
  return {
    matchId: gf?.id ?? null,
    teamsKnown: !!gf?.teamAId && !!gf?.teamBId,
    bronzeDone: !br || br.status === 'completed' || br.status === 'void',
    inProgress: state.matches.filter((m) => m.status === 'in_progress' && m.slot !== SLOT.FINAL).map((m) => m.id),
    socialCourts: state.courts.filter((c) => c.manualStatus === 'social').map((c) => c.number),
  };
}

// ---------------------------------------------------------------- labels

export function matchLabel(m: Match, state?: TournamentState): string {
  if (m.competition === 'pool') return `Pool ${m.pool} · Round ${m.round}`;
  if (m.competition === 'championship') {
    return { [SLOT.SF1]: 'Semi-final 1', [SLOT.SF2]: 'Semi-final 2', [SLOT.BRONZE]: 'Bronze playoff', [SLOT.FINAL]: 'Grand Final' }[m.slot] ?? m.slot;
  }
  const round = plateRoundLabel(m, state);
  const idx = slotIndex(m);
  return round === 'Final' ? 'Plate Final' : `Plate ${round.toLowerCase()} ${idx}`;
}

function plateRoundLabel(m: Match, state?: TournamentState): string {
  const gen = plateGenerationOf(m);
  const all = state ? state.matches.filter((x) => x.competition === 'plate' && plateGenerationOf(x) === gen) : [];
  const rounds = all.length ? Math.max(...all.map((x) => x.round)) : m.round;
  return plateRoundName(2 ** (rounds - m.round + 1));
}

export function sourceLabel(src: string | null | undefined, state?: TournamentState): string {
  if (!src) return 'No opponent';
  const ref = src.slice(2);
  switch (src[0]) {
    case 'Q':
      return `Pool ${ref[0]} ${ref[1] === '1' ? 'winner' : 'runner-up'}`;
    case 'S':
      return `Seed ${ref}`;
    case 'W':
    case 'L': {
      const m = state?.matches.find((x) => x.slot === ref);
      const name = m ? matchLabel(m, state) : ref;
      return `${src[0] === 'W' ? 'Winner' : 'Loser'} of ${name}`;
    }
  }
  return src;
}
