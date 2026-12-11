// Read-only public projection of the active live tournament. Never includes
// demo data, internal identifiers of organisers, audit history or settings.

import { buildView, teamLabel, type TournamentState } from '../engine';
import { activeTournament, loadState } from './repo';
import { json } from './http';

export function publicProjection(s: TournamentState) {
  const view = buildView(s);
  return {
    tournament: { name: s.name, eventDate: s.eventDate, stage: s.stage, currentRound: s.currentRound, scoringMode: s.scoringMode },
    teams: s.teams.map((t) => ({
      id: t.id,
      number: t.number,
      label: teamLabel(t),
      name: t.name,
      players: t.players.map((p) => p.displayName),
      pool: t.pool,
      withdrawn: t.withdrawnAt !== null,
    })),
    matches: s.matches
      .filter((m) => m.status !== 'void')
      .map((m) => ({
        id: m.id,
        competition: m.competition,
        slot: m.slot,
        pool: m.pool,
        round: m.round,
        teamAId: m.teamAId,
        teamBId: m.teamBId,
        court: m.court,
        status: m.status,
        scoreA: m.scoreA,
        scoreB: m.scoreB,
        winnerTeamId: m.winnerTeamId,
        forfeit: m.resultType === 'forfeit',
      })),
    round: { current: view.round.currentRound, total: view.round.totalRounds, recorded: view.round.recorded, inRound: view.round.matchesInRound },
    courts: view.courts.map((c) => ({ number: c.number, status: c.status, activeMatchId: c.activeMatchId })),
    standings: view.standings.map((p) => ({
      pool: p.pool,
      rows: p.rows.map(({ forfeitWins: _fw, forfeitLosses: _fl, ...r }) => r),
    })),
    standingsFinal: view.standingsConfirmed,
  };
}

/** GET /api/public/snapshot — cheap version check first; full load only when changed. */
export async function publicSnapshot(request: Request, db: D1Database): Promise<Response> {
  const active = await activeTournament(db, 'live');
  if (!active || active.public_visible !== 1) {
    return json({ ok: false, error: { code: 'NOT_PUBLIC', message: 'No public tournament right now.' } }, 404, { 'Cache-Control': 'no-cache' });
  }
  const etag = `"${active.id}.${active.version}"`;
  const headers = { ETag: etag, 'Cache-Control': 'no-cache' };
  if (request.headers.get('If-None-Match') === etag) return new Response(null, { status: 304, headers });
  const state = await loadState(db, active.id);
  if (!state || state.kind !== 'live' || state.archivedAt || !state.publicVisible) {
    return json({ ok: false, error: { code: 'NOT_PUBLIC', message: 'No public tournament right now.' } }, 404);
  }
  return json({ ok: true, version: state.version, snapshot: publicProjection(state) }, 200, { ETag: `"${state.id}.${state.version}"`, 'Cache-Control': 'no-cache' });
}
