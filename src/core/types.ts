export const TILE_SIZE = 24;

export type ModuleCategory = 'core' | 'hull' | 'thruster' | 'weapon' | 'cargo' | 'reactor';

export interface PlacedModule {
  gx: number;          // 网格相对坐标 X，核心永远固定在 (0, 0)
  gy: number;          // 网格相对坐标 Y
  moduleId: string;    // 对应 modules.json 的 id
  hp: number;          // 当前耐久，归零即摧毁
}

export interface ShipStats {
  totalMass: number;       // 决定加速度与惯性：加速度 = totalThrust / totalMass
  totalThrust: number;
  powerBalance: number;    // 产出 - 消耗，小于 0 时武器与引擎效率减半
  cargoCapacity: number;
  weaponCells: PlacedModule[];
}

export interface StationState {
  id: string;
  name: string;
  factionId: string;
  x: number;
  y: number;
  inventory: Record<string, number>;       // 当前库存
  targetInventory: Record<string, number>; // 基准库存，低于基准则涨价，高于则降价
}

export interface PlayerState {
  credits: number;
  shipCells: PlacedModule[];
  cargo: Record<string, number>;           // 贸易商品
  moduleWarehouse: Record<string, number>; // 捡到或买到的待拼装模块
  reputation: Record<string, number>;      // 各派系好感（-100 到 100）
}

export interface ModuleStats {
  turnRate?: number;
  thrust?: number;
  damage?: number;
  fireRateMs?: number;
  range?: number;
  projectileSpeed?: number;
  cargoCapacity?: number;
  explosionDamage?: number;
}

export interface ModuleDefinition {
  id: string;
  name: string;
  category: ModuleCategory;
  mass: number;
  maxHp: number;
  powerDelta: number;
  cost: number;
  color: string;
  stats: ModuleStats;
}

export interface CommodityDefinition {
  id: string;
  name: string;
  basePrice: number;
  volume: number;
  illegal: boolean;
  color: string;
  description: string;
}

export interface StationConfig {
  id: string;
  name: string;
  x: number;
  y: number;
  targetInventory: Record<string, number>;
  initialInventory: Record<string, number>;
}

export interface FactionDefinition {
  id: string;
  name: string;
  description: string;
  color: string;
  specialties: string[];
  shortages: string[];
  station: StationConfig;
}

export interface BlueprintCell {
  gx: number;
  gy: number;
  moduleId: string;
}

export interface BlueprintDefinition {
  id: string;
  name: string;
  role: 'player' | 'pirate';
  tier: number;
  cells: BlueprintCell[];
}

export type PlacementFailureReason =
  | 'invalid_coords'
  | 'unknown_module'
  | 'occupied'
  | 'core_restricted'
  | 'not_adjacent';

export interface PlacementValidationResult {
  valid: boolean;
  reason?: PlacementFailureReason;
}

export interface PlaceModuleResult {
  valid: boolean;
  reason?: PlacementFailureReason;
  cells: PlacedModule[];
}

export interface RemoveModuleResult {
  removed: boolean;
  remainingCells: PlacedModule[];
  detachedCells: PlacedModule[];
}

export interface DamageCellResult {
  hit: boolean;
  destroyedCell: PlacedModule | null;
  detachedCells: PlacedModule[];
  remainingCells: PlacedModule[];
  coreDestroyed: boolean;
}

export type TradeFailureReason =
  | 'unknown_commodity'
  | 'invalid_quantity'
  | 'insufficient_station_stock'
  | 'insufficient_cargo_space'
  | 'insufficient_credits'
  | 'insufficient_player_cargo';

export interface TradeQuote {
  commodityId: string;
  unitPrice: number;
  multiplier: number;
  basePrice: number;
  stationInventory: number;
  targetInventory: number;
}

export interface TradeResult {
  success: boolean;
  reason?: TradeFailureReason;
  unitPrice: number;
  totalPrice: number;
  quantity: number;
  playerState: PlayerState;
  stationState: StationState;
}

export interface StationBeacon {
  id: string;
  name: string;
  factionId: string;
  color: string;
  x: number;
  y: number;
}

export interface DockHint {
  stationId: string;
  stationName: string;
  canDock: boolean;
  speedTooHigh: boolean;
}

export interface WorldNewsEvent {
  id: string;
  stationId: string;
  stationName: string;
  title: string;
  headline: string;
  direction: 'surge' | 'drop';
}

export interface SavedGameData {
  version: 1;
  savedAt: number;
  playerState: PlayerState;
  shipPosition: { x: number; y: number };
  stations: StationState[];
}

export interface HudTelemetryPayload {
  credits: number;
  stats: ShipStats;
  usedCargo: number;
  coreHp: number;
  coreMaxHp: number;
  warehouseCount: number;
  activePirates: number;
  shipX: number;
  shipY: number;
  speed: number;
  zoom: number;
  cameraCenterX: number;
  cameraCenterY: number;
  viewportWidth: number;
  viewportHeight: number;
  stations: StationBeacon[];
  dockHint: DockHint | null;
}

export interface ToastPayload {
  message: string;
  level?: 'info' | 'success' | 'warning' | 'danger';
}

export interface PlayerDestroyedPayload {
  destroyedPirates: number;
  collectedModules: number;
  credits: number;
}

export interface GameEventMap {
  'dock:open': { stationId: string; stationState: StationState; playerState: PlayerState };
  'dock:state-sync': { stationState: StationState; playerState: PlayerState };
  'dock:close': { stationId: string };
  'ship:updated': { shipCells: PlacedModule[]; stats: ShipStats };
  'ship:damaged': { gx: number; gy: number; damage: number; coreDestroyed: boolean };
  'salvage:collected': { kind: 'module' | 'commodity' | 'credits'; itemId: string; quantity: number };
  'trade:completed': { stationId: string; commodityId: string; side: 'buy' | 'sell'; quantity: number; totalPrice: number };
  'hud:update': HudTelemetryPayload;
  'ui:toast': ToastPayload;
  'world:news': WorldNewsEvent;
  'player:destroyed': PlayerDestroyedPayload;
  'game:restart': undefined;
  'game:reset-save': undefined;
}
