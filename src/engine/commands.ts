// The command processor: every organiser action is a typed command applied to a
// state snapshot. apply() is pure: it returns a new state plus audit and event
// records, or throws an EngineError. The server persists the result atomically.

import { assertNoConflicts, assertValidCourt, activeMatchOnCourt, startBlocker } from './courts';
import { EngineError, fail } from './errors';
import { drawPools, generatePoolFixtures } from './fixtures';
import {
  allocatePlateCourts,
  buildPlate,
  championshipFixtures,
  checkPlateStructure,
  currentPlateMatches,
  frozenCompetitions,
  GF_PAUSE_NOTE,
  grandFinalReadiness,
  isFinalsStage,
  isReady,
  newMatch,
  plateEligible,
  plateEntrants,
  plateSeeding,
  PLATE_MIN_ENTRANTS,
  reconcileKnockouts,
  SLOT,
  updateFinalsStage,
  voidPlate,
  type BracketChange,
} from './knockout';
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
  type PlateChoice,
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
  | { type: 'StartMatch'; matchId: string; override?: boolean; pauseSocial?: boolean }
  | { type: 'StartSemiFinals' }
  | { type: 'StartReadyPlateMatches'; override?: boolean }
  | { type: 'GeneratePlate'; entries: Record<string, PlateChoice>; tiebreaks?: { groupKey: string; orderedTeamIds: string[] }[]; confirmImpact?: boolean }
  | { type: 'SkipPlate' }
  | { type: 'ClosePlate' }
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
const FINALS: readonly Stage[] = ['finals', 'grand_final', 'completed'];
/** Pool results stay correctable for the rest of the event, through the protected impact workflow. */
const POOL_CORRECTION_STAGES: readonly Stage[] = [...SCORABLE_POOL_STAGES, ...FINALS];
const KNOCKOUT_PLAY_STAGES: readonly Stage[] = ['finals', 'grand_final'];
const PLATE_CHOICES: readonly PlateChoice[] = ['entered', 'social', 'withdrawn'];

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
      const m = findMatch(state, command.matchId);
      if (m.competition === 'pool') requireStage(state, ['pool_play'], 'Pool matches can only be started during pool play.');
      else requireStage(state, KNOCKOUT_PLAY_STAGES, 'This match cannot be started now.');
      const paused: number[] = [];
      if (m.competition !== 'pool') {
        assertNotFrozen(state, m);
        if (m.slot === SLOT.FINAL) {
          const ready = grandFinalReadiness(state);
          const problems: string[] = [];
          if (!ready.bronzeDone) problems.push('the Bronze playoff has not finished');
          if (ready.inProgress.length > 0) problems.push(`${ready.inProgress.length} other match(es) are still being played`);
          if (problems.length > 0 && !command.override) {
            fail('GF_NOT_READY', `Before the Grand Final: ${problems.join(' and ')}.`, { readiness: ready });
          }
          if (command.pauseSocial) {
            for (const c of state.courts) {
              if (c.manualStatus !== 'social') continue;
              c.manualStatus = 'unavailable';
              c.note = GF_PAUSE_NOTE;
              paused.push(c.number);
            }
          }
        } else if (state.stage === 'grand_final' && !command.override) {
          fail('GRAND_FINAL_IN_PROGRESS', 'The Grand Final is being played. Start this match anyway?');
        }
      }
      const blocker = startBlocker(state, m);
      if (blocker) fail(blocker.code, blocker.message);
      m.status = 'in_progress';
      m.updatedAt = ctx.now;
      events.push({ type: 'match_started', payload: { matchId: m.id, court: m.court, round: m.round, override: !!command.override, paused } });
      r.outcome = { matchId: m.id, paused };
      break;
    }

    case 'StartSemiFinals': {
      requireStage(state, ['finals'], 'The semi-finals can be started once the standings are confirmed.');
      if (frozenCompetitions(state).championship) fail('AWAITING_TIE', 'Resolve the standings tie that decides the qualifiers first.');
      const semis = [SLOT.SF1, SLOT.SF2].map((slot) => state.matches.find((m) => m.slot === slot)!);
      const started: string[] = [];
      const waiting: { matchId: string; reason: string }[] = [];
      for (const m of semis) {
        if (m.status !== 'scheduled') continue;
        const blocker = startBlocker(state, m);
        if (blocker) waiting.push({ matchId: m.id, reason: blocker.message });
        else {
          m.status = 'in_progress';
          m.updatedAt = ctx.now;
          started.push(m.id);
        }
      }
      if (started.length === 0) {
        if (waiting.length > 0) fail('COURT_UNAVAILABLE', waiting.map((w) => w.reason).join(' '), { waiting });
        fail('NOTHING_TO_START', 'Both semi-finals have already started.');
      }
      events.push({ type: 'semi_finals_started', payload: { started, waiting } });
      r.outcome = { started, waiting };
      break;
    }

    case 'StartReadyPlateMatches': {
      requireStage(state, KNOCKOUT_PLAY_STAGES, 'Plate matches can be started during the finals.');
      if (state.plateStatus !== 'active') fail('INVALID_STAGE', 'The Wildcard Plate has not been generated.');
      if (frozenCompetitions(state).plate) fail('AWAITING_TIE', 'Resolve the Plate seeding tie first.');
      if (state.stage === 'grand_final' && !command.override) {
        fail('GRAND_FINAL_IN_PROGRESS', 'The Grand Final is being played. Start Plate matches anyway?');
      }
      const started: string[] = [];
      for (const m of currentPlateMatches(state)) {
        if (!isReady(m) || startBlocker(state, m)) continue;
        m.status = 'in_progress';
        m.updatedAt = ctx.now;
        started.push(m.id);
      }
      if (started.length === 0) fail('NOTHING_TO_START', 'No Plate match is ready on a free court.');
      events.push({ type: 'plate_matches_started', payload: { started, override: !!command.override } });
      r.outcome = { started };
      break;
    }

    case 'GeneratePlate': {
      requireStage(state, ['finals', 'grand_final'], 'The Wildcard Plate is set up after the standings are confirmed.');
      if (state.plateStatus === 'closed') fail('INVALID_STAGE', 'The Wildcard Plate has been closed.');
      if (state.plateStatus === 'active' && plateHasStarted(state)) {
        fail('PLATE_STARTED', 'Plate matches have already been played, so the entrants can no longer change.');
      }
      const entries = command.entries;
      if (!entries || typeof entries !== 'object' || Array.isArray(entries)) fail('INVALID_INPUT', 'Plate choices are missing.');
      const eligible = plateEligible(state);
      const ids = new Set(eligible.map((row) => row.teamId));
      for (const [id, choice] of Object.entries(entries)) {
        if (!ids.has(id)) fail('INVALID_INPUT', 'Only eliminated teams that have not withdrawn can enter the Plate.', { teamId: id });
        if (!PLATE_CHOICES.includes(choice)) fail('INVALID_INPUT', 'Unknown Plate choice.');
      }
      state.plateEntries = eligible
        .map((row) => ({ teamId: row.teamId, choice: entries[row.teamId] ?? ('social' as const) }))
        .sort((a, b) => (a.teamId < b.teamId ? -1 : 1));
      for (const tb of command.tiebreaks ?? []) {
        if (!tb || typeof tb.groupKey !== 'string' || !tb.groupKey.startsWith('plate|') || !Array.isArray(tb.orderedTeamIds)) {
          fail('INVALID_INPUT', 'Invalid seeding order.');
        }
        state.tiebreaks = state.tiebreaks.filter((t) => t.groupKey !== tb.groupKey);
        state.tiebreaks.push({ context: 'plate', groupKey: tb.groupKey, orderedTeamIds: tb.orderedTeamIds.slice(), createdAt: ctx.now });
      }
      const entrants = plateEntrants(state);
      if (entrants.length < PLATE_MIN_ENTRANTS) {
        if (state.plateStatus === 'active') voidPlate(state, ctx, audit, 'Wildcard Plate skipped');
        state.plateStatus = 'skipped';
        events.push({ type: 'plate_skipped', payload: { reason: 'not_enough_entrants', entrants: entrants.length } });
        r.outcome = { entrants: entrants.length, skipped: true };
        break;
      }
      const seeding = plateSeeding(state, entrants);
      const ties = seeding.ties.filter((t) => t.requiresResolution);
      if (ties.length > 0) fail('PLATE_SEED_TIES', 'Some entrants are level on every seeding measure. Put them in order first.', { ties });
      const regenerated = state.plateStatus === 'active';
      const n = buildPlate(state, ctx, audit, 'Wildcard Plate regenerated');
      state.plateStatus = 'active';
      const plate = currentPlateMatches(state);
      events.push({ type: regenerated ? 'plate_regenerated' : 'plate_generated', payload: { entrants: n, matches: plate.length, seeds: seeding.order.map((row) => row.teamId) } });
      r.outcome = { entrants: n, matches: plate.length, byes: plate.length > 0 ? bracketByes(n) : 0 };
      break;
    }

    case 'SkipPlate': {
      requireStage(state, ['finals', 'grand_final'], 'The Wildcard Plate is decided after the standings are confirmed.');
      if (state.plateStatus === 'skipped') return unchanged(input, {});
      if (state.plateStatus === 'closed') fail('INVALID_STAGE', 'The Wildcard Plate has already been closed.');
      if (state.plateStatus === 'active' && plateHasStarted(state)) {
        fail('PLATE_STARTED', 'Plate matches have already been played. Close the Plate instead.');
      }
      if (state.plateStatus === 'active') voidPlate(state, ctx, audit, 'Wildcard Plate skipped');
      state.plateStatus = 'skipped';
      events.push({ type: 'plate_skipped', payload: { reason: 'organiser' } });
      break;
    }

    case 'ClosePlate': {
      requireStage(state, ['finals', 'grand_final'], 'The Wildcard Plate can be closed during the finals.');
      if (state.plateStatus !== 'active') fail('INVALID_STAGE', 'The Wildcard Plate is not running.');
      const plate = currentPlateMatches(state);
      if (plate.some((m) => m.status === 'in_progress')) fail('MATCH_IN_PROGRESS', 'Finish or move the Plate matches being played first.');
      const voided: string[] = [];
      for (const m of plate) {
        if (m.status !== 'scheduled') continue;
        m.status = 'void';
        m.court = null;
        m.revision++;
        m.updatedAt = ctx.now;
        voided.push(m.id);
      }
      state.plateStatus = 'closed';
      events.push({ type: 'plate_closed', payload: { voided } });
      r.outcome = { voided };
      break;
    }

    case 'MoveMatch': {
      assertValidCourt(command.court);
      const m = findMatch(state, command.matchId);
      if (m.status !== 'scheduled' && m.status !== 'in_progress') fail('MATCH_NOT_PLAYABLE', 'Finished matches cannot be moved.');
      if (m.court === command.court) return unchanged(input, { matchId: m.id });
      const from = m.court;
      const target = state.courts.find((c) => c.number === command.court)!;
      if (m.competition !== 'pool' && target.manualStatus !== 'available') {
        fail('COURT_UNAVAILABLE', `Court ${command.court} is marked ${target.manualStatus}.`);
      }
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
      if (m.competition === 'pool') requireStage(state, POOL_CORRECTION_STAGES, 'Pool results cannot be changed at this stage.');
      else {
        requireStage(state, FINALS, 'Finals results cannot be entered at this stage.');
        if (!m.teamAId || !m.teamBId) fail('MATCH_NOT_PLAYABLE', 'Both teams must be known before a score is entered.');
        if (m.status === 'completed' && m.resultType === 'forfeit') {
          fail('MATCH_NOT_PLAYABLE', 'This was a walkover after a withdrawal. Reinstate the team to play the match instead.');
        }
      }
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
      requireStage(state, [...SCORABLE_POOL_STAGES, 'finals', 'grand_final'], 'Withdrawals are handled during play.');
      const team = findTeam(state, command.teamId);
      if (team.withdrawnAt) fail('INVALID_STAGE', `${teamLabel(team)} has already withdrawn.`);
      team.withdrawnAt = ctx.now;
      team.withdrawalReason = cleanReason(command.reason);
      // In the finals a withdrawal keeps the pool standing earned; opponents get walkovers (see reconcileKnockouts).
      if (isFinalsStage(state.stage)) team.withdrawnInFinals = true;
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
      requireStage(state, [...SCORABLE_POOL_STAGES, ...FINALS], 'Withdrawals can only be undone during play.');
      const team = findTeam(state, command.teamId);
      if (!team.withdrawnAt) fail('INVALID_STAGE', `${teamLabel(team)} has not withdrawn.`);
      if (isFinalsStage(state.stage)) {
        if (!team.withdrawnInFinals) {
          fail('INVALID_STAGE', `${teamLabel(team)} withdrew during pool play. That cannot be undone once the finals are set, because their forfeits decided the standings.`);
        }
        team.withdrawnAt = null;
        team.withdrawalReason = null;
        team.withdrawnInFinals = false;
        events.push({ type: 'team_reinstated', payload: { teamId: team.id, restored: [] } });
        r.outcome = { teamId: team.id, restored: [] };
        break;
      }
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
      requireStage(state, [...SCORABLE_POOL_STAGES, ...FINALS], 'Ties are resolved once matches have been played.');
      const plateTies = isFinalsStage(state.stage) && state.plateStatus === 'active' ? plateSeeding(input, plateEntrants(input)).ties : [];
      const group = [...POOLS.flatMap((p) => computePoolStandings(input, p).tieGroups), ...plateTies].find((g) => g.groupKey === command.groupKey);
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
      const qualifiers = Object.fromEntries(tables.map((t) => [t.pool, t.rows.filter((row) => row.qualifies).slice(0, 2).map((row) => row.teamId)]));
      events.push({ type: 'standings_confirmed', payload: { qualifiers } });
      // The championship is generated straight away: semi-finals on courts 1 and 2, then the Bronze and the Grand Final.
      if (!state.matches.some((m) => m.competition === 'championship')) {
        for (const f of championshipFixtures()) state.matches.push(newMatch(ctx, f));
      }
      state.stage = 'finals';
      const eligible = plateEligible(state).length;
      state.plateStatus = state.plateEnabled && eligible >= PLATE_MIN_ENTRANTS ? 'pending' : 'skipped';
      events.push({ type: 'finals_generated', payload: { qualifiers, plateEligible: eligible, plateStatus: state.plateStatus } });
      r.outcome = { qualifiers, plateEligible: eligible, plateStatus: state.plateStatus };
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
      if (command.plateEnabled !== undefined && Boolean(command.plateEnabled) !== state.plateEnabled) {
        if (isFinalsStage(state.stage)) fail('PLATE_LOCKED', 'The finals have started. Skip or close the Wildcard Plate from the Finals tab instead.');
        state.plateEnabled = changes.plateEnabled = Boolean(command.plateEnabled);
      }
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

  const bracket = afterCommand(input, state, command, ctx, audit, events, confirmedBefore);
  if (bracket.length > 0) r.outcome = { ...r.outcome, bracket };
  // Same order as the database returns them (round, then slot), so a reload is identical.
  state.matches.sort((x, y) => x.round - y.round || (x.slot < y.slot ? -1 : x.slot > y.slot ? 1 : 0));
  assertNoConflicts(state.matches);
  return r;
}

