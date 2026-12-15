import { describe, expect, it, vi } from 'vitest';
import { createInitialStations } from '../src/core/economy';
import { TypedEventBus } from '../src/core/eventBus';
import { createShipFromBlueprint } from '../src/core/shipGrid';
import type { GameEventMap, PlayerState } from '../src/core/types';

describe('TypedEventBus', () => {
  it('subscribes, emits, unsubscribes, and supports once/clear', () => {
    const bus = new TypedEventBus<GameEventMap>();
    const onDock = vi.fn();
    const unsub = bus.on('dock:open', onDock);
    const stationState = createInitialStations()[0];
    const playerState: PlayerState = {
      credits: 500,
      shipCells: createShipFromBlueprint('player_starter'),
      cargo: {},
      moduleWarehouse: {},
      reputation: {},
    };

    bus.emit('dock:open', { stationId: 'station_miners_outpost', stationState, playerState });
    expect(onDock).toHaveBeenCalledTimes(1);
    expect(onDock).toHaveBeenCalledWith({
      stationId: 'station_miners_outpost',
      stationState,
      playerState,
    });

    unsub();
    bus.emit('dock:open', { stationId: 'station_guild_hub', stationState, playerState });
    expect(onDock).toHaveBeenCalledTimes(1);

    const onOnce = vi.fn();
    bus.once('salvage:collected', onOnce);
    bus.emit('salvage:collected', { kind: 'module', itemId: 'thruster_ion', quantity: 1 });
    bus.emit('salvage:collected', { kind: 'module', itemId: 'thruster_ion', quantity: 2 });
    expect(onOnce).toHaveBeenCalledTimes(1);

    const selfUnsubListener = vi.fn(() => {
      bus.off('dock:close', selfUnsubListener);
    });
    const peerListener = vi.fn();
    bus.on('dock:close', selfUnsubListener);
    bus.on('dock:close', peerListener);
    bus.emit('dock:close', { stationId: 'station_miners_outpost' });
    expect(selfUnsubListener).toHaveBeenCalledTimes(1);
    expect(peerListener).toHaveBeenCalledTimes(1);
    expect(bus.listenerCount('dock:close')).toBe(1);

    bus.clear();
    expect(bus.listenerCount('dock:close')).toBe(0);
  });
});
