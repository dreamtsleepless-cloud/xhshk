import { describe, expect, it } from 'vitest';
import { createInitialStations } from '../src/core/economy';
import {
  calculateShipStats,
  createShipFromBlueprint,
  getModuleCatalog,
  getPowerEfficiency,
  placeModule,
} from '../src/core/shipGrid';
import {
  absorbDamageWithShield,
  addWeaponHeat,
  applyOverloadShield,
  calculateRamDamage,
  computeWeaponShotHeat,
  createHeatState,
  createShieldState,
  syncHeatWithStats,
  syncShieldWithStats,
  tickAutoRepair,
  tickHeatCooling,
  tickShieldRecharge,
} from '../src/core/shipSystems';
import { deserializeGameState, serializeGameState } from '../src/core/storage';
import { getStationShopModules } from '../src/core/workshop';

describe('shipSystems (Phase 3-A modules)', () => {
  it('aggregates power balance and special stats for all 6 new modules', () => {
    let cells = createShipFromBlueprint('player_starter');
    // starter powerBalance = +3
    cells = placeModule(cells, -1, 0, 'ram_prow').cells;      // power 0
    cells = placeModule(cells, 0, -2, 'weapon_railgun').cells; // power -9 -> -6
    cells = placeModule(cells, -1, -1, 'weapon_scatter').cells; // power -5 -> -11
    cells = placeModule(cells, 1, -1, 'shield_gen').cells;     // power -8 -> -19
    cells = placeModule(cells, -1, 1, 'repair_bay').cells;     // power -5 -> -24
    cells = placeModule(cells, 1, 1, 'drone_bay').cells;       // power -6 -> -30

    const lowPowerStats = calculateShipStats(cells);
    expect(lowPowerStats.powerBalance).toBe(-30);
    expect(getPowerEfficiency(lowPowerStats.powerBalance)).toBe(0.5);
    expect(lowPowerStats.maxShield).toBe(120);
    expect(lowPowerStats.shieldRechargeRate).toBe(15);
    expect(lowPowerStats.shieldRechargeDelaySec).toBe(4);
    expect(lowPowerStats.repairPerTick).toBe(10);
    expect(lowPowerStats.repairIntervalSec).toBe(2);
    expect(lowPowerStats.droneCapacity).toBe(2);
    expect(lowPowerStats.ramProwCount).toBe(1);
    expect(lowPowerStats.ramRecoilReduction).toBeCloseTo(0.7);
    expect(lowPowerStats.weaponCells).toHaveLength(3);

    // Add 2 mini reactors (+30 power) -> powerBalance = 0 -> efficiency 1.0
    cells = placeModule(cells, 0, 2, 'reactor_mini').cells;
    cells = placeModule(cells, 1, 2, 'reactor_mini').cells;
    const poweredStats = calculateShipStats(cells);
    expect(poweredStats.powerBalance).toBe(0);
    expect(getPowerEfficiency(poweredStats.powerBalance)).toBe(1);
  });

  it('absorbs shield damage, resets delay on hit, and recharges after 4s out of combat', () => {
    const carrier = createShipFromBlueprint('pirate_carrier');
    const stats = calculateShipStats(carrier);
    let shield = createShieldState(stats);
    expect(shield.current).toBe(120);
    expect(shield.max).toBe(120);

    // Partial hit absorbed completely
    const hit1 = absorbDamageWithShield(shield, 50);
    expect(hit1.absorbed).toBe(50);
    expect(hit1.overflow).toBe(0);
    shield = hit1.nextState;
    expect(shield.current).toBe(70);
    expect(shield.timeSinceHitSec).toBe(0);

    // Must not recharge before 4s
    shield = tickShieldRecharge(shield, 3.5, 1);
    expect(shield.current).toBe(70);

    // Cross 4s threshold (0.5s remaining -> +1s crosses by 0.5s -> +7.5 shield)
    shield = tickShieldRecharge(shield, 1, 1);
    expect(shield.current).toBeCloseTo(77.5);

    // Power-starved efficiency (0.5x) recharges half speed
    shield = tickShieldRecharge(shield, 2, 0.5);
    expect(shield.current).toBeCloseTo(92.5);

    // Overflow damage when hit exceeds remaining shield
    const hit2 = absorbDamageWithShield(shield, 110);
    expect(hit2.absorbed).toBeCloseTo(92.5);
    expect(hit2.overflow).toBeCloseTo(17.5);
    expect(hit2.nextState.current).toBe(0);

    // Losing shield generator clamps maxShield to 0
    const noShieldStats = calculateShipStats(createShipFromBlueprint('player_starter'));
    const synced = syncShieldWithStats(hit1.nextState, noShieldStats);
    expect(synced.max).toBe(0);
    expect(synced.current).toBe(0);
  });

  it('calculates ramming impact by relative speed and reduces self-recoil by 70% with ram_prow', () => {
    const lowSpeed = calculateRamDamage({
      relSpeed: 60,
      attackerMass: 50,
      defenderMass: 50,
      attackerRamProws: 1,
      attackerRamBonus: 1.6,
      attackerRecoilReduction: 0.7,
      defenderRamProws: 0,
      defenderRamBonus: 0,
      defenderRecoilReduction: 0,
    });
    expect(lowSpeed.triggered).toBe(false);

    const highSpeed = calculateRamDamage({
      relSpeed: 285,
      attackerMass: 65,
      defenderMass: 45,
      attackerRamProws: 1,
      attackerRamBonus: 1.6,
      attackerRecoilReduction: 0.7,
      defenderRamProws: 0,
      defenderRamBonus: 0,
      defenderRecoilReduction: 0,
    });
    expect(highSpeed.triggered).toBe(true);
    expect(highSpeed.damageToDefender).toBeGreaterThan(100);
    // 70% recoil reduction keeps attacker damage much lower than unequipped defender
    expect(highSpeed.damageToAttacker).toBeLessThan(Math.round(highSpeed.damageToDefender * 0.15));

    // 非敌对碰撞即使高速且装备重型撞角也必须强制 0 伤害
    const neutralBump = calculateRamDamage({
      relSpeed: 360,
      attackerMass: 80,
      defenderMass: 45,
      attackerRamProws: 2,
      attackerRamBonus: 3.2,
      attackerRecoilReduction: 0.7,
      defenderRamProws: 0,
      defenderRamBonus: 0,
      defenderRecoilReduction: 0,
      isHostile: false,
    });
    expect(neutralBump).toEqual({ triggered: false, damageToDefender: 0, damageToAttacker: 0 });
  });

  it('repairs damaged modules every 2s prioritizing most-damaged cells and spills surplus', () => {
    const vanguard = createShipFromBlueprint('faction_vanguard');
    const stats = calculateShipStats(vanguard);
    // Damage core by 4 HP and hull_scrap by 30 HP
    vanguard[0].hp -= 4;
    const hullIdx = vanguard.findIndex((c) => c.moduleId === 'hull_scrap');
    vanguard[hullIdx].hp -= 30; // 60/90 = 0.667 vs core 96/100 = 0.96

    // Before 2s: no repair
    const step1 = tickAutoRepair(vanguard, 0, 1.5, stats);
    expect(step1.repaired).toBe(false);
    expect(step1.totalHealed).toBe(0);
    expect(step1.nextAccumulatorSec).toBeCloseTo(1.5);

    // Cross 2s: heals 10 HP on hull_scrap first
    const step2 = tickAutoRepair(step1.nextCells, step1.nextAccumulatorSec, 0.6, stats);
    expect(step2.repaired).toBe(true);
    expect(step2.totalHealed).toBe(10);
    expect(step2.nextCells[hullIdx].hp).toBe(70);
    expect(step2.nextCells[0].hp).toBe(96);

    // If only 4 HP missing across whole ship, repair heals 4 without exceeding maxHp
    const almostFull = createShipFromBlueprint('faction_vanguard');
    almostFull[0].hp -= 4;
    const step3 = tickAutoRepair(almostFull, 1.9, 0.2, stats);
    expect(step3.repaired).toBe(true);
    expect(step3.totalHealed).toBe(4);
    expect(step3.nextCells[0].hp).toBe(100);
  });

  it('provides faction-differentiated shop inventories covering all specialty and advanced modules', () => {
    const miners = getStationShopModules('free_miners');
    const guild = getStationShopModules('star_guild');
    const mercs = getStationShopModules('red_star_mercs');

    expect(miners.modules.some((m) => m.id === 'core_mk1')).toBe(false);
    expect(miners.specialtyIds).toEqual(new Set(['ram_prow', 'repair_bay', 'hull_composite', 'reactor_fusion', 'thruster_vector']));
    expect(guild.specialtyIds).toEqual(new Set(['shield_gen', 'drone_bay', 'repair_bay', 'shield_array', 'gyro_stabilizer', 'weapon_pd_turret']));
    expect(mercs.specialtyIds).toEqual(new Set(['weapon_scatter', 'weapon_railgun', 'ram_prow', 'heat_sink', 'weapon_pd_turret', 'hull_composite', 'thruster_vector']));

    const coveredSpecialties = new Set([...miners.specialtyIds, ...guild.specialtyIds, ...mercs.specialtyIds]);
    expect(coveredSpecialties).toEqual(
      new Set([
        'ram_prow', 'repair_bay', 'hull_composite', 'reactor_fusion', 'thruster_vector',
        'shield_gen', 'drone_bay', 'shield_array', 'gyro_stabilizer', 'weapon_pd_turret',
        'weapon_scatter', 'weapon_railgun', 'heat_sink',
      ]),
    );
    expect(getModuleCatalog().length).toBe(20);
    expect(computeWeaponShotHeat('weapon_pd_turret', 1)).toBe(2.2);
  });

  it('maintains v1 save compatibility for both legacy ships and new Phase 3-A builds', () => {
    const legacySave = {
      version: 1 as const,
      savedAt: 1700000000000,
      playerState: {
        credits: 500,
        shipCells: createShipFromBlueprint('player_starter'),
        cargo: { scrap_metal: 2 },
        moduleWarehouse: { weapon_pulse: 1 },
        reputation: { free_miners: 0, star_guild: 0, red_star_mercs: 0 },
      },
      shipPosition: { x: 10, y: -20 },
      stations: createInitialStations(),
    };
    const loadedLegacy = deserializeGameState(serializeGameState(legacySave));
    expect(loadedLegacy).not.toBeNull();
    expect(loadedLegacy!.playerState.shipCells).toHaveLength(4);

    const phase3Save = {
      ...legacySave,
      playerState: {
        ...legacySave.playerState,
        shipCells: createShipFromBlueprint('pirate_carrier'),
        moduleWarehouse: {
          ram_prow: 1,
          shield_gen: 1,
          repair_bay: 1,
          drone_bay: 1,
          weapon_railgun: 1,
          weapon_scatter: 1,
        },
      },
    };
    const loadedPhase3 = deserializeGameState(serializeGameState(phase3Save));
    expect(loadedPhase3).not.toBeNull();
    expect(loadedPhase3!.playerState.shipCells).toHaveLength(11);
    expect(loadedPhase3!.playerState.moduleWarehouse.weapon_railgun).toBe(1);
  });

  it('tracks weapon heat scaling, overheat lockout, and cooling recovery', () => {
    expect(computeWeaponShotHeat('weapon_pulse', 4)).toBe(5);
    expect(computeWeaponShotHeat('weapon_pulse', 10)).toBeGreaterThan(computeWeaponShotHeat('weapon_pulse', 4) * 1.9);

    const stats = calculateShipStats(createShipFromBlueprint('player_starter'));
    let heat = syncHeatWithStats(createHeatState(stats), stats);
    expect(heat.overheated).toBe(false);

    const res = addWeaponHeat(heat, heat.max);
    heat = res.nextState;
    expect(res.triggeredOverheat).toBe(true);
    expect(heat.overheated).toBe(true);

    // 冷却但尚未降到 35% 以下时仍处于过热锁定
    heat = tickHeatCooling(heat, 1.0, 1);
    expect(heat.current).toBeGreaterThan(heat.max * 0.35);
    expect(heat.overheated).toBe(true);

    // 继续冷却至 <= 35% 自动解除过热
    heat = tickHeatCooling(heat, 4.0, 1);
    expect(heat.current).toBeLessThanOrEqual(heat.max * 0.35);
    expect(heat.overheated).toBe(false);
  });

  it('absorbs overload shield before normal shield and decays overload over time', () => {
    const stats = calculateShipStats(createShipFromBlueprint('faction_vanguard'));
    let shield = createShieldState(stats);
    shield.current = 20;
    shield = applyOverloadShield(shield, 200);
    expect(shield.current).toBe(stats.maxShield);
    expect(shield.overload).toBe(200);

    const hit = absorbDamageWithShield(shield, 150);
    expect(hit.overflow).toBe(0);
    expect(hit.nextState.overload).toBe(50);
    expect(hit.nextState.current).toBe(stats.maxShield);

    const decayed = tickShieldRecharge(hit.nextState, 2.0, 1);
    expect(decayed.overload).toBe(0);
  });
});
