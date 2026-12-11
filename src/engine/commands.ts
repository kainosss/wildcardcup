// The command processor: every organiser action is a typed command applied to a
// state snapshot. apply() is pure: it returns a new state plus audit and event
// records, or throws an EngineError. The server persists the result atomically.

import { assertNoConflicts, assertValidCourt, activeMatchOnCourt, startBlocker } from './courts';
import { EngineError, fail } from './errors';
import { drawPools, generatePoolFixtures } from './fixtures';
import { checkScore } from './scoring';
import { computePoolStandings, standingsConfirmed, standingsFingerprint, type PoolStandings } from './standings';
import {
  assertNoDuplicatePlayers,
  nameKey,
  nextTeamNumber,
  teamLabel,
  validatePlayerName,
  validateTeamName,
} from './teams';
import {
  FORFEIT_WIN_SCORE,
  POOL_ROUNDS,
  POOLS,
  TEAM_COUNT,
  type CourtManualStatus,
  type EngineContext,
  type Match,
  type ResultAuditEntry,
  type ScoringMode,
  type Stage,
  type Team,
  type TournamentEvent,
  type TournamentState,
} from './types';

export type Command =
  | { type: 'CreateTeam'; player1: string; player2: string; teamName?: string | null }
  | { type: 'UpdateTeam'; teamId: string; player1?: string; player2?: string; teamName?: string | null; confirmLockedEdit?: boolean }
  | { type: 'DeleteTeam'; teamId: string }
  | { type: 'GeneratePools' }
  | { type: 'ReturnToRegistration' }
  | { type: 'ConfirmPools' }
  | { type: 'StartNextRound' }
  | { type: 'StartMatch'; matchId: string }
  | { type: 'MoveMatch'; matchId: string; court: number }
  | { type: 'RecordScore'; matchId: string; scoreA: number; scoreB: number; expectedRevision?: number; reason?: string | null; confirmImpact?: boolean }
  | { type: 'WithdrawTeam'; teamId: string; reason?: string | null; confirmImpact?: boolean }
  | { type: 'ReinstateTeam'; teamId: string; confirmImpact?: boolean }
  | { type: 'ResolveTie'; groupKey: string; orderedTeamIds: string[]; confirmImpact?: boolean }
  | { type: 'ConfirmStandings' }
  | { type: 'SetCourtStatus'; court: number; status: CourtManualStatus; note?: string | null }
  | { type: 'UpdateSettings'; name?: string; eventDate?: string | null; scoringMode?: ScoringMode; publicVisible?: boolean; plateEnabled?: boolean }
  | { type: 'ArchiveTournament'; confirmName: string };

export type CommandType = Command['type'];

export interface CommandResult {
  state: TournamentState;
  audit: ResultAuditEntry[];
  events: TournamentEvent[];
  outcome: Record<string, unknown>;
  /** False when the command was valid but changed nothing (e.g. re-saving an identical score). */
  changed: boolean;
}

const PRE_PLAY: readonly Stage[] = ['registration', 'pool_draw'];
const SCORABLE_POOL_STAGES: readonly Stage[] = ['pool_play', 'standings_review'];

