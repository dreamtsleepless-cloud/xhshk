import { describe, expect, it } from 'vitest';
import {
  applyDamageToCell,
  calculateShipBoundingRadius,
  calculateShipStats,
  computePiercingHitDamage,
  createShipFromBlueprint,
  findDisconnectedCells,
  getBlueprintCatalog,
  getCellMaxHp,
  getModuleCatalog,
  getPowerEfficiency,
  placeModule,
  removeModule,
  shipGridToWorld,
  shouldStopPiercing,
  syncCoreHpForHullTier,
  validateModulePlacement,
  worldToShipGrid,
} from '../src/core/shipGrid';

describe('shipGrid', () => {
  it('loads all 8 module categories, 20 modules (incl. core_boss and 7 advanced modules), and all valid ship blueprints', () => {
    const modules = getModuleCatalog();
    const categories = new Set(modules.map((m) => m.category));
    expect(categories).toEqual(new Set(['core', 'hull', 'thruster', 'weapon', 'cargo', 'reactor', 'shield', 'utility']));
    expect(modules.map((m) => m.id)).toEqual([
      'core_mk1',
      'core_boss',
      'hull_scrap',
      'thruster_ion',
      'weapon_pulse',
      'cargo_pod',
      'reactor_mini',
      'ram_prow',
      'shield_gen',
      'repair_bay',
      'drone_bay',
      'weapon_railgun',
      'weapon_scatter',
      'gyro_stabilizer',
      'thruster_vector',
      'weapon_pd_turret',
      'hull_composite',
      'reactor_fusion',
      'shield_array',
      'heat_sink',
    ]);

    const blueprints = getBlueprintCatalog();
    expect(blueprints.map((b) => b.id)).toEqual([
      'player_starter',
      'pirate_raider',
      'pirate_frigate',
      'convoy_freighter',
      'convoy_escort',
      'pirate_rammer',
      'pirate_carrier',
      'faction_vanguard',
      'boss_dreadnought',
      'pirate_sniper',
      'pirate_phantom_drone',
      'pirate_shark_bruiser',
    ]);

    for (const bp of blueprints) {
      const cells = createShipFromBlueprint(bp.id);
      const { connected, detached } = findDisconnectedCells(cells);
      expect(detached).toEqual([]);
      expect(connected).toHaveLength(cells.length);
    }
  });

  it('validates module placement: 4-adjacent, no overlap, core restricted, integer coords', () => {
    const starter = createShipFromBlueprint('player_starter');

    // 四邻接合法位置
    expect(validateModulePlacement(starter, -1, 0, 'hull_scrap')).toEqual({ valid: true });
    expect(validateModulePlacement(starter, 2, 0, 'cargo_pod')).toEqual({ valid: true });

    // 与已有模块重叠
    expect(validateModulePlacement(starter, 0, 0, 'hull_scrap')).toEqual({
      valid: false,
      reason: 'occupied',
    });
    expect(validateModulePlacement(starter, 1, 0, 'hull_scrap')).toEqual({
      valid: false,
      reason: 'occupied',
    });

    // 仅斜角相邻或完全孤立 -> 拒绝
    const singleCore = [{ gx: 0, gy: 0, moduleId: 'core_mk1', hp: 100 }];
    expect(validateModulePlacement(singleCore, -1, -1, 'hull_scrap')).toEqual({
      valid: false,
      reason: 'not_adjacent',
    });
    expect(validateModulePlacement(starter, 2, 1, 'hull_scrap')).toEqual({
      valid: false,
      reason: 'not_adjacent',
    });
    expect(validateModulePlacement(starter, 5, 5, 'hull_scrap')).toEqual({
      valid: false,
      reason: 'not_adjacent',
    });

    // 不允许放置第二个核心
    expect(validateModulePlacement(starter, -1, 0, 'core_mk1')).toEqual({
      valid: false,
      reason: 'core_restricted',
    });

    // 非整数坐标与未知模块
    expect(validateModulePlacement(starter, 1.5, 0, 'hull_scrap')).toEqual({
      valid: false,
      reason: 'invalid_coords',
    });
    expect(validateModulePlacement(starter, -1, 0, 'non_existent')).toEqual({
      valid: false,
      reason: 'unknown_module',
    });

    // placeModule 保持输入不可变
    const snapshot = structuredClone(starter);
    const placed = placeModule(starter, -1, 0, 'hull_scrap');
    expect(placed.valid).toBe(true);
    expect(placed.cells).toHaveLength(5);
    expect(starter).toEqual(snapshot);
  });

  it('calculates ShipStats and power efficiency accurately', () => {
    const starter = createShipFromBlueprint('player_starter');
    const stats = calculateShipStats(starter);

    // core_mk1(10, +10) + weapon_pulse(5, -4) + thruster_ion(4, -3, thrust 160) + cargo_pod(5, 0, cap 12)
    expect(stats.totalMass).toBe(24);
    expect(stats.totalThrust).toBe(160);
    expect(stats.powerBalance).toBe(3);
    expect(stats.cargoCapacity).toBe(12);
    expect(stats.weaponCells).toHaveLength(1);
    expect(stats.weaponCells[0]).toMatchObject({ gx: 0, gy: -1, moduleId: 'weapon_pulse' });
    expect(getPowerEfficiency(stats.powerBalance)).toBe(1);

    // 额外安装 1 门脉冲激光炮（powerDelta = -4），总电力变为 -1，效率减半
    const overloaded = placeModule(starter, -1, 0, 'weapon_pulse').cells;
    const overloadedStats = calculateShipStats(overloaded);
    expect(overloadedStats.powerBalance).toBe(-1);
    expect(getPowerEfficiency(overloadedStats.powerBalance)).toBe(0.5);
  });

  it('detaches entire multi-cell tail when ship waist is destroyed (BFS detachment)', () => {
    // pirate_frigate 通过单格腰部 (0, 1) 连接尾部 4 个模块：(0,2), (-1,2), (1,2), (0,3)
    const frigate = createShipFromBlueprint('pirate_frigate');
    const beforeSnapshot = structuredClone(frigate);

    // 先擦伤但不摧毁腰部
    const chipped = applyDamageToCell(frigate, 0, 1, 40);
    expect(chipped.hit).toBe(true);
    expect(chipped.destroyedCell).toBeNull();
    expect(chipped.detachedCells).toEqual([]);
    expect(chipped.remainingCells).toHaveLength(12);
    expect(chipped.coreDestroyed).toBe(false);
    expect(frigate).toEqual(beforeSnapshot); // 输入数组保持不可变

    // 再给予致命伤害击穿腰部 (0, 1)（剩余 HP 50，受击 60）
    const severed = applyDamageToCell(chipped.remainingCells, 0, 1, 60);
    expect(severed.hit).toBe(true);
    expect(severed.coreDestroyed).toBe(false);
    expect(severed.destroyedCell).toMatchObject({ gx: 0, gy: 1, moduleId: 'hull_scrap', hp: 0 });

    // 尾部 4 个模块同时脱落
    const detachedCoords = severed.detachedCells
      .map((c) => `${c.gx},${c.gy}:${c.moduleId}`)
      .sort();
    expect(detachedCoords).toEqual([
      '-1,2:thruster_ion',
      '0,2:reactor_mini',
      '0,3:cargo_pod',
      '1,2:thruster_ion',
    ]);

    // 船头剩余 7 格仍与核心 (0, 0) 保持连通
    expect(severed.remainingCells).toHaveLength(7);
    expect(severed.remainingCells.some((c) => c.gx === 0 && c.gy === 0)).toBe(true);
  });

  it('keeps tail attached when an alternate bridge exists, and detaches only after last bridge breaks', () => {
    const frigate = createShipFromBlueprint('pirate_frigate');
    // 在 (1, 1) 加装辅助装甲桥，形成两条通往尾部的路径：(0,1) 与 (1,1)
    const reinforced = placeModule(frigate, 1, 1, 'hull_scrap').cells;

    // 打断 (0, 1) 时，尾部经由 (1,0) -> (1,1) -> (1,2) 仍连通核心
    const step1 = applyDamageToCell(reinforced, 0, 1, 999);
    expect(step1.detachedCells).toEqual([]);
    expect(step1.remainingCells).toHaveLength(12);

    // 再打断备用桥 (1, 1)，尾部 4 块全部脱落
    const step2 = applyDamageToCell(step1.remainingCells, 1, 1, 999);
    expect(step2.detachedCells).toHaveLength(4);
    expect(step2.remainingCells).toHaveLength(7);
  });

  it('marks coreDestroyed and detaches all surviving cells when (0, 0) is destroyed', () => {
    const starter = createShipFromBlueprint('player_starter');
    const result = applyDamageToCell(starter, 0, 0, 100);

    expect(result.hit).toBe(true);
    expect(result.coreDestroyed).toBe(true);
    expect(result.destroyedCell).toMatchObject({ gx: 0, gy: 0, moduleId: 'core_mk1', hp: 0 });
    expect(result.remainingCells).toEqual([]);
    expect(result.detachedCells).toHaveLength(3);
  });

  it('prevents removing core (0, 0) and detaches orphans when removing bridge module', () => {
    const frigate = createShipFromBlueprint('pirate_frigate');

    const coreAttempt = removeModule(frigate, 0, 0);
    expect(coreAttempt.removed).toBe(false);
    expect(coreAttempt.remainingCells).toHaveLength(12);

    const waistRemoved = removeModule(frigate, 0, 1);
    expect(waistRemoved.removed).toBe(true);
    expect(waistRemoved.detachedCells).toHaveLength(4);
    expect(waistRemoved.remainingCells).toHaveLength(7);
  });

  it('computes dynamic bounding radius from ship grid footprint', () => {
    expect(calculateShipBoundingRadius([])).toBe(18);
    expect(calculateShipBoundingRadius([{ gx: 0, gy: 0, moduleId: 'core_mk1', hp: 100 }])).toBeCloseTo(
      Math.hypot(12, 12),
    );
    const starter = createShipFromBlueprint('player_starter');
    // 最大外角格子 (±1, 0) 或 (0, ±1) -> (1.5*24, 0.5*24) = (36, 12)
    expect(calculateShipBoundingRadius(starter)).toBeCloseTo(Math.hypot(36, 12));
    const frigate = createShipFromBlueprint('pirate_frigate');
    // (0, 3) 最远 -> (0.5*24, 3.5*24) = (12, 84)
    expect(calculateShipBoundingRadius(frigate)).toBeCloseTo(Math.hypot(12, 84));
  });

  it('transforms between world coordinates and rotated ship grid coordinates accurately', () => {
    const shipX = 320;
    const shipY = -180;

    // 0 度朝向：局部 (0, -1) 在世界上方 (320, -204)
    expect(worldToShipGrid(shipX, shipY, 0, 320, -204)).toEqual({ gx: 0, gy: -1 });
    expect(worldToShipGrid(shipX, shipY, 0, 328, -196)).toEqual({ gx: 0, gy: -1 });

    // 顺时针旋转 90 度：局部 (0, -1) 转向世界右侧 (+X) -> (344, -180)
    const rot90 = Math.PI / 2;
    const worldForward = shipGridToWorld(shipX, shipY, rot90, 0, -1);
    expect(worldForward.x).toBeCloseTo(344);
    expect(worldForward.y).toBeCloseTo(-180);
    expect(worldToShipGrid(shipX, shipY, rot90, worldForward.x, worldForward.y)).toEqual({ gx: 0, gy: -1 });

    // 任意角度往返换算一致性
    const arbitraryRot = 1.17;
    const worldCell = shipGridToWorld(shipX, shipY, arbitraryRot, -1, 2);
    expect(worldToShipGrid(shipX, shipY, arbitraryRot, worldCell.x + 3, worldCell.y - 4)).toEqual({
      gx: -1,
      gy: 2,
    });
  });

  it('penalizes turn rate and max speed on oversized hulls and triggers reactor chain explosions', () => {
    const starterStats = calculateShipStats(createShipFromBlueprint('player_starter'));
    let largeShip = createShipFromBlueprint('player_starter');
    for (let gy = -4; gy <= 4; gy++) {
      for (let gx = -4; gx <= 4; gx++) {
        if (largeShip.some((c) => c.gx === gx && c.gy === gy)) continue;
        largeShip.push({ gx, gy, moduleId: 'hull_scrap', hp: 90 });
      }
    }
    const largeStats = calculateShipStats(largeShip);
    expect(largeStats.turnRateFactor!).toBeLessThan(starterStats.turnRateFactor! * 0.4);
    expect(largeStats.maxSpeed!).toBeLessThan(starterStats.maxSpeed!);

    // 相邻双反应堆在 (0,1) 与 (0,2)，击穿 (0,1) 应引发连锁殉爆并炸断尾部及重创核心
    let chainShip = createShipFromBlueprint('player_starter');
    chainShip = chainShip.filter((c) => !(c.gx === 0 && c.gy === 1));
    chainShip.push(
      { gx: 0, gy: 1, moduleId: 'reactor_mini', hp: 60 },
      { gx: 0, gy: 2, moduleId: 'reactor_mini', hp: 35 },
      { gx: 0, gy: 3, moduleId: 'thruster_ion', hp: 45 },
    );
    expect(calculateShipStats(chainShip).adjacentReactorPairs).toBe(1);

    const blast = applyDamageToCell(chainShip, 0, 1, 60);
    expect(blast.coreDestroyed).toBe(false);
    expect(blast.reactorExplosions).toHaveLength(2);
    expect(blast.remainingCells.find((c) => c.gx === 0 && c.gy === 0)!.hp).toBe(60);
    expect(blast.remainingCells.some((c) => c.gx === 0 && c.gy === 3)).toBe(false);
  });

  it('applies railgun piercing decay, pierce cap, tiered core HP, and boss core HP', () => {
    const hit0 = computePiercingHitDamage(48, 0, 0.28, 'hull_scrap');
    const hit1 = computePiercingHitDamage(48, 1, 0.28, 'hull_scrap');
    const hit2 = computePiercingHitDamage(48, 2, 0.28, 'hull_scrap');
    const hit3 = computePiercingHitDamage(48, 3, 0.28, 'hull_scrap');
    expect(hit0.damage).toBe(48);
    expect(hit1.damage).toBe(35);
    expect(hit2.damage).toBe(25);
    expect(hit3.damage).toBe(18);
    expect(shouldStopPiercing(3, 4, false, false)).toBe(false);
    expect(shouldStopPiercing(4, 4, false, false)).toBe(true);
    expect(shouldStopPiercing(1, 4, true, false)).toBe(true);
    expect(shouldStopPiercing(1, 4, false, true)).toBe(true);

    const core = { gx: 0, gy: 0, moduleId: 'core_mk1', hp: 100 };
    expect(getCellMaxHp(core, 1)).toBe(100);
    expect(getCellMaxHp(core, 2)).toBe(160);
    expect(getCellMaxHp(core, 3)).toBe(240);
    expect(getCellMaxHp(core, 4)).toBe(360);

    const upgraded = syncCoreHpForHullTier([core], 1, 3);
    expect(upgraded[0].hp).toBe(240);

    const bossCore = { gx: 0, gy: 0, moduleId: 'core_boss', hp: 420 };
    expect(getCellMaxHp(bossCore, 1)).toBe(420);
    expect(createShipFromBlueprint('boss_dreadnought').find((c) => c.gx === 0 && c.gy === 0)?.moduleId).toBe('core_boss');
  });

  it('applies advanced module stats (gyro, vector thruster, heat sink, shield array, fusion reactor, composite armor)', () => {
    const base = createShipFromBlueprint('player_starter');
    const baseStats = calculateShipStats(base);

    const gyroShip = placeModule(base, -1, 0, 'gyro_stabilizer').cells;
    expect(calculateShipStats(gyroShip).turnRateFactor!).toBeGreaterThan(baseStats.turnRateFactor!);

    const vectorShip = placeModule(base, -1, 0, 'thruster_vector').cells;
    const vectorStats = calculateShipStats(vectorShip);
    expect(vectorStats.totalThrust).toBe(baseStats.totalThrust + 240);
    expect(vectorStats.maxSpeed!).toBeGreaterThan(baseStats.maxSpeed!);
    expect(vectorStats.turnRateFactor!).toBeGreaterThan(baseStats.turnRateFactor!);

    const sinkShip = placeModule(base, -1, 0, 'heat_sink').cells;
    const sinkStats = calculateShipStats(sinkShip);
    expect(sinkStats.heatCapacity!).toBeGreaterThanOrEqual(baseStats.heatCapacity! + 45);
    expect(sinkStats.coolingRate!).toBeGreaterThan(baseStats.coolingRate! + 10);

    const shieldShip = placeModule(base, -1, 0, 'shield_array').cells;
    expect(calculateShipStats(shieldShip).maxShield).toBe(260);

    // 复合装甲减免 35% 穿甲伤害并阻断后续穿透
    const compHit = computePiercingHitDamage(48, 0, 0.28, 'hull_composite');
    expect(compHit.damage).toBe(31);
    expect(compHit.blockedAfterHit).toBe(true);

    // 高能聚变堆殉爆威力为 95
    const fusionShip = [
      { gx: 0, gy: 0, moduleId: 'core_mk1', hp: 100 },
      { gx: 0, gy: 1, moduleId: 'reactor_fusion', hp: 70 },
    ];
    const blast = applyDamageToCell(fusionShip, 0, 1, 70);
    expect(blast.reactorExplosions?.[0].damage).toBe(95);
    expect(blast.remainingCells[0].hp).toBe(5);
  });
});
