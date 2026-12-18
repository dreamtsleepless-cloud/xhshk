import { getCommodityCatalog, getCommodityPrice, getFactions } from './economy';
import type {
  CombatFaction,
  DiplomacyRelation,
  DiplomacyStanding,
  PlayerFactionDiplomacy,
  PriceHotspot,
  StationState,
  WorldSimEvent,
  WorldState,
} from './types';

export const WAR_RELATION_THRESHOLD = -60;
export const HOSTILE_RELATION_THRESHOLD = -25;
export const ALLIED_RELATION_THRESHOLD = 60;
export const WAR_EXHAUSTION_TRUCE_THRESHOLD = 100;
export const TRUCE_RESET_RELATION = -15;

const clampRelation = (v: number): number => Math.max(-100, Math.min(100, Math.round(v * 100) / 100));
const clampExhaustion = (v: number): number => Math.max(0, Math.min(100, Math.round(v * 100) / 100));

export function deriveStanding(relation: number, currentStatus?: DiplomacyStanding): DiplomacyStanding {
  if (currentStatus === 'war') return 'war';
  if (relation < WAR_RELATION_THRESHOLD) return 'war';
  if (relation <= HOSTILE_RELATION_THRESHOLD) return 'hostile';
  if (relation >= ALLIED_RELATION_THRESHOLD) return 'allied';
  return 'neutral';
}

export function buildDefaultDiplomacyMatrix(): Record<string, Record<string, DiplomacyRelation>> {
  const factions = getFactions();
  const matrix: Record<string, Record<string, DiplomacyRelation>> = {};
  for (const a of factions) {
    matrix[a.id] = {};
    for (const b of factions) {
      if (a.id === b.id) {
        matrix[a.id][b.id] = { relation: 100, status: 'allied', warExhaustion: 0 };
      } else {
        const relation =
          (a.id === 'star_guild' && b.id === 'red_star_mercs') || (a.id === 'red_star_mercs' && b.id === 'star_guild')
            ? -35
            : (a.id === 'free_miners' && b.id === 'red_star_mercs') || (a.id === 'red_star_mercs' && b.id === 'free_miners')
              ? -20
              : 15;
        matrix[a.id][b.id] = { relation, status: deriveStanding(relation), warExhaustion: 0 };
      }
    }
  }
  return matrix;
}

export function cloneDiplomacyMatrix(
  matrix: Readonly<Record<string, Readonly<Record<string, DiplomacyRelation>>>>,
): Record<string, Record<string, DiplomacyRelation>> {
  const copy: Record<string, Record<string, DiplomacyRelation>> = {};
  for (const [a, row] of Object.entries(matrix)) {
    copy[a] = {};
    for (const [b, cell] of Object.entries(row)) copy[a][b] = { ...cell };
  }
  return copy;
}

export function normalizeDiplomacyMatrix(
  savedMatrix?: Readonly<Record<string, Readonly<Record<string, DiplomacyRelation>>>>,
  legacyDiplomacy?: Readonly<Record<string, Readonly<Record<string, DiplomacyStanding>>>>,
): Record<string, Record<string, DiplomacyRelation>> {
  const defaults = buildDefaultDiplomacyMatrix();
  const factionIds = Object.keys(defaults);
  const matrix = savedMatrix ? cloneDiplomacyMatrix(savedMatrix) : defaults;

  for (const a of factionIds) {
    if (!matrix[a]) matrix[a] = {};
    for (const b of factionIds) {
      if (!matrix[a][b]) matrix[a][b] = { ...defaults[a][b] };
    }
  }

  if (legacyDiplomacy) {
    for (let i = 0; i < factionIds.length; i++) {
      for (let j = i + 1; j < factionIds.length; j++) {
        const a = factionIds[i];
        const b = factionIds[j];
        const leg = legacyDiplomacy[a]?.[b] ?? legacyDiplomacy[b]?.[a];
        if (leg === 'war' && matrix[a][b].status !== 'war') {
          matrix[a][b] = { relation: -80, status: 'war', warExhaustion: matrix[a][b].warExhaustion };
          matrix[b][a] = { ...matrix[a][b] };
        } else if (leg && leg !== 'war' && matrix[a][b].status === 'war') {
          matrix[a][b] = { relation: TRUCE_RESET_RELATION, status: leg, warExhaustion: 0 };
          matrix[b][a] = { ...matrix[a][b] };
        }
      }
    }
  }
  return matrix;
}

