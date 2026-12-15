import { describe, expect, it } from 'vitest';
import { createInitialStations, getCommodityPrice } from '../src/core/economy';
import { applyWorldTickEvent } from '../src/core/worldEvents';

describe('worldEvents', () => {
  it('mutates station inventory cleanly and moves prices in event direction', () => {
    const stations = createInitialStations();
    const snapshot = structuredClone(stations);

    // rng = 0 -> 第 0 个空间站 + 第 0 个事件模板（局部战事爆发：medkit, contraband_powder 暴涨）
    const surgeResult = applyWorldTickEvent(stations, () => 0);
    expect(stations).toEqual(snapshot);
    expect(surgeResult.event.direction).toBe('surge');
    expect(surgeResult.event.headline).toContain(stations[0].name);

    const beforeMedkitPrice = getCommodityPrice(stations[0], 'medkit').unitPrice;
    const afterMedkitPrice = getCommodityPrice(surgeResult.stations[0], 'medkit').unitPrice;
    expect(afterMedkitPrice).toBeGreaterThanOrEqual(beforeMedkitPrice);
    expect(surgeResult.stations[0].inventory.medkit).toBeLessThan(stations[0].targetInventory.medkit);

    // 模板索引 1（rng = 0.25 -> 富矿带开采丰收：scrap_metal, fuel_cell 过剩降价）
    const dropResult = applyWorldTickEvent(stations, () => 0.25);
    expect(dropResult.event.direction).toBe('drop');
    expect(dropResult.stations[0].inventory.scrap_metal).toBeGreaterThan(
      stations[0].targetInventory.scrap_metal,
    );
  });
});