/**
 * Cross-cutting rules applied after every command:
 *  - pool play ends automatically when the 56th result is in;
 *  - a change that alters confirmed standings needs explicit confirmation and
 *    then clears the confirmation; one that leaves the order intact keeps it.
 */
function afterCommand(
  input: TournamentState,
  state: TournamentState,
  command: Command,
  ctx: EngineContext,
  audit: ResultAuditEntry[],
  events: TournamentEvent[],
  confirmedBefore: boolean,
): BracketChange[] {
  if (isFinalsStage(state.stage)) return afterFinalsCommand(input, state, command, ctx, audit, events);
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
  return [];
}

/**
 * After any command in the finals: keep both brackets in line with the results.
 * Routine changes (filling a slot, a walkover) are applied directly. Anything that
 * would replace a team, discard a played result or restart a match — or put a
 * bracket on hold for a new tie — is refused until the organiser has seen the
 * impact and confirmed it.
 */
function afterFinalsCommand(
  input: TournamentState,
  state: TournamentState,
  command: Command,
  ctx: EngineContext,
  audit: ResultAuditEntry[],
  events: TournamentEvent[],
): BracketChange[] {
  const changes = [...checkPlateStructure(state, ctx, audit, events), ...reconcileKnockouts(state, ctx, audit)];
  allocatePlateCourts(state);

  const poolTies = POOLS.flatMap((p) => computePoolStandings(state, p).unresolvedTies.filter((g) => g.requiresResolution));
  state.standingsConfirmedHash = poolTies.length > 0 ? null : standingsFingerprint(state);

  const wasFrozen = isFinalsStage(input.stage) ? frozenCompetitions(input) : { championship: false, plate: false };
  const frozen = frozenCompetitions(state);
  const newlyFrozen = (frozen.championship && !wasFrozen.championship) || (frozen.plate && !wasFrozen.plate);
  const consequential = changes.filter((c) => c.consequential);
  if (consequential.length > 0 || newlyFrozen) {
    const confirmed = 'confirmImpact' in command && command.confirmImpact === true;
    if (!confirmed) {
      throw new EngineError(
        'IMPACT_CONFIRMATION_REQUIRED',
        newlyFrozen && consequential.length === 0
          ? 'This change creates a tie that decides a finals place. The bracket will wait until you resolve it.'
          : 'This change alters the finals bracket. Review the changes below and confirm to apply them.',
        { impact: { ...standingsImpact(input, state), bracket: consequential, frozen } },
      );
    }
  }
  if (changes.length > 0) events.push({ type: 'bracket_updated', payload: { changes } });
  updateFinalsStage(state, events);
  return changes;
}

function assertNotFrozen(state: TournamentState, m: Match) {
  const frozen = frozenCompetitions(state);
  if ((m.competition === 'championship' && frozen.championship) || (m.competition === 'plate' && frozen.plate)) {
    fail('AWAITING_TIE', 'A tie that decides a place in this bracket must be resolved first.');
  }
}

/** A Plate counts as started once any match has begun or been played (walkovers do not count). */
function plateHasStarted(state: TournamentState): boolean {
  return currentPlateMatches(state).some((m) => m.status === 'in_progress' || (m.status === 'completed' && m.resultType === 'played'));
}

function bracketByes(n: number): number {
  let size = 1;
  while (size < n) size *= 2;
  return size - n;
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