export function syncStandingMap(
  matrix: Readonly<Record<string, Readonly<Record<string, DiplomacyRelation>>>>,
): Record<string, Record<string, DiplomacyStanding>> {
  const map: Record<string, Record<string, DiplomacyStanding>> = {};
  for (const [a, row] of Object.entries(matrix)) {
    map[a] = {};
    for (const [b, cell] of Object.entries(row)) map[a][b] = cell.status;
  }
  return map;
}

function getFactionName(factionId: string): string {
  return getFactions().find((f) => f.id === factionId)?.name ?? factionId;
}

export function setSymmetricRelation(
  matrix: Record<string, Record<string, DiplomacyRelation>>,
  factionA: string,
  factionB: string,
  nextRelation: number,
  nextStatus?: DiplomacyStanding,
  warExhaustion?: number,
): void {
  if (factionA === factionB || !matrix[factionA]?.[factionB] || !matrix[factionB]?.[factionA]) return;
  const rel = clampRelation(nextRelation);
  const current = matrix[factionA][factionB];
  const status = nextStatus ?? deriveStanding(rel, current.status);
  const exh = clampExhaustion(warExhaustion ?? current.warExhaustion);
  matrix[factionA][factionB] = { relation: rel, status, warExhaustion: exh };
  matrix[factionB][factionA] = { relation: rel, status, warExhaustion: exh };
}

export function addWarExhaustion(
  matrix: Record<string, Record<string, DiplomacyRelation>>,
  factionA: string,
  factionB: string,
  delta: number,
): void {
  const cell = matrix[factionA]?.[factionB];
  if (!cell || cell.status !== 'war') return;
  setSymmetricRelation(matrix, factionA, factionB, cell.relation, 'war', cell.warExhaustion + delta);
}

export function stepDiplomacy(
  inputMatrix: Readonly<Record<string, Readonly<Record<string, DiplomacyRelation>>>>,
  stations: readonly StationState[],
  dtSec: number,
): { matrix: Record<string, Record<string, DiplomacyRelation>>; events: WorldSimEvent[] } {
  const matrix = cloneDiplomacyMatrix(inputMatrix);
  const events: WorldSimEvent[] = [];
  const factionIds = Object.keys(matrix);

  for (let i = 0; i < factionIds.length; i++) {
    for (let j = i + 1; j < factionIds.length; j++) {
      const a = factionIds[i];
      const b = factionIds[j];
      const cell = matrix[a][b];
      const stressed = stations.some(
        (s) => (s.factionId === a || s.factionId === b) && (s.supplyRatio ?? 1) < 0.6,
      );

      if (cell.status === 'war') {
        const nextExhaustion = cell.warExhaustion + (0.42 + (stressed ? 0.18 : 0)) * dtSec;
        if (nextExhaustion >= WAR_EXHAUSTION_TRUCE_THRESHOLD) {
          setSymmetricRelation(matrix, a, b, TRUCE_RESET_RELATION, 'neutral', 0);
          events.push({
            type: 'truce_signed',
            factionA: a,
            factionB: b,
            headline: `${getFactionName(a)}与${getFactionName(b)}厌战度触顶，双方签署星域停战协议！`,
          });
        } else {
          setSymmetricRelation(matrix, a, b, cell.relation, 'war', nextExhaustion);
        }
        continue;
      }

      const driftRate = cell.status === 'hostile' ? -0.35 - (stressed ? 0.25 : 0) : stressed ? -0.05 : 0.02;
      const nextRel = clampRelation(cell.relation + driftRate * dtSec);
      const nextStatus = deriveStanding(nextRel, cell.status);
      setSymmetricRelation(matrix, a, b, nextRel, nextStatus, 0);
      if (nextStatus === 'war') {
        events.push({
          type: 'war_declared',
          factionA: a,
          factionB: b,
          headline: `外交破裂！${getFactionName(a)}与${getFactionName(b)}正式爆发全面战争！`,
        });
      }
    }
  }
  return { matrix, events };
}

