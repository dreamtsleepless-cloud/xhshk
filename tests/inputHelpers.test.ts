import { describe, expect, it } from 'vitest';
import {
  GAMEPAD_DEADZONE,
  applyRadialDeadzone,
  computeTurretAimAngle,
  cycleHostileTarget,
  pickTargetAtWorldPoint,
  resolveAimMode,
  type LockableTarget,
} from '../src/game/input/inputHelpers';
import { computeParallaxOffset } from '../src/game/visuals/Depth25D';

describe('Phase 6-C inputHelpers & 2.5D parallax', () => {
  it('applies radial deadzone cleanly and normalizes stick magnitude', () => {
    const inside = applyRadialDeadzone(0.1, -0.1, GAMEPAD_DEADZONE);
    expect(inside).toEqual({ x: 0, y: 0, magnitude: 0, active: false });

    const edge = applyRadialDeadzone(0.18, 0, GAMEPAD_DEADZONE);
    expect(edge.active).toBe(false);

    const active = applyRadialDeadzone(0, -1, GAMEPAD_DEADZONE);
    expect(active.active).toBe(true);
    expect(active.x).toBeCloseTo(0, 5);
    expect(active.y).toBeCloseTo(-1, 5);
    expect(active.magnitude).toBeCloseTo(1, 5);

    const mid = applyRadialDeadzone(0.59, 0, GAMEPAD_DEADZONE);
    expect(mid.active).toBe(true);
    expect(mid.magnitude).toBeCloseTo(0.5, 3);
  });

  it('arbitrates input modes so keyboard/touch/gamepad never get hijacked by mouse', () => {
    const idleStick = { x: 0, y: 0, magnitude: 0, active: false };
    const activeRightStick = { x: 1, y: 0, magnitude: 0.8, active: true };

    // Pure keyboard with no lock and auto-aim off -> heading mode (ignores stale mouseAimAngle!)
    expect(
      resolveAimMode({
        activeInput: 'keyboard',
        rightStick: idleStick,
        mouseAimAngle: 1.2,
        autoAimEnabled: false,
      }),
    ).toEqual({ mode: 'heading', source: 'none' });

    // Touch mode with auto-aim on -> locks onto autoAimAngle, ignores mouse
    expect(
      resolveAimMode({
        activeInput: 'touch',
        rightStick: idleStick,
        mouseAimAngle: 1.2,
        autoAimEnabled: true,
        autoAimAngle: -0.5,
      }),
    ).toEqual({ mode: 'target', angle: -0.5, source: 'auto' });

    // Gamepad right stick overrides auto-aim
    const padManual = resolveAimMode({
      activeInput: 'gamepad',
      rightStick: activeRightStick,
      autoAimEnabled: true,
      autoAimAngle: -0.5,
    });
    expect(padManual.mode).toBe('manual');
    expect(padManual.source).toBe('gamepad');
    expect(padManual.angle).toBeCloseTo(Math.PI / 2, 5);

    // Mouse mode only controls aim when activeInput === 'mouse'
    expect(
      resolveAimMode({
        activeInput: 'mouse',
        rightStick: idleStick,
        mouseAimAngle: 0.75,
        autoAimEnabled: false,
      }),
    ).toEqual({ mode: 'manual', angle: 0.75, source: 'mouse' });
  });

  it('cycles and picks only hostile targets while filtering out neutral IFF targets', () => {
    const targets: LockableTarget[] = [
      { id: 'neutral_convoy', x: 50, y: 0, isHostile: false },
      { id: 'pirate_b', x: 300, y: 0, isHostile: true },
      { id: 'pirate_a', x: 150, y: 0, isHostile: true },
      { id: 'pirate_dead', x: 80, y: 0, isHostile: true, destroyed: true },
      { id: 'pirate_far', x: 2000, y: 0, isHostile: true },
    ];

    // First cycle picks nearest living hostile (never neutral_convoy!)
    const first = cycleHostileTarget(targets, 0, 0, 1200, null);
    expect(first).toBe('pirate_a');

    // Second cycle advances to next hostile, then wraps
    const second = cycleHostileTarget(targets, 0, 0, 1200, first);
    expect(second).toBe('pirate_b');
    const wrapped = cycleHostileTarget(targets, 0, 0, 1200, second);
    expect(wrapped).toBe('pirate_a');

    // Tapping neutral convoy never locks it; tapping near pirate_b locks it
    expect(pickTargetAtWorldPoint(targets, 50, 0, 60)).toBeNull();
    expect(pickTargetAtWorldPoint(targets, 290, 10, 60)).toBe('pirate_b');
  });

  it('clamps turret sector tracking and computes 2.5D parallax per quality level', () => {
    // Target within sector tracks accurately
    expect(computeTurretAimAngle(0, 0.3, Math.PI * 0.42)).toBeCloseTo(0.3, 5);
    // Target behind ship clamps to max forward sector
    expect(computeTurretAimAngle(0, Math.PI, Math.PI * 0.42)).toBeCloseTo(Math.PI * 0.42, 5);

    expect(computeParallaxOffset(300, -200, 0, 0, 10, 'off')).toEqual({ x: 0, y: 0 });
    const high = computeParallaxOffset(300, -200, 0, 0, 10, 'high');
    const lite = computeParallaxOffset(300, -200, 0, 0, 10, 'lite');
    expect(high.x).toBeCloseTo(36, 4);
    expect(high.y).toBeCloseTo(-24, 4);
    expect(lite.x).toBeCloseTo(high.x * 0.65, 4);
  });
});
