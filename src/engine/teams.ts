import { fail } from './errors';
import { MAX_NAME_LENGTH, TEAM_COUNT, type Team } from './types';

/** Collapses whitespace and trims; the display form of a name. */
export function cleanName(raw: string): string {
  return raw.normalize('NFC').replace(/\s+/g, ' ').trim();
}

/** Comparison key: case-, accent- and whitespace-insensitive. */
export function nameKey(raw: string): string {
  return cleanName(raw)
    .normalize('NFD')
    .replace(/\p{Diacritic}/gu, '')
    .toLocaleLowerCase('en');
}

export function validatePlayerName(raw: unknown, label: string): string {
  if (typeof raw !== 'string') fail('INVALID_INPUT', `${label} is required.`);
  const name = cleanName(raw);
  if (name.length === 0) fail('INVALID_INPUT', `${label} is required.`);
  if (name.length > MAX_NAME_LENGTH) fail('INVALID_INPUT', `${label} must be ${MAX_NAME_LENGTH} characters or fewer.`);
  return name;
}

export function validateTeamName(raw: unknown): string | null {
  if (raw === undefined || raw === null) return null;
  if (typeof raw !== 'string') fail('INVALID_INPUT', 'Team name must be text.');
  const name = cleanName(raw);
  if (name.length === 0) return null;
  if (name.length > MAX_NAME_LENGTH) fail('INVALID_INPUT', `Team name must be ${MAX_NAME_LENGTH} characters or fewer.`);
  return name;
}

/**
 * Throws DUPLICATE_PLAYER if either name is already used by another team,
 * or if both names in the team are the same person.
 */
export function assertNoDuplicatePlayers(teams: readonly Team[], names: [string, string], excludeTeamId?: string): void {
  const k1 = nameKey(names[0]);
  const k2 = nameKey(names[1]);
  if (k1 === k2) fail('DUPLICATE_PLAYER', `${names[0]} cannot be both players in the same team.`);
  for (const team of teams) {
    if (team.id === excludeTeamId) continue;
    for (const p of team.players) {
      if (p.nameKey === k1 || p.nameKey === k2) {
        fail('DUPLICATE_PLAYER', `${p.displayName} is already in ${teamLabel(team)}.`, { teamId: team.id });
      }
    }
  }
}

export function nextTeamNumber(teams: readonly Team[]): number {
  const used = new Set(teams.map((t) => t.number));
  for (let n = 1; n <= TEAM_COUNT; n++) if (!used.has(n)) return n;
  return fail('TEAM_LIMIT', `All ${TEAM_COUNT} teams are already registered.`);
}

/** Team name if set, otherwise "Player 1 & Player 2". */
export function teamLabel(team: Team): string {
  return team.name ?? `${team.players[0].displayName} & ${team.players[1].displayName}`;
}

export interface RegistrationProgress {
  registered: number;
  required: number;
  complete: boolean;
}

export function registrationProgress(teams: readonly Team[]): RegistrationProgress {
  return { registered: teams.length, required: TEAM_COUNT, complete: teams.length === TEAM_COUNT };
}