export function applyPlayerDiplomacyImpact(
  world: WorldState,
  reputation: Record<string, number>,
  impact: { kind: 'attack_convoy' | 'destroy_convoy' | 'assist_defense'; factionId: string },
): { world: WorldState; reputation: Record<string, number>; events: WorldSimEvent[] } {
  const nextRep = { ...reputation };
  const matrix = normalizeDiplomacyMatrix(world.sim.diplomacyMatrix, world.sim.diplomacy);
  const events: WorldSimEvent[] = [];
  const others = Object.keys(matrix).filter((id) => id !== impact.factionId);

  if (impact.kind === 'attack_convoy' || impact.kind === 'destroy_convoy') {
    const repDrop = impact.kind === 'destroy_convoy' ? 18 : 8;
    const rivalGain = impact.kind === 'destroy_convoy' ? 6 : 3;
    nextRep[impact.factionId] = Math.max(-100, Math.min(100, (nextRep[impact.factionId] ?? 0) - repDrop));

    let worstTarget: string | null = null;
    let lowestRel = Infinity;
    for (const other of others) {
      nextRep[other] = Math.max(-100, Math.min(100, (nextRep[other] ?? 0) + rivalGain));
      const rel = matrix[impact.factionId]?.[other]?.relation ?? 0;
      if (rel < lowestRel) {
        lowestRel = rel;
        worstTarget = other;
      }
    }
    if (worstTarget) {
      const prev = matrix[impact.factionId][worstTarget];
      const delta = impact.kind === 'destroy_convoy' ? -22 : -10;
      const nextRel = clampRelation(prev.relation + delta);
      const nextStatus = deriveStanding(nextRel, prev.status);
      setSymmetricRelation(matrix, impact.factionId, worstTarget, nextRel, nextStatus);
      if (prev.status !== 'war' && nextStatus === 'war') {
        events.push({
          type: 'war_declared',
          factionA: impact.factionId,
          factionB: worstTarget,
          headline: `边境冲突升级！${getFactionName(impact.factionId)}与${getFactionName(worstTarget)}爆发战争！`,
        });
      }
    }
  } else {
    nextRep[impact.factionId] = Math.max(-100, Math.min(100, (nextRep[impact.factionId] ?? 0) + 10));
    for (const other of others) {
      const prev = matrix[impact.factionId]?.[other];
      if (prev && prev.status !== 'war') {
        setSymmetricRelation(matrix, impact.factionId, other, prev.relation + 6);
      }
    }
  }

  return {
    world: {
      ...world,
      sim: {
        ...world.sim,
        diplomacyMatrix: matrix,
        diplomacy: syncStandingMap(matrix),
      },
    },
    reputation: nextRep,
    events,
  };
}

export interface IffTargetDescriptor {
  combatFaction: CombatFaction | 'station';
  factionId: string;
  isBountyOrBoss?: boolean;
}

export interface DiplomacyBadgeInfo {
  standing: DiplomacyStanding;
  symbol: string;
  label: string;
  color: string;
  hex: number;
}

export function getDiplomacyBadge(standing: DiplomacyStanding, isPirate = false): DiplomacyBadgeInfo {
  if (isPirate) {
    return { standing: 'war', symbol: '☠', label: '海盗', color: '#fb7185', hex: 0xf43f5e };
  }
  switch (standing) {
    case 'war':
      return { standing: 'war', symbol: '⚔', label: '交战', color: '#f87171', hex: 0xef4444 };
    case 'hostile':
      return { standing: 'hostile', symbol: '☠', label: '敌对', color: '#fb923c', hex: 0xf97316 };
    case 'allied':
      return { standing: 'allied', symbol: '★', label: '同盟', color: '#34d399', hex: 0x22c55e };
    default:
      return { standing: 'neutral', symbol: '◈', label: '中立', color: '#cbd5e1', hex: 0x94a3b8 };
  }
}

export function formatStandingName(standing: DiplomacyStanding, baseName: string, isPirate = false): string {
  return `${getDiplomacyBadge(standing, isPirate).symbol} ${baseName}`;
}

