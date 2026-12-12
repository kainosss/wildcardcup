// Practice-mode helpers: fictional teams and simulated results. Pure, like the rest of
// the engine. Every step is an ordinary command, so all normal rules and checks apply.
// The server only runs these against a practice ("demo") tournament.

import { apply, type Command, type CommandResult } from './commands';
import { EngineError } from './errors';
import { championshipMatches, currentPlateMatches, frozenCompetitions, isFinalsStage } from './knockout';
import { matchScoreRule, ruleTarget } from './scoring';
import { computePoolStandings } from './standings';
import type { EngineContext, Match, ResultAuditEntry, TournamentEvent, TournamentState } from './types';
import { buildView } from './view';

export const DEMO_ACTIONS = ['teams', 'pools', 'round', 'all-pools', 'championship', 'plate'] as const;
export type DemoAction = (typeof DEMO_ACTIONS)[number];

const FIRST = ['Alex', 'Bailey', 'Casey', 'Drew', 'Ellis', 'Frankie', 'Glen', 'Harper', 'Indy', 'Jules', 'Kit', 'Logan', 'Morgan', 'Noel', 'Oakley', 'Parker'];
const LAST = ['Ashdown', 'Brook', 'Copse', 'Dale', 'Elmfield', 'Fernley', 'Greaves', 'Holt', 'Ivydene', 'Jarrow', 'Kestle', 'Linden', 'Marsh', 'Northway', 'Orme', 'Pike'];

/** 32 fictional, clearly made-up player names (two per team). */
export function demoPlayerNames(): string[] {
  const out: string[] = [];
  for (let i = 0; i < 16; i++) {
    out.push(`${FIRST[i]} ${LAST[i]}`);
    out.push(`${FIRST[(i + 5) % 16]} ${LAST[(i + 11) % 16]}`);
  }
  return out;
}

export interface DemoRun {
  state: TournamentState;
  audit: ResultAuditEntry[];
  events: TournamentEvent[];
  steps: number;
  /** Why the run stopped early, when a step was refused (nothing after it is applied). */
  stoppedBy: { code: string; message: string } | null;
}

const MAX_STEPS = 600;

/** Applies the commands for one practice action until there is nothing left to do. */
export function runDemoAction(input: TournamentState, action: DemoAction, ctx: EngineContext): DemoRun {
  const run: DemoRun = { state: input, audit: [], events: [], steps: 0, stoppedBy: null };
  // "Simulate the current round": finish the round in play, or play the next one if it is done.
  const recorded = input.matches.filter((m) => m.competition === 'pool' && m.round === input.currentRound && m.status === 'completed').length;
  const targetRound = input.currentRound === null || recorded === 8 ? (input.currentRound ?? 0) + 1 : input.currentRound;
  for (; run.steps < MAX_STEPS; run.steps++) {
    const command = nextStep(run.state, action, ctx, targetRound);
    if (!command) break;
    let r: CommandResult;
    try {
      r = apply(run.state, command, ctx);
    } catch (e) {
      if (!(e instanceof EngineError)) throw e;
      // Plate seeding ties: settle them in seeding order, then carry on.
      if (e.code === 'PLATE_SEED_TIES' && command.type === 'GeneratePlate' && !command.tiebreaks) {
        const ties = (e.details?.ties ?? []) as { groupKey: string; teamIds: string[] }[];
        r = apply(run.state, { ...command, tiebreaks: ties.map((t) => ({ groupKey: t.groupKey, orderedTeamIds: t.teamIds })) }, ctx);
      } else {
        run.stoppedBy = { code: e.code, message: e.message };
        break;
      }
    }
    run.state = r.state;
    run.audit.push(...r.audit);
    run.events.push(...r.events);
  }
  return run;
}

function loserScore(ctx: EngineContext): number {
  return ctx.randomInt(10); // 0–9: valid against 11 in both scoring modes
}

function score(state: TournamentState, m: Match, ctx: EngineContext): Command {
  const aWins = ctx.randomInt(2) === 0;
  const l = loserScore(ctx);
  const w = ruleTarget(matchScoreRule(state, m)); // 11, or 15 in the championship
  return { type: 'RecordScore', matchId: m.id, scoreA: aWins ? w : l, scoreB: aWins ? l : w, confirmImpact: true };
}