export function apply(input: TournamentState, command: Command, ctx: EngineContext): CommandResult {
  if (input.archivedAt) fail('ARCHIVED', 'This tournament has been archived.');
  const state = structuredClone(input);
  const audit: ResultAuditEntry[] = [];
  const events: TournamentEvent[] = [];
  const r: CommandResult = { state, audit, events, outcome: {}, changed: true };
  const confirmedBefore = standingsConfirmed(input);

  switch (command.type) {
    case 'CreateTeam': {
      requireStage(state, ['registration'], 'Teams can only be added during registration.');
      if (state.teams.length >= TEAM_COUNT) fail('TEAM_LIMIT', `All ${TEAM_COUNT} teams are already registered.`);
      const names: [string, string] = [validatePlayerName(command.player1, 'Player 1'), validatePlayerName(command.player2, 'Player 2')];
      assertNoDuplicatePlayers(state.teams, names);
      const team: Team = {
        id: ctx.newId(),
        number: nextTeamNumber(state.teams),
        name: validateTeamName(command.teamName),
        pool: null,
        poolSlot: null,
        withdrawnAt: null,
        withdrawalReason: null,
        players: [player(ctx, 1, names[0]), player(ctx, 2, names[1])],
      };
      state.teams.push(team);
      events.push({ type: 'team_created', payload: { teamId: team.id, number: team.number } });
      r.outcome = { teamId: team.id, number: team.number };
      break;
    }

    case 'UpdateTeam': {
      const team = findTeam(state, command.teamId);
      const locked = !PRE_PLAY.includes(state.stage);
      const n1 = command.player1 !== undefined ? validatePlayerName(command.player1, 'Player 1') : team.players[0].displayName;
      const n2 = command.player2 !== undefined ? validatePlayerName(command.player2, 'Player 2') : team.players[1].displayName;
      const playersChanged = n1 !== team.players[0].displayName || n2 !== team.players[1].displayName;
      if (locked && playersChanged && !command.confirmLockedEdit) {
        fail('MEMBERSHIP_LOCKED', 'Play has started: player names can only be corrected with explicit confirmation.');
      }
      assertNoDuplicatePlayers(state.teams, [n1, n2], team.id);
      const before = { player1: team.players[0].displayName, player2: team.players[1].displayName, teamName: team.name };
      if (n1 !== team.players[0].displayName) team.players[0] = { ...team.players[0], displayName: n1, nameKey: nameKey(n1) };
      if (n2 !== team.players[1].displayName) team.players[1] = { ...team.players[1], displayName: n2, nameKey: nameKey(n2) };
      if (command.teamName !== undefined) team.name = validateTeamName(command.teamName);
      const after = { player1: n1, player2: n2, teamName: team.name };
      if (JSON.stringify(before) === JSON.stringify(after)) return unchanged(input, { teamId: team.id });
      events.push({ type: locked ? 'team_corrected_after_start' : 'team_updated', payload: { teamId: team.id, before, after } });
      r.outcome = { teamId: team.id };
      break;
    }

    case 'DeleteTeam': {
      if (!PRE_PLAY.includes(state.stage)) fail('MEMBERSHIP_LOCKED', 'Teams cannot be deleted after the pools are confirmed.');
      const team = findTeam(state, command.teamId);
      state.teams = state.teams.filter((t) => t.id !== team.id);
      if (state.stage === 'pool_draw') clearDraw(state, events);
      events.push({ type: 'team_deleted', payload: { teamId: team.id, number: team.number, label: teamLabel(team) } });
      r.outcome = { teamId: team.id };
      break;
    }

    case 'GeneratePools': {
      requireStage(state, ['registration', 'pool_draw'], 'The pool draw is locked once pools are confirmed.');
      if (state.teams.length !== TEAM_COUNT) {
        fail('TEAMS_INCOMPLETE', `Exactly ${TEAM_COUNT} teams are needed; ${state.teams.length} registered.`);
      }
      const draw = drawPools(
        state.teams.map((t) => t.id).sort(),
        ctx.randomInt,
      );
      for (const pool of POOLS) {
        draw[pool].forEach((id, i) => {
          const t = findTeam(state, id);
          t.pool = pool;
          t.poolSlot = i + 1;
        });
      }
      const regenerated = state.stage === 'pool_draw';
      state.stage = 'pool_draw';
      events.push({ type: regenerated ? 'pools_regenerated' : 'pools_generated', payload: { A: draw.A, B: draw.B } });
      r.outcome = { A: draw.A, B: draw.B };
      break;
    }

    case 'ReturnToRegistration': {
      requireStage(state, ['pool_draw'], 'Only an unconfirmed draw can be discarded.');
      clearDraw(state, events);
      break;
    }

    case 'ConfirmPools': {
      requireStage(state, ['pool_draw'], 'Generate the pools before confirming them.');
      const draw = { A: poolOrder(state, 'A'), B: poolOrder(state, 'B') };
      if (draw.A.length !== 8 || draw.B.length !== 8) fail('TEAMS_INCOMPLETE', 'Both pools must contain exactly 8 teams.');
      for (const f of generatePoolFixtures(draw)) {
        state.matches.push({
          id: ctx.newId(),
          competition: 'pool',
          slot: f.slot,
          pool: f.pool,
          round: f.round,
          teamAId: f.teamAId,
          teamBId: f.teamBId,
          court: f.court,
          status: 'scheduled',
          scoreA: null,
          scoreB: null,
          winnerTeamId: null,
          resultType: null,
          revision: 0,
          updatedAt: ctx.now,
        });
      }
      state.stage = 'pool_play';
      state.currentRound = null;
      events.push({ type: 'pools_confirmed', payload: { A: draw.A, B: draw.B, fixtures: state.matches.length } });
      r.outcome = { fixtures: state.matches.filter((m) => m.competition === 'pool').length };
      break;
    }

    case 'StartNextRound': {
      requireStage(state, ['pool_play'], 'Rounds can only be started during pool play.');
      const current = state.currentRound ?? 0;
      if (current >= POOL_ROUNDS) fail('NO_MORE_ROUNDS', `All ${POOL_ROUNDS} rounds have already started.`);
      if (current > 0) {
        const outstanding = poolRoundMatches(state, current).filter((m) => m.status !== 'completed');
        if (outstanding.length > 0) {
          fail('ROUND_INCOMPLETE', `Round ${current} still has ${outstanding.length} result(s) to enter.`, {
            outstandingMatchIds: outstanding.map((m) => m.id),
          });
        }
      }
      const next = current + 1;
      const started: string[] = [];
      const waiting: { matchId: string; reason: string }[] = [];
      for (const m of poolRoundMatches(state, next).sort((a, b) => (a.court ?? 0) - (b.court ?? 0))) {
        if (m.status !== 'scheduled') continue;
        const blocker = startBlocker(state, m);
        if (blocker) waiting.push({ matchId: m.id, reason: blocker.message });
        else {
          m.status = 'in_progress';
          m.updatedAt = ctx.now;
          started.push(m.id);
        }
      }
      state.currentRound = next;
      events.push({ type: 'round_started', payload: { round: next, started, waiting } });
      r.outcome = { round: next, started, waiting };
      break;
    }

    case 'StartMatch': {
      requireStage(state, ['pool_play'], 'Matches can only be started during play.');
      const m = findMatch(state, command.matchId);
      const blocker = startBlocker(state, m);
      if (blocker) fail(blocker.code, blocker.message);
      m.status = 'in_progress';
      m.updatedAt = ctx.now;
      events.push({ type: 'match_started', payload: { matchId: m.id, court: m.court, round: m.round } });
      r.outcome = { matchId: m.id };
      break;
    }

    case 'MoveMatch': {
      assertValidCourt(command.court);
      const m = findMatch(state, command.matchId);
      if (m.status !== 'scheduled' && m.status !== 'in_progress') fail('MATCH_NOT_PLAYABLE', 'Finished matches cannot be moved.');
      if (m.court === command.court) return unchanged(input, { matchId: m.id });
      const from = m.court;
      const target = state.courts.find((c) => c.number === command.court)!;
      let swappedWith: string | null = null;
      if (m.status === 'in_progress') {
        if (activeMatchOnCourt(state.matches, command.court, m.id)) {
          fail('COURT_OCCUPIED', `Court ${command.court} already has a match in progress.`);
        }
        if (target.manualStatus !== 'available') fail('COURT_UNAVAILABLE', `Court ${command.court} is marked ${target.manualStatus}.`);
      }
      // A scheduled match from the same round on the target court swaps over, keeping one match per court per round.
      const other = state.matches.find(
        (x) => x.id !== m.id && x.status === 'scheduled' && x.court === command.court && x.competition === m.competition && x.round === m.round,
      );
      if (other) {
        other.court = from;
        other.updatedAt = ctx.now;
        swappedWith = other.id;
      }
      m.court = command.court;
      m.updatedAt = ctx.now;
      events.push({ type: 'match_moved', payload: { matchId: m.id, from, to: command.court, swappedWith } });
      r.outcome = { matchId: m.id, from, to: command.court, swappedWith };
      break;
    }

    case 'RecordScore': {
      const m = findMatch(state, command.matchId);
      if (m.competition === 'pool') requireStage(state, SCORABLE_POOL_STAGES, 'Pool results cannot be changed at this stage.');
      if (m.status === 'scheduled') fail('MATCH_NOT_PLAYABLE', 'This match has not started yet.');
      if (m.status === 'void') fail('MATCH_NOT_PLAYABLE', 'This match was voided.');
      const check = checkScore(state.scoringMode, command.scoreA, command.scoreB);
      if (!check.ok) fail('INVALID_SCORE', check.reason);
      const same = m.status === 'completed' && m.scoreA === command.scoreA && m.scoreB === command.scoreB && m.resultType === 'played';
      if (same) return unchanged(input, { matchId: m.id, revision: m.revision, alreadyRecorded: true });
      if (command.expectedRevision !== undefined && command.expectedRevision !== m.revision) {
        fail('STALE_MATCH', 'This result was changed on another device. Review the current score before saving.', {
          matchId: m.id,
          revision: m.revision,
          scoreA: m.scoreA,
          scoreB: m.scoreB,
        });
      }
      const correcting = m.status === 'completed';
      audit.push({
        matchId: m.id,
        action: correcting ? 'corrected' : 'entered',
        oldA: m.scoreA,
        oldB: m.scoreB,
        newA: command.scoreA,
        newB: command.scoreB,
        reason: cleanReason(command.reason),
      });
      m.scoreA = command.scoreA;
      m.scoreB = command.scoreB;
      m.winnerTeamId = check.winner === 'A' ? m.teamAId : m.teamBId;
      m.resultType = 'played';
      m.status = 'completed';
      m.revision++;
      m.updatedAt = ctx.now;
      r.outcome = { matchId: m.id, winnerTeamId: m.winnerTeamId, revision: m.revision, corrected: correcting };
      break;
    }

    case 'WithdrawTeam': {
      requireStage(state, SCORABLE_POOL_STAGES, 'Withdrawals are handled during pool play or standings review.');
      const team = findTeam(state, command.teamId);
      if (team.withdrawnAt) fail('INVALID_STAGE', `${teamLabel(team)} has already withdrawn.`);
      team.withdrawnAt = ctx.now;
      team.withdrawalReason = cleanReason(command.reason);
      const forfeited: string[] = [];
      for (const m of state.matches) {
        if (m.competition !== 'pool' || (m.teamAId !== team.id && m.teamBId !== team.id)) continue;
        if (m.status === 'completed' || m.status === 'void') continue;
        const opponentIsA = m.teamBId === team.id;
        m.scoreA = opponentIsA ? FORFEIT_WIN_SCORE : 0;
        m.scoreB = opponentIsA ? 0 : FORFEIT_WIN_SCORE;
        m.winnerTeamId = opponentIsA ? m.teamAId : m.teamBId;
        m.resultType = 'forfeit';
        m.status = 'completed';
        m.revision++;
        m.updatedAt = ctx.now;
        audit.push({ matchId: m.id, action: 'forfeited', oldA: null, oldB: null, newA: m.scoreA, newB: m.scoreB, reason: `${teamLabel(team)} withdrew` });
        forfeited.push(m.id);
      }
      events.push({ type: 'team_withdrawn', payload: { teamId: team.id, reason: team.withdrawalReason, forfeited } });
      r.outcome = { teamId: team.id, forfeited };
      break;
    }

    case 'ReinstateTeam': {
      requireStage(state, SCORABLE_POOL_STAGES, 'Withdrawals can only be undone during pool play or standings review.');
      const team = findTeam(state, command.teamId);
      if (!team.withdrawnAt) fail('INVALID_STAGE', `${teamLabel(team)} has not withdrawn.`);
      team.withdrawnAt = null;
      team.withdrawalReason = null;
      const restored: string[] = [];
      // Revert only forfeits this team conceded; results actually played are untouched.
      for (const m of state.matches) {
        if (m.competition !== 'pool' || m.resultType !== 'forfeit') continue;
        if (m.teamAId !== team.id && m.teamBId !== team.id) continue;
        if (m.winnerTeamId === team.id) continue;
        audit.push({ matchId: m.id, action: 'forfeit_reverted', oldA: m.scoreA, oldB: m.scoreB, newA: null, newB: null, reason: `${teamLabel(team)} reinstated` });
        m.scoreA = null;
        m.scoreB = null;
        m.winnerTeamId = null;
        m.resultType = null;
        m.status = 'scheduled';
        m.revision++;
        m.updatedAt = ctx.now;
        restored.push(m.id);
      }
      // Matches in rounds already under way go straight back into play where courts and teams are free.
      for (const id of restored) {
        const m = findMatch(state, id);
        if (m.round <= (state.currentRound ?? 0) && !startBlocker(state, m)) m.status = 'in_progress';
      }
      if (restored.length > 0 && state.stage === 'standings_review') {
        state.stage = 'pool_play';
        events.push({ type: 'stage_reverted', payload: { to: 'pool_play', because: 'team_reinstated' } });
      }
      events.push({ type: 'team_reinstated', payload: { teamId: team.id, restored } });
      r.outcome = { teamId: team.id, restored };
      break;
    }

    case 'ResolveTie': {
      requireStage(state, SCORABLE_POOL_STAGES, 'Ties are resolved during pool play or standings review.');
      const group = POOLS.flatMap((p) => computePoolStandings(input, p).tieGroups).find((g) => g.groupKey === command.groupKey);
      if (!group) fail('NOT_FOUND', 'That tie no longer exists. The standings may have changed.');
      const ids = group.teamIds;
      const ordered = command.orderedTeamIds;
      if (!Array.isArray(ordered) || ordered.length !== ids.length || new Set(ordered).size !== ids.length || !ordered.every((id) => ids.includes(id))) {
        fail('INVALID_INPUT', 'The order must list each tied team exactly once.');
      }
      state.tiebreaks = state.tiebreaks.filter((t) => t.groupKey !== command.groupKey);
      state.tiebreaks.push({ context: group.context, groupKey: command.groupKey, orderedTeamIds: ordered.slice(), createdAt: ctx.now });
      events.push({ type: 'tie_resolved', payload: { groupKey: command.groupKey, orderedTeamIds: ordered } });
      r.outcome = { groupKey: command.groupKey };
      break;
    }

    case 'ConfirmStandings': {
      requireStage(state, ['standings_review'], 'Standings can be confirmed once all pool matches are complete.');
      const incomplete = state.matches.filter((m) => m.competition === 'pool' && m.status !== 'completed');
      if (incomplete.length > 0) fail('POOL_PLAY_INCOMPLETE', `${incomplete.length} pool result(s) still missing.`);
      const tables = POOLS.map((p) => computePoolStandings(state, p));
      const ties = tables.flatMap((t) => t.unresolvedTies.filter((g) => g.requiresResolution));
      if (ties.length > 0) fail('UNRESOLVED_TIES', 'Resolve the remaining ties before confirming.', { ties });
      for (const t of tables) {
        if (t.rows.filter((row) => row.qualifies).length < 2) {
          fail('INVALID_STAGE', `Pool ${t.pool} does not have two eligible qualifiers.`);
        }
      }
      state.standingsConfirmedHash = standingsFingerprint(state);
      const qualifiers = Object.fromEntries(tables.map((t) => [t.pool, t.rows.filter((row) => row.qualifies).map((row) => row.teamId)]));
      events.push({ type: 'standings_confirmed', payload: { qualifiers } });
      r.outcome = { qualifiers };
      break;
    }

    case 'SetCourtStatus': {
      assertValidCourt(command.court);
      if (!['available', 'social', 'unavailable'].includes(command.status)) fail('INVALID_INPUT', 'Unknown court status.');
      const court = state.courts.find((c) => c.number === command.court)!;
      if (command.status !== 'available' && activeMatchOnCourt(state.matches, court.number)) {
        fail('COURT_OCCUPIED', `Court ${court.number} has a match in progress. Move or finish it first.`);
      }
      const note = command.note === undefined ? court.note : cleanReason(command.note);
      if (court.manualStatus === command.status && court.note === note) return unchanged(input, { court: court.number });
      events.push({ type: 'court_status', payload: { court: court.number, from: court.manualStatus, to: command.status } });
      court.manualStatus = command.status;
      court.note = note;
      r.outcome = { court: court.number, status: command.status };
      break;
    }

    case 'UpdateSettings': {
      const changes: Record<string, unknown> = {};
      if (command.name !== undefined) {
        const name = typeof command.name === 'string' ? command.name.replace(/\s+/g, ' ').trim() : '';
        if (name.length < 1 || name.length > 60) fail('INVALID_INPUT', 'Tournament name must be 1–60 characters.');
        state.name = changes.name = name;
      }
      if (command.eventDate !== undefined) {
        if (command.eventDate !== null && !isIsoDate(command.eventDate)) fail('INVALID_INPUT', 'Date must be YYYY-MM-DD.');
        state.eventDate = changes.eventDate = command.eventDate;
      }
      if (command.scoringMode !== undefined && command.scoringMode !== state.scoringMode) {
        if (!PRE_PLAY.includes(state.stage)) fail('SCORING_LOCKED', 'The scoring format is locked once pool play begins.');
        if (command.scoringMode !== 'first_to_11' && command.scoringMode !== 'win_by_2') fail('INVALID_INPUT', 'Unknown scoring mode.');
        state.scoringMode = changes.scoringMode = command.scoringMode;
      }
      if (command.publicVisible !== undefined) state.publicVisible = changes.publicVisible = Boolean(command.publicVisible);
      if (command.plateEnabled !== undefined) state.plateEnabled = changes.plateEnabled = Boolean(command.plateEnabled);
      if (JSON.stringify(settingsOf(state)) === JSON.stringify(settingsOf(input))) return unchanged(input, {});
      events.push({ type: 'settings_updated', payload: changes });
      r.outcome = changes;
      break;
    }

    case 'ArchiveTournament': {
      if (typeof command.confirmName !== 'string' || command.confirmName.trim() !== state.name) {
        fail('CONFIRMATION_MISMATCH', `Type the tournament name exactly ("${state.name}") to confirm.`);
      }
      state.archivedAt = ctx.now;
      events.push({ type: 'tournament_archived', payload: {} });
      break;
    }

    default: {
      const unknown: never = command;
      fail('INVALID_INPUT', `Unknown command ${(unknown as { type?: string }).type}`);
    }
  }

  afterCommand(input, state, command, events, confirmedBefore);
  assertNoConflicts(state.matches);
  return r;
}

