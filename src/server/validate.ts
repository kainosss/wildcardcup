// Structural validation of command payloads at the API boundary. The engine
// re-validates meaning (stage, scores, duplicates); this rejects malformed input early.

import type { Command } from '../engine';
import { HttpError } from './http';

type FieldType = 'string' | 'number' | 'boolean' | 'string|null' | 'string[]' | 'choices' | 'tiebreaks';
type Spec = Record<string, { type: FieldType; optional?: boolean }>;

const req = (type: FieldType) => ({ type });
const opt = (type: FieldType) => ({ type, optional: true });

const SPECS: Record<Command['type'], Spec> = {
  CreateTeam: { player1: req('string'), player2: req('string'), teamName: opt('string|null') },
  UpdateTeam: { teamId: req('string'), player1: opt('string'), player2: opt('string'), teamName: opt('string|null'), confirmLockedEdit: opt('boolean') },
  DeleteTeam: { teamId: req('string') },
  GeneratePools: {},
  ReturnToRegistration: {},
  ConfirmPools: {},
  StartNextRound: {},
  StartMatch: { matchId: req('string'), override: opt('boolean'), pauseSocial: opt('boolean') },
  StartSemiFinals: {},
  StartReadyPlateMatches: { override: opt('boolean') },
  GeneratePlate: { entries: req('choices'), tiebreaks: opt('tiebreaks'), confirmImpact: opt('boolean') },
  SkipPlate: {},
  ClosePlate: {},
  MoveMatch: { matchId: req('string'), court: req('number') },
  RecordScore: {
    matchId: req('string'),
    scoreA: req('number'),
    scoreB: req('number'),
    expectedRevision: opt('number'),
    reason: opt('string|null'),
    confirmImpact: opt('boolean'),
  },
  WithdrawTeam: { teamId: req('string'), reason: opt('string|null'), confirmImpact: opt('boolean') },
  ReinstateTeam: { teamId: req('string'), confirmImpact: opt('boolean') },
  ResolveTie: { groupKey: req('string'), orderedTeamIds: req('string[]'), confirmImpact: opt('boolean') },
  ConfirmStandings: {},
  SetCourtStatus: { court: req('number'), status: req('string'), note: opt('string|null') },
  UpdateSettings: {
    name: opt('string'),
    eventDate: opt('string|null'),
    scoringMode: opt('string'),
    publicVisible: opt('boolean'),
    plateEnabled: opt('boolean'),
  },
  ArchiveTournament: { confirmName: req('string') },
};

function matches(type: FieldType, v: unknown): boolean {
  switch (type) {
    case 'string':
      return typeof v === 'string' && v.length <= 500;
    case 'number':
      return typeof v === 'number' && Number.isFinite(v);
    case 'boolean':
      return typeof v === 'boolean';
    case 'string|null':
      return v === null || (typeof v === 'string' && v.length <= 500);
    case 'string[]':
      return isIdList(v);
    case 'choices':
      return (
        !!v &&
        typeof v === 'object' &&
        !Array.isArray(v) &&
        Object.keys(v).length <= 16 &&
        Object.entries(v).every(([k, c]) => k.length <= 100 && (c === 'entered' || c === 'social' || c === 'withdrawn'))
      );
    case 'tiebreaks':
      return (
        Array.isArray(v) &&
        v.length <= 8 &&
        v.every((t) => {
          if (!t || typeof t !== 'object' || Array.isArray(t)) return false;
          const keys = Object.keys(t);
          const o = t as Record<string, unknown>;
          return keys.length === 2 && typeof o.groupKey === 'string' && o.groupKey.length <= 2000 && isIdList(o.orderedTeamIds);
        })
      );
  }
}

function isIdList(v: unknown): v is string[] {
  return Array.isArray(v) && v.length <= 16 && v.every((x) => typeof x === 'string' && x.length <= 100);
}

export function parseCommand(raw: unknown): Command {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) throw new HttpError(422, 'INVALID_INPUT', 'Command must be an object.');
  const obj = raw as Record<string, unknown>;
  const type = obj.type;
  if (typeof type !== 'string' || !Object.hasOwn(SPECS, type)) throw new HttpError(422, 'INVALID_INPUT', 'Unknown command.');
  const spec = SPECS[type as Command['type']];
  const out: Record<string, unknown> = { type };
  for (const key of Object.keys(obj)) {
    if (key !== 'type' && !Object.hasOwn(spec, key)) throw new HttpError(422, 'INVALID_INPUT', `Unexpected field "${key}".`);
  }
  for (const [key, field] of Object.entries(spec)) {
    const v = obj[key];
    if (v === undefined) {
      if (!field.optional) throw new HttpError(422, 'INVALID_INPUT', `Missing field "${key}".`);
      continue;
    }
    if (!matches(field.type, v)) throw new HttpError(422, 'INVALID_INPUT', `Field "${key}" is invalid.`);
    out[key] = v;
  }
  return out as Command;
}

const KEY_PATTERN = /^[A-Za-z0-9_-]{8,100}$/;

export function parseIdempotencyKey(raw: unknown): string {
  if (typeof raw !== 'string' || !KEY_PATTERN.test(raw)) {
    throw new HttpError(422, 'INVALID_INPUT', 'idempotencyKey must be 8–100 letters, digits, "-" or "_".');
  }
  return raw;
}