export interface IffCheckResult {
  canHarm: boolean;
  blockedByIff: boolean;
  standing: DiplomacyStanding;
}

export function resolvePlayerFactionStanding(
  factionId: string,
  playerReputation?: Readonly<Record<string, number>>,
  playerDiplomacy?: Readonly<Record<string, PlayerFactionDiplomacy>>,
): DiplomacyStanding {
  if (factionId === 'pirate') return 'war';
  if (factionId === 'player' || factionId === 'wingman' || factionId === 'player_base') return 'allied';
  const entry = playerDiplomacy?.[factionId];
  if (entry?.status === 'war') return 'war';
  if (entry?.militaryAlliance) return 'allied';
  if (entry?.status === 'hostile') return 'hostile';
  const rep = playerReputation?.[factionId] ?? 0;
  if (rep <= HOSTILE_RELATION_THRESHOLD) return 'hostile';
  if (rep >= ALLIED_RELATION_THRESHOLD) return 'allied';
  return 'neutral';
}

export function checkPlayerIff(
  target: IffTargetDescriptor,
  playerReputation?: Readonly<Record<string, number>>,
  playerDiplomacy?: Readonly<Record<string, PlayerFactionDiplomacy>>,
): IffCheckResult {
  if (target.combatFaction === 'pirate' || target.isBountyOrBoss) {
    return { canHarm: true, blockedByIff: false, standing: 'war' };
  }
  if (target.combatFaction === 'player' || target.combatFaction === 'wingman' || target.factionId === 'player_base') {
    return { canHarm: false, blockedByIff: false, standing: 'allied' };
  }
  if (target.factionId === 'black_market') {
    return { canHarm: false, blockedByIff: true, standing: 'neutral' };
  }
  const standing = resolvePlayerFactionStanding(target.factionId, playerReputation, playerDiplomacy);
  if (standing === 'war' || standing === 'hostile') {
    return { canHarm: true, blockedByIff: false, standing };
  }
  return { canHarm: false, blockedByIff: true, standing };
}

export function isHostilePair(
  factionA: string,
  factionB: string,
  diplomacy?: Readonly<Record<string, Readonly<Record<string, DiplomacyStanding>>>>,
  options?: {
    playerReputation?: Readonly<Record<string, number>>;
    playerDiplomacy?: Readonly<Record<string, PlayerFactionDiplomacy>>;
    aggroPlayer?: boolean;
  },
): boolean {
  const a = factionA === 'wingman' ? 'player' : factionA;
  const b = factionB === 'wingman' ? 'player' : factionB;
  if (a === b) return false;
  if (a === 'pirate' || b === 'pirate') return true;
  if ((a === 'player' && b === 'player_base') || (a === 'player_base' && b === 'player')) return false;

  if (a === 'player' || b === 'player') {
    if (options?.aggroPlayer) return true;
    const other = a === 'player' ? b : a;
    const standing = resolvePlayerFactionStanding(other, options?.playerReputation, options?.playerDiplomacy);
    return standing === 'war' || standing === 'hostile';
  }

  const standing = diplomacy?.[a]?.[b] ?? diplomacy?.[b]?.[a];
  return standing === 'hostile' || standing === 'war';
}

export function computePriceHotspots(stations: readonly StationState[], maxCount = 5): PriceHotspot[] {
  const catalog = getCommodityCatalog();
  const candidates: PriceHotspot[] = [];
  for (const st of stations) {
    for (const item of catalog) {
      const quote = getCommodityPrice(st, item.id, catalog);
      if (quote.multiplier >= 1.35 || quote.multiplier <= 0.75) {
        candidates.push({
          stationId: st.id,
          stationName: st.name,
          commodityId: item.id,
          commodityName: item.name,
          unitPrice: quote.unitPrice,
          multiplier: quote.multiplier,
          direction: quote.multiplier >= 1.35 ? 'surge' : 'drop',
        });
      }
    }
  }
  candidates.sort((a, b) => Math.abs(b.multiplier - 1) - Math.abs(a.multiplier - 1));
  return candidates.slice(0, maxCount);
}