/**
 * Cross-cutting rules applied after every command:
 *  - pool play ends automatically when the 56th result is in;
 *  - a change that alters confirmed standings needs explicit confirmation and
 *    then clears the confirmation; one that leaves the order intact keeps it.
 */
function afterCommand(input: TournamentState, state: TournamentState, command: Command, events: TournamentEvent[], confirmedBefore: boolean) {
  if (state.stage === 'pool_play') {
    const pool = state.matches.filter((m) => m.competition === 'pool');
    if (pool.length > 0 && pool.every((m) => m.status === 'completed')) {
      state.stage = 'standings_review';
      events.push({ type: 'pool_play_completed', payload: {} });
    }
  }

  if (confirmedBefore && standingsFingerprint(state) !== input.standingsConfirmedHash) {
    const impact = standingsImpact(input, state);
    if (impact.orderChanged || impact.newUnresolvedTies > 0 || state.stage !== 'standings_review') {
      const confirmed = 'confirmImpact' in command && command.confirmImpact === true;
      if (!confirmed) {
        throw new EngineError(
          'IMPACT_CONFIRMATION_REQUIRED',
          'This change alters the confirmed final standings. Confirm to continue; the standings will need to be confirmed again.',
          { impact },
        );
      }
      state.standingsConfirmedHash = null;
      events.push({ type: 'standings_unconfirmed', payload: { impact } });
    } else {
      state.standingsConfirmedHash = standingsFingerprint(state);
      events.push({ type: 'standings_reconfirmed', payload: { reason: 'order unchanged' } });
    }
  }
}

