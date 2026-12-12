import type { Match, Stage, Team, TournamentState } from '../../engine';

/** Players lead: "Sam & Alex". */
export const players = (t: Team | undefined) => (t ? `${t.players[0].displayName} & ${t.players[1].displayName}` : 'To be decided');

export function teamMap(state: TournamentState): Map<string, Team> {
  return new Map(state.teams.map((t) => [t.id, t]));
}

export const STAGE_LABEL: Record<Stage, string> = {
  registration: 'Registration',
  pool_draw: 'Pool draw',
  pool_play: 'Pool play',
  standings_review: 'Standings review',
  finals: 'Finals',
  grand_final: 'Grand Final',
  completed: 'Completed',
};

export function resultText(m: Match, teams: Map<string, Team>): string {
  if (m.status !== 'completed' || m.scoreA === null || m.scoreB === null) return '';
  const winnerIsA = m.winnerTeamId === m.teamAId;
  const w = teams.get((winnerIsA ? m.teamAId : m.teamBId)!);
  const hi = Math.max(m.scoreA, m.scoreB);
  const lo = Math.min(m.scoreA, m.scoreB);
  return `${players(w)} won ${hi}–${lo}${m.resultType === 'forfeit' ? ' (forfeit)' : ''}`;
}

export const scoringLabel = (mode: string) => (mode === 'win_by_2' ? 'Win by two (cap 15)' : mode === 'first_to_15' ? 'First to 15' : 'First to 11');
