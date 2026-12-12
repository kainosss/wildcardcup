// Pool standings: always derived from completed match results, never stored counters.

import type { Match, PoolId, Team, TiebreakResolution, TournamentState } from './types';

export interface TeamRecord {
  teamId: string;
  played: number;
  wins: number;
  losses: number;
  pointsFor: number;
  pointsAgainst: number;
  diff: number;
  forfeitWins: number;
  forfeitLosses: number;
}

export type ResolvedBy = 'head_to_head' | 'manual' | null;

export interface StandingRow extends TeamRecord {
  position: number;
  positionLabel: string; // "3" or "T3" while a tie is unresolved
  tied: boolean; // part of an unresolved tie
  resolvedBy: ResolvedBy;
  withdrawn: boolean;
  qualifies: boolean; // definitely in the top two eligible teams
}

export interface TieGroup {
  context: string; // "pool:A"
  groupKey: string;
  teamIds: string[];
  position: number; // first position the group occupies
  /** True when an organiser resolution is required before standings can be confirmed. */
  requiresResolution: boolean;
  /** True when a stored organiser resolution currently orders this group. */
  resolved: boolean;
}

export interface PoolStandings {
  pool: PoolId;
  rows: StandingRow[];
  /** Still-tied groups that need an organiser decision. */
  unresolvedTies: TieGroup[];
  /** Every group tied on wins, differential and points for that head-to-head could not split (resolved or not). */
  tieGroups: TieGroup[];
  matchesCompleted: number;
  matchesTotal: number;
}

export const QUALIFIERS_PER_POOL = 2;

/** Withdrawn before the finals: ranked last in the pool and never eligible. */
export const outOfStandings = (t: Team) => t.withdrawnAt !== null && !t.withdrawnInFinals;

export function emptyRecord(teamId: string): TeamRecord {
  return { teamId, played: 0, wins: 0, losses: 0, pointsFor: 0, pointsAgainst: 0, diff: 0, forfeitWins: 0, forfeitLosses: 0 };
}

export function poolRecords(teams: readonly Team[], matches: readonly Match[]): Map<string, TeamRecord> {
  const records = new Map(teams.map((t) => [t.id, emptyRecord(t.id)]));
  for (const m of matches) {
    if (m.competition !== 'pool' || m.status !== 'completed') continue;
    const a = records.get(m.teamAId!);
    const b = records.get(m.teamBId!);
    if (!a || !b) continue;
    const sa = m.scoreA!;
    const sb = m.scoreB!;
    const forfeit = m.resultType === 'forfeit';
    a.played++;
    b.played++;
    a.pointsFor += sa;
    a.pointsAgainst += sb;
    b.pointsFor += sb;
    b.pointsAgainst += sa;
    const [w, l] = m.winnerTeamId === m.teamAId ? [a, b] : [b, a];
    w.wins++;
    l.losses++;
    if (forfeit) {
      w.forfeitWins++;
      l.forfeitLosses++;
    }
  }
  for (const r of records.values()) r.diff = r.pointsFor - r.pointsAgainst;
  return records;
}

export function tieGroupKey(context: string, teamIds: readonly string[], r: TeamRecord): string {
  return `${context}|${[...teamIds].sort().join(',')}|${r.wins}:${r.diff}:${r.pointsFor}`;
}

function headToHeadWinner(matches: readonly Match[], x: string, y: string): string | null {
  const m = matches.find(
    (m) =>
      m.competition === 'pool' &&
      m.status === 'completed' &&
      ((m.teamAId === x && m.teamBId === y) || (m.teamAId === y && m.teamBId === x)),
  );
  return m?.winnerTeamId ?? null;
}

function findResolution(tiebreaks: readonly TiebreakResolution[], context: string, groupKey: string, ids: readonly string[]) {
  const set = new Set(ids);
  return tiebreaks.find(
    (t) =>
      t.context === context &&
      t.groupKey === groupKey &&
      t.orderedTeamIds.length === ids.length &&
      t.orderedTeamIds.every((id) => set.has(id)),
  );
}

interface Ranked {
  ids: string[]; // ordered; for an unresolved group, ordered by team number for display only
  unresolved: boolean;
  resolvedBy: ResolvedBy;
  groupKey: string | null;
}

/**
 * Orders teams by: wins ↓, point differential ↓, points for ↓; then head-to-head
 * when exactly two teams remain tied; then a stored organiser resolution.
 * Anything still tied is returned as an unresolved group — never split arbitrarily.
 */
function rankTeams(
  teams: readonly Team[],
  records: Map<string, TeamRecord>,
  matches: readonly Match[],
  tiebreaks: readonly TiebreakResolution[],
  context: string,
): Ranked[] {
  const rec = (id: string) => records.get(id)!;
  const sorted = teams.slice().sort((x, y) => {
    const a = rec(x.id);
    const b = rec(y.id);
    return b.wins - a.wins || b.diff - a.diff || b.pointsFor - a.pointsFor || x.number - y.number;
  });
  const groups: Team[][] = [];
  for (const t of sorted) {
    const last = groups[groups.length - 1];
    const r = rec(t.id);
    const head = last?.[0] ? rec(last[0].id) : null;
    if (last && head && head.wins === r.wins && head.diff === r.diff && head.pointsFor === r.pointsFor) last.push(t);
    else groups.push([t]);
  }

  return groups.map((group): Ranked => {
    const ids = group.map((t) => t.id);
    if (group.length === 1) return { ids, unresolved: false, resolvedBy: null, groupKey: null };
    const key = tieGroupKey(context, ids, rec(ids[0]!));
    if (group.length === 2) {
      const winner = headToHeadWinner(matches, ids[0]!, ids[1]!);
      if (winner) {
        const ordered = winner === ids[0] ? ids : [ids[1]!, ids[0]!];
        return { ids: ordered, unresolved: false, resolvedBy: 'head_to_head', groupKey: null };
      }
    }
    const manual = findResolution(tiebreaks, context, key, ids);
    if (manual) return { ids: manual.orderedTeamIds.slice(), unresolved: false, resolvedBy: 'manual', groupKey: key };
    return { ids, unresolved: true, resolvedBy: null, groupKey: key };
  });
}