export interface StandingsImpact {
  orderChanged: boolean;
  newUnresolvedTies: number;
  pools: { pool: string; before: string[]; after: string[]; qualifiersBefore: string[]; qualifiersAfter: string[] }[];
}

export function standingsImpact(before: TournamentState, after: TournamentState): StandingsImpact {
  const pools = POOLS.map((p) => {
    const b = computePoolStandings(before, p);
    const a = computePoolStandings(after, p);
    return {
      pool: p,
      before: b.rows.map((row) => `${row.positionLabel}:${row.teamId}`),
      after: a.rows.map((row) => `${row.positionLabel}:${row.teamId}`),
      qualifiersBefore: qual(b),
      qualifiersAfter: qual(a),
      ties: a.unresolvedTies.filter((g) => g.requiresResolution).length,
    };
  });
  return {
    orderChanged: pools.some((p) => p.before.join() !== p.after.join()),
    newUnresolvedTies: pools.reduce((n, p) => n + p.ties, 0),
    pools: pools.map(({ ties: _ties, ...rest }) => rest),
  };
}

const qual = (s: PoolStandings) => s.rows.filter((r) => r.qualifies).map((r) => r.teamId);

// ---------------------------------------------------------------- helpers

function unchanged(input: TournamentState, outcome: Record<string, unknown>): CommandResult {
  return { state: input, audit: [], events: [], outcome: { ...outcome, unchanged: true }, changed: false };
}