/** Plays one knockout match (start, then score) from a list, or returns null. */
function playOne(state: TournamentState, list: Match[], ctx: EngineContext): Command | null {
  const live = list.find((m) => m.status === 'in_progress');
  if (live) return score(state, live, ctx);
  const ready = list.find((m) => m.status === 'scheduled' && m.teamAId && m.teamBId && m.court !== null);
  if (ready) return { type: 'StartMatch', matchId: ready.id, override: true };
  // A ready Plate match waiting for a court: put it on any free court.
  const waiting = list.find((m) => m.status === 'scheduled' && m.teamAId && m.teamBId && m.court === null);
  if (waiting) {
    const busy = new Set(state.matches.filter((m) => m.status === 'in_progress').map((m) => m.court));
    const free = [3, 4, 5, 6, 7, 8, 1, 2].find((c) => !busy.has(c));
    if (free) return { type: 'MoveMatch', matchId: waiting.id, court: free };
  }
  return null;
}

function poolStep(state: TournamentState, ctx: EngineContext, lastRound = 7): Command | null {
  if (state.stage !== 'pool_play') return null;
  const round = state.currentRound;
  const inRound = state.matches.filter((m) => m.competition === 'pool' && m.round === round);
  const live = inRound.find((m) => m.status === 'in_progress');
  if (live) return score(state, live, ctx);
  const scheduled = inRound.find((m) => m.status === 'scheduled');
  if (scheduled) return { type: 'StartMatch', matchId: scheduled.id, override: true };
  if ((round ?? 0) >= lastRound) return null;
  return { type: 'StartNextRound' };
}

function settleTies(state: TournamentState): Command | null {
  for (const pool of ['A', 'B'] as const) {
    const g = computePoolStandings(state, pool).unresolvedTies[0];
    if (g) return { type: 'ResolveTie', groupKey: g.groupKey, orderedTeamIds: g.teamIds.slice() };
  }
  return null;
}

/** Finishes pool play and confirms the standings (settling any tie in table order). */
function toFinalsStep(state: TournamentState, ctx: EngineContext): Command | null {
  if (state.stage === 'pool_play') return poolStep(state, ctx);
  if (state.stage === 'standings_review') return settleTies(state) ?? { type: 'ConfirmStandings' };
  if (isFinalsStage(state.stage) && frozenCompetitions(state).championship) return settleTies(state);
  return null;
}

function nextStep(state: TournamentState, action: DemoAction, ctx: EngineContext, targetRound: number): Command | null {
  switch (action) {
    case 'teams': {
      if (state.stage !== 'registration' || state.teams.length >= 16) return null;
      const used = new Set(state.teams.flatMap((t) => t.players.map((p) => p.displayName.toLowerCase())));
      const names = demoPlayerNames().filter((n) => !used.has(n.toLowerCase()));
      if (names.length < 2) return null;
      return { type: 'CreateTeam', player1: names[0]!, player2: names[1]! };
    }
    case 'pools':
      if (state.stage === 'registration' && state.teams.length === 16) return { type: 'GeneratePools' };
      if (state.stage === 'pool_draw') return { type: 'ConfirmPools' };
      return null;
    case 'round':
      return poolStep(state, ctx, targetRound);
    case 'all-pools':
      return poolStep(state, ctx);
    case 'championship': {
      const before = toFinalsStep(state, ctx);
      if (before || !isFinalsStage(state.stage)) return before;
      return playOne(state, championshipMatches(state), ctx);
    }
    case 'plate': {
      const before = toFinalsStep(state, ctx);
      if (before || !isFinalsStage(state.stage)) return before;
      if (state.plateStatus === 'pending') {
        const cands = buildView(state).finals?.plate.candidates ?? [];
        return { type: 'GeneratePlate', entries: Object.fromEntries(cands.map((c) => [c.teamId, 'entered'] as const)) };
      }
      if (state.plateStatus !== 'active' || frozenCompetitions(state).plate) return null;
      return playOne(state, currentPlateMatches(state), ctx);
    }
  }
}