export function computePoolStandings(state: TournamentState, pool: PoolId): PoolStandings {
  const teams = state.teams.filter((t) => t.pool === pool);
  const teamIds = new Set(teams.map((t) => t.id));
  const matches = state.matches.filter((m) => m.competition === 'pool' && m.pool === pool && m.status !== 'void');
  const records = poolRecords(teams, matches);
  const context = `pool:${pool}`;

  // Withdrawn teams are ranked below every active team and can never qualify.
  // A team that withdraws during the finals keeps the pool position it earned.
  const active = teams.filter((t) => !outOfStandings(t));
  const withdrawn = teams.filter((t) => outOfStandings(t));

  const rows: StandingRow[] = [];
  const tieGroups: TieGroup[] = [];
  let position = 1;

  const place = (ranked: Ranked[], isWithdrawn: boolean) => {
    for (const g of ranked) {
      const groupStart = position;
      const spansQualification = groupStart <= QUALIFIERS_PER_POOL && groupStart + g.ids.length - 1 > QUALIFIERS_PER_POOL;
      if (g.groupKey) {
        tieGroups.push({
          context: isWithdrawn ? `${context}:withdrawn` : context,
          groupKey: g.groupKey,
          teamIds: g.ids.slice(),
          position: groupStart,
          requiresResolution: g.unresolved && !isWithdrawn,
          resolved: !g.unresolved,
        });
      }
      g.ids.forEach((id, i) => {
        const pos = g.unresolved ? groupStart : groupStart + i;
        const qualifies =
          !isWithdrawn && (g.unresolved ? groupStart + g.ids.length - 1 <= QUALIFIERS_PER_POOL : pos <= QUALIFIERS_PER_POOL);
        rows.push({
          ...records.get(id)!,
          position: pos,
          positionLabel: g.unresolved ? `T${pos}` : String(pos),
          tied: g.unresolved,
          resolvedBy: g.resolvedBy,
          withdrawn: isWithdrawn,
          qualifies: qualifies && !(g.unresolved && spansQualification),
        });
      });
      position += g.ids.length;
    }
  };

  place(rankTeams(active, records, matches, state.tiebreaks, context), false);
  place(rankTeams(withdrawn, records, matches, state.tiebreaks, `${context}:withdrawn`), true);

  return {
    pool,
    rows,
    unresolvedTies: tieGroups.filter((g) => !g.resolved),
    tieGroups,
    matchesCompleted: matches.filter((m) => m.status === 'completed' && teamIds.has(m.teamAId!)).length,
    matchesTotal: matches.length,
  };
}

/** Deterministic fingerprint of everything that determines final standings. */
export function standingsFingerprint(state: TournamentState): string {
  const parts: string[] = [];
  for (const m of state.matches.filter((m) => m.competition === 'pool').sort((a, b) => a.slot.localeCompare(b.slot))) {
    parts.push(`${m.slot}:${m.teamAId}:${m.teamBId}:${m.status}:${m.scoreA}:${m.scoreB}:${m.resultType}`);
  }
  for (const t of state.teams.slice().sort((a, b) => a.number - b.number)) parts.push(`t${t.id}:${t.pool}:${outOfStandings(t) ? 'W' : ''}`);
  for (const r of state.tiebreaks.filter((t) => t.context.startsWith('pool:')).sort((a, b) => a.groupKey.localeCompare(b.groupKey))) {
    parts.push(`${r.groupKey}=${r.orderedTeamIds.join(',')}`);
  }
  return hashString(parts.join('\n'));
}

/** cyrb53: small, fast, non-cryptographic 53-bit string hash (for change detection only). */
export function hashString(s: string): string {
  let h1 = 0xdeadbeef;
  let h2 = 0x41c6ce57;
  for (let i = 0; i < s.length; i++) {
    const ch = s.charCodeAt(i);
    h1 = Math.imul(h1 ^ ch, 2654435761);
    h2 = Math.imul(h2 ^ ch, 1597334677);
  }
  h1 = Math.imul(h1 ^ (h1 >>> 16), 2246822507) ^ Math.imul(h2 ^ (h2 >>> 13), 3266489909);
  h2 = Math.imul(h2 ^ (h2 >>> 16), 2246822507) ^ Math.imul(h1 ^ (h1 >>> 13), 3266489909);
  return (4294967296 * (2097151 & h2) + (h1 >>> 0)).toString(36);
}

export function standingsConfirmed(state: TournamentState): boolean {
  return state.standingsConfirmedHash !== null && state.standingsConfirmedHash === standingsFingerprint(state);
}