function requireStage(state: TournamentState, allowed: readonly Stage[], message: string) {
  if (!allowed.includes(state.stage)) fail('INVALID_STAGE', message, { stage: state.stage });
}

function findTeam(state: TournamentState, id: unknown): Team {
  const t = state.teams.find((t) => t.id === id);
  if (!t) fail('NOT_FOUND', 'Team not found.');
  return t;
}

function findMatch(state: TournamentState, id: unknown): Match {
  const m = state.matches.find((m) => m.id === id);
  if (!m) fail('NOT_FOUND', 'Match not found.');
  return m;
}

function player(ctx: EngineContext, slot: 1 | 2, name: string) {
  return { id: ctx.newId(), slot, displayName: name, nameKey: nameKey(name) };
}

function clearDraw(state: TournamentState, events: TournamentEvent[]) {
  for (const t of state.teams) {
    t.pool = null;
    t.poolSlot = null;
  }
  state.stage = 'registration';
  events.push({ type: 'draw_discarded', payload: {} });
}

function poolOrder(state: TournamentState, pool: 'A' | 'B'): string[] {
  return state.teams
    .filter((t) => t.pool === pool)
    .sort((a, b) => (a.poolSlot ?? 0) - (b.poolSlot ?? 0))
    .map((t) => t.id);
}

function poolRoundMatches(state: TournamentState, round: number): Match[] {
  return state.matches.filter((m) => m.competition === 'pool' && m.round === round);
}

function cleanReason(raw: unknown): string | null {
  if (typeof raw !== 'string') return null;
  const s = raw.replace(/\s+/g, ' ').trim().slice(0, 200);
  return s.length ? s : null;
}

function isIsoDate(s: unknown): s is string {
  return typeof s === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(s) && !Number.isNaN(Date.parse(`${s}T00:00:00Z`));
}

function settingsOf(s: TournamentState) {
  return [s.name, s.eventDate, s.scoringMode, s.publicVisible, s.plateEnabled];
}
