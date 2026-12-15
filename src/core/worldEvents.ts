import { getCommodityDef } from './economy';
import type { StationState, WorldNewsEvent } from './types';

export const WORLD_TICK_INTERVAL_MS = 30000;

interface WorldEventTemplate {
  id: string;
  title: string;
  commodityIds: string[];
  direction: 'surge' | 'drop';
  factor: number;
  summaryVerb: string;
}

const WORLD_EVENT_TEMPLATES: readonly WorldEventTemplate[] = [
  {
    id: 'local_skirmish',
    title: '局部战事爆发',
    commodityIds: ['medkit', 'contraband_powder'],
    direction: 'surge',
    factor: 0.28,
    summaryVerb: '库存告急，价格大幅飙升',
  },
  {
    id: 'asteroid_bonanza',
    title: '富矿带开采丰收',
    commodityIds: ['scrap_metal', 'fuel_cell'],
    direction: 'drop',
    factor: 1.9,
    summaryVerb: '供应充沛，价格回落促销',
  },
  {
    id: 'convoy_raided',
    title: '商队航线遭袭',
    commodityIds: ['pulse_chip', 'fuel_cell'],
    direction: 'surge',
    factor: 0.3,
    summaryVerb: '运力受阻，急需高价补货',
  },
  {
    id: 'guild_relief_fleet',
    title: '商会补给舰队抵港',
    commodityIds: ['medkit', 'pulse_chip'],
    direction: 'drop',
    factor: 1.85,
    summaryVerb: '现货激增，报价明显下调',
  },
  {
    id: 'blackmarket_windfall',
    title: '黑市走私船队靠泊',
    commodityIds: ['contraband_powder', 'scrap_metal'],
    direction: 'drop',
    factor: 1.95,
    summaryVerb: '大量倾销，市场低价抛售',
  },
];

let eventSeq = 1;

/**
 * 后台世界 Tick：先让空间站库存向基准缓慢回归，再在随机空间站触发一次动态供需事件。
 */
export function applyWorldTickEvent(
  stations: readonly StationState[],
  rng: () => number = Math.random,
): { stations: StationState[]; event: WorldNewsEvent } {
  if (stations.length === 0) {
    throw new Error('Cannot apply world tick without stations');
  }

  const nextStations = stations.map((st) => {
    const nextInv: Record<string, number> = {};
    for (const [id, current] of Object.entries(st.inventory)) {
      const target = st.targetInventory[id] ?? current;
      const step = Math.round((target - current) * 0.08);
      nextInv[id] = Math.max(0, current + step);
    }
    return {
      ...st,
      inventory: nextInv,
      targetInventory: { ...st.targetInventory },
    };
  });

  const stationIdx = Math.min(nextStations.length - 1, Math.floor(rng() * nextStations.length));
  const templateIdx = Math.min(
    WORLD_EVENT_TEMPLATES.length - 1,
    Math.floor(rng() * WORLD_EVENT_TEMPLATES.length),
  );
  const targetStation = nextStations[stationIdx];
  const template = WORLD_EVENT_TEMPLATES[templateIdx];

  const commodityNames: string[] = [];
  for (const commodityId of template.commodityIds) {
    const target = targetStation.targetInventory[commodityId] ?? 20;
    if (template.direction === 'surge') {
      targetStation.inventory[commodityId] = Math.max(1, Math.floor(target * template.factor));
    } else {
      targetStation.inventory[commodityId] = Math.ceil(target * template.factor);
    }
    commodityNames.push(getCommodityDef(commodityId)?.name ?? commodityId);
  }

  const event: WorldNewsEvent = {
    id: `${template.id}_${eventSeq++}`,
    stationId: targetStation.id,
    stationName: targetStation.name,
    title: template.title,
    headline: `【${targetStation.name}】${template.title}：${commodityNames.join('、')}${template.summaryVerb}！`,
    direction: template.direction,
  };

  return { stations: nextStations, event };
}
