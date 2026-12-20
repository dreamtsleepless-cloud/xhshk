export const TILE_SIZE = 24;

export type ModuleCategory = 'core' | 'hull' | 'thruster' | 'weapon' | 'cargo' | 'reactor' | 'shield' | 'utility';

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
  maxShield: number;
  shieldRechargeRate: number;
  shieldRechargeDelaySec: number;
  repairPerTick: number;
  repairIntervalSec: number;
  droneCapacity: number;
  ramProwCount: number;
  ramDamageBonus: number;
  ramRecoilReduction: number;
  momentOfInertia?: number;
  turnRateFactor?: number;
  maxSpeed?: number;
  heatCapacity?: number;
  coolingRate?: number;
  weaponHeatMultiplier?: number;
  adjacentReactorPairs?: number;
}

export type StationRole = 'capital' | 'industry' | 'outpost';

export type RiskRing = 'inner' | 'mid' | 'outer';

export type AirspaceZoneKind = 'safe' | 'free' | 'danger';

export interface AirspaceStatus {
  kind: AirspaceZoneKind;
  label: string;
  ring: RiskRing;
  stationName?: string;
}

export interface StationState {
  id: string;
  name: string;
  factionId: string;
  x: number;
  y: number;
  stationType?: StationRole;
  shopModules?: string[];
  inventory: Record<string, number>;       // 当前库存
  targetInventory: Record<string, number>; // 基准库存，低于基准则涨价，高于则降价
  produces?: Record<string, number>;       // 每秒产出速率
  consumes?: Record<string, number>;       // 每秒消耗速率
  garrisonStrength?: number;               // 当前空间站驻防力量
  maxGarrison?: number;                    // 最大驻防上限
  supplyRatio?: number;                    // 物资补给率（0~1）
  productionBuffer?: Record<string, number>; // 连续生产/消耗小数缓冲
  hirePool?: HireCandidate[];              // 酒馆可雇佣僚机候选池
  hirePoolRefreshAtSec?: number;           // 酒馆池下次刷新时间戳
  missionBoard?: MissionOffer[];           // 悬赏大厅可用合约
  missionBoardRefreshAtSec?: number;       // 悬赏合约下次刷新时间戳
}

export type HullTier = 1 | 2 | 3 | 4;

export type AmbitionId = 'tycoon' | 'warlord' | 'hunter' | 'kingmaker';

export interface AmbitionProgress {
  id: AmbitionId;
  title: string;
  subtitle: string;
  epithet: string;
  achieved: boolean;
  progress: number;
  summary: string;
  nextHint: string;
}

export interface AmbitionSnapshot {
  routes: AmbitionProgress[];
  netWorth: number;
  playerControlledStations: number;
  stargateKeys: number;
  tradeCharters: number;
  playTimeSec: number;
  totalKills: number;
  achievedIds: AmbitionId[];
}

export interface AmbitionAchievedPayload {
  ambition: AmbitionProgress;
  snapshot: AmbitionSnapshot;
}

export interface PlayerState {
  credits: number;
  shipCells: PlacedModule[];
  cargo: Record<string, number>;           // 贸易商品
  moduleWarehouse: Record<string, number>; // 捡到或买到的待拼装模块
  reputation: Record<string, number>;      // 各派系好感（-100 到 100）
  wingmen?: WingmanState[];                // 已雇佣僚机编队
  wingmanOrder?: WingmanOrder;             // 当前僚机战术指令
  activeMissions?: ActiveMission[];        // 已接取的悬赏任务（最多 3 个）
  completedMissionCount?: number;          // 已完成悬赏计数
  bossDefeated?: boolean;                  // 是否已击败失落星冢终局 Boss
  hullTier?: HullTier;                     // 船体级数 T1~T4
  stargateKeys?: number;                   // 远古星门密钥收集数
  tradeCharterStationIds?: string[];       // 已买断贸易特许权的空间站 ID
  achievedAmbitions?: AmbitionId[];        // 已达成的终局霸业路线
  playTimeSec?: number;                    // 累计航行时长（秒）
  totalKills?: number;                     // 累计击毁敌舰数
  savedBlueprints?: SavedBlueprint[];      // 玩家保存的自定义飞船蓝图
  playerDiplomacy?: Record<string, PlayerFactionDiplomacy>; // 玩家与各派系外交条约与宣战状态
  activeEventModifiers?: ActiveEventModifier[];             // 生效中的星域事件增益/减益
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
  ramDamageBonus?: number;
  ramRecoilReduction?: number;
  shieldMax?: number;
  shieldRechargeRate?: number;
  shieldRechargeDelaySec?: number;
  repairAmount?: number;
  repairIntervalSec?: number;
  droneCapacity?: number;
  droneDamage?: number;
  droneRange?: number;
  droneFireRateMs?: number;
  piercing?: boolean;
  maxPierceCount?: number;
  pierceDecay?: number;
  blocksPierce?: boolean;
  pierceDamageReduction?: number;
  coreMaxHpByTier?: Record<string, number>;
  turnRateBonus?: number;
  maxSpeedBonus?: number;
  turretArcDeg?: number;
  autoTrack?: boolean;
  heatPerShot?: number;
  heatCapacityBonus?: number;
  coolingRateBonus?: number;
  pelletCount?: number;
  spreadDeg?: number;
}

export interface ModuleDefinition {
  id: string;
  name: string;
  category: ModuleCategory;
  shortCode?: string;
  description?: string;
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
  stationType?: StationRole;
  shopModules?: string[];
  targetInventory: Record<string, number>;
  initialInventory: Record<string, number>;
  produces?: Record<string, number>;
  consumes?: Record<string, number>;
  maxGarrison?: number;
  initialGarrison?: number;
}

export interface FactionDefinition {
  id: string;
  name: string;
  description: string;
  color: string;
  specialties: string[];
  shortages: string[];
  shopModules?: string[];
  station: StationConfig;
  stations?: StationConfig[];
}

export interface BlueprintCell {
  gx: number;
  gy: number;
  moduleId: string;
}

export interface BlueprintDefinition {
  id: string;
  name: string;
  role: 'player' | 'pirate' | 'convoy' | 'patrol' | 'wingman';
  tier: number;
  cells: BlueprintCell[];
}

export interface SavedBlueprint {
  id: string;
  name: string;
  cells: BlueprintCell[];
  createdAt: number;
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
  shieldAbsorbed?: number;
  reactorExplosions?: Array<{ gx: number; gy: number; damage: number }>;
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
  stationType?: StationRole;
}

export type DockKind = 'station' | 'black_market' | 'player_base';

export interface DockHint {
  stationId: string;
  stationName: string;
  canDock: boolean;
  speedTooHigh: boolean;
  dockKind?: DockKind;
  poiId?: string;
}

export interface WorldNewsEvent {
  id: string;
  stationId: string;
  stationName: string;
  title: string;
  headline: string;
  direction: 'surge' | 'drop';
}

export type CombatFaction = 'player' | 'pirate' | 'convoy' | 'wingman';

export type WingmanPersonality = 'aggressive' | 'defensive' | 'scavenger';

export type WingmanOrder = 'escort' | 'focus' | 'guard';

export interface HireCandidate {
  id: string;
  callsign: string;
  blueprintId: string;
  hireCost: number;
  upkeepCost: number;
  personality: WingmanPersonality;
}

export interface WingmanState {
  id: string;
  callsign: string;
  blueprintId: string;
  personality: WingmanPersonality;
  upkeepCost: number;
  morale: number;
  missedPayments: number;
  shipCells: PlacedModule[];
}

export type FleetRole = 'convoy' | 'patrol' | 'invasion' | 'pirate';

export type DiplomacyStanding = 'allied' | 'neutral' | 'hostile' | 'war';

export interface DiplomacyRelation {
  relation: number;
  status: DiplomacyStanding;
  warExhaustion: number;
}

export interface PlayerFactionDiplomacy {
  status: DiplomacyStanding;
  truceUntilSec?: number;
  tradePact?: boolean;
  militaryAlliance?: boolean;
  warLosses?: number;
  lastSupportCallSec?: number;
}

export type EventModifierKind = 'solar_storm' | 'rare_module_sale' | 'tariff_boom' | 'tariff_blockade';

export interface ActiveEventModifier {
  id: string;
  kind: EventModifierKind;
  label: string;
  factionId?: string;
  stationId?: string;
  expiresAtSec: number;
  shieldRechargeMultiplier?: number;
  rareDropMultiplier?: number;
  moduleDiscount?: number;
  priceMultiplier?: number;
}

export type NarrativeEventCategory = 'faction' | 'encounter';
export type EventTriggerContext = 'space' | 'dock' | 'any';

export interface EventEffectSpec {
  creditsDelta?: number;
  reputationDelta?: Record<string, number>;
  npcRelationDelta?: { factionA: string; factionB: string; delta: number };
  grantModuleId?: string;
  grantCommodity?: { commodityId: string; quantity: number };
  removeCommodity?: { commodityId: string; quantity: number };
  spawnPirateAmbush?: number;
  spawnWingmanBlueprintId?: string;
  modifier?: {
    kind: EventModifierKind;
    label: string;
    factionId?: string;
    durationSec: number;
    shieldRechargeMultiplier?: number;
    rareDropMultiplier?: number;
    moduleDiscount?: number;
    priceMultiplier?: number;
  };
  headline: string;
  outcomeText: string;
}

export interface NarrativeEventOption {
  id: string;
  label: string;
  hint: string;
  requireCredits?: number;
  requireCommodity?: { commodityId: string; quantity: number };
  requireHullNotFullWingmen?: boolean;
  effect: EventEffectSpec;
  riskChance?: number;
  riskEffect?: EventEffectSpec;
}

export interface NarrativeEventDefinition {
  id: string;
  category: NarrativeEventCategory;
  trigger: EventTriggerContext;
  weight: number;
  title: string;
  sender: string;
  description: string;
  requireContraband?: boolean;
  options: NarrativeEventOption[];
}

export type PlayerDiplomacyActionPayload =
  | { action: 'declare_war'; factionId: string }
  | { action: 'negotiate_peace'; factionId: string }
  | { action: 'donate_credits'; factionId: string }
  | { action: 'donate_commodity'; factionId: string; commodityId?: string }
  | { action: 'sign_trade_pact'; factionId: string }
  | { action: 'form_alliance'; factionId: string }
  | { action: 'call_support'; factionId: string }
  | { action: 'instigate'; factionA: string; factionB: string };

export interface FleetShipState {
  id: string;
  blueprintId: string;
  name: string;
  role: 'lead' | 'escort';
  cells: PlacedModule[];
  offsetX: number;
  offsetY: number;
}

export interface WorldFleet {
  id: string;
  factionId: string;
  role: FleetRole;
  x: number;
  y: number;
  vx: number;
  vy: number;
  speed: number;
  originStationId: string;
  targetStationId: string;
  cargo: Record<string, number>;
  ships: FleetShipState[];
  hydrated: boolean;
  aggroPlayer?: boolean;
  strength?: number;
}

export type WorldSimEvent =
  | {
      type: 'convoy_dispatched' | 'convoy_arrived';
      fleetId: string;
      factionId: string;
      originStationId: string;
      targetStationId: string;
      cargo: Record<string, number>;
    }
  | {
      type: 'war_declared' | 'truce_signed';
      factionA: string;
      factionB: string;
      headline: string;
    }
  | {
      type: 'invasion_dispatched';
      fleetId: string;
      factionId: string;
      originStationId: string;
      targetStationId: string;
      headline: string;
    }
  | {
      type: 'station_captured';
      stationId: string;
      stationName: string;
      oldFactionId: string;
      newFactionId: string;
      headline: string;
    };

export interface WorldSimState {
  simTimeSec: number;
  nextFleetSeq: number;
  dispatchCooldownSec: number;
  invasionCooldownSec?: number;
  fleets: WorldFleet[];
  diplomacy: Record<string, Record<string, DiplomacyStanding>>;
  diplomacyMatrix?: Record<string, Record<string, DiplomacyRelation>>;
}

export interface StarMapFleetDot {
  id: string;
  factionId: string;
  role: FleetRole;
  x: number;
  y: number;
  originStationId: string;
  targetStationId: string;
}

export interface PriceHotspot {
  stationId: string;
  stationName: string;
  commodityId: string;
  commodityName: string;
  unitPrice: number;
  multiplier: number;
  direction: 'surge' | 'drop';
}

export type MissionKind = 'bounty_hunt' | 'urgent_delivery' | 'warzone_clear';

export type MissionStatus = 'active' | 'ready_to_claim' | 'expired';

export interface MissionReward {
  credits: number;
  reputation: number;
  bonusModuleId?: string;
}

export interface MissionOffer {
  id: string;
  kind: MissionKind;
  factionId: string;
  originStationId: string;
  title: string;
  description: string;
  targetX: number;
  targetY: number;
  targetStationId?: string;
  commodityId?: string;
  requiredQuantity?: number;
  timeLimitSec?: number;
  targetBlueprintId?: string;
  targetName?: string;
  requiredKills?: number;
  zoneRadius?: number;
  reward: MissionReward;
}

export interface ActiveMission extends MissionOffer {
  status: MissionStatus;
  acceptedAtSec: number;
  expiresAtSec?: number;
  progress: number;
  goal: number;
}

export interface BossZoneInfo {
  id: string;
  name: string;
  x: number;
  y: number;
  radius: number;
  bossName: string;
  defeated: boolean;
}

export interface BossHudStatus {
  name: string;
  x: number;
  y: number;
  defeated: boolean;
  active: boolean;
  coreHp: number;
  coreMaxHp: number;
  shield: number;
  maxShield: number;
}

export interface BossDefeatedPayload {
  bossName: string;
  bountyCredits: number;
  droppedModules: number;
  totalCredits: number;
}

export type PoiKind = 'wreck_graveyard' | 'sos_distress' | 'black_market' | 'rare_asteroids';

export interface PoiState {
  id: string;
  kind: PoiKind;
  x: number;
  y: number;
  ring: RiskRing;
  discovered: boolean;
  cleared: boolean;
  respawnAtSec?: number;
  factionId?: string;
  seed: number;
}

export interface PlayerBaseConvoyState {
  id: string;
  targetStationId: string;
  targetStationName: string;
  x: number;
  y: number;
  returning: boolean;
  payoutCredits: number;
  distressActive: boolean;
  hpRatio: number;
}

export interface HangarShip {
  id: string;
  name: string;
  cells: PlacedModule[];
  storedAt: number;
}

export interface PlayerBaseState {
  id: string;
  x: number;
  y: number;
  claimed: boolean;
  garrisonCleared: boolean;
  name: string;
  level: number;
  autoConvoyEnabled: boolean;
  convoyCooldownSec: number;
  activeConvoy: PlayerBaseConvoyState | null;
  storedCargo: Record<string, number>;
  storedModules: Record<string, number>;
  totalDividendEarned: number;
  hangarShips?: HangarShip[];
}

export interface StarMapSnapshot {
  stations: StationState[];
  fleets: StarMapFleetDot[];
  diplomacyMatrix: Record<string, Record<string, DiplomacyRelation>>;
  playerReputation: Record<string, number>;
  playerX: number;
  playerY: number;
  hotspots: PriceHotspot[];
  missions?: ActiveMission[];
  bossZone?: BossZoneInfo;
  pois?: PoiState[];
  playerBase?: PlayerBaseState;
  playerDiplomacy?: Record<string, PlayerFactionDiplomacy>;
  playerCredits?: number;
  playerCargo?: Record<string, number>;
  simTimeSec?: number;
  activeEventModifiers?: ActiveEventModifier[];
}

export interface WorldState {
  stations: StationState[];
  sim: WorldSimState;
  events?: WorldSimEvent[];
}

export interface SavedGameData {
  version: 1;
  savedAt: number;
  lastDockedStationName?: string;
  playerState: PlayerState;
  shipPosition: { x: number; y: number };
  stations: StationState[];
  worldSim?: WorldSimState;
  pois?: PoiState[];
  playerBase?: PlayerBaseState;
}

export interface HudTelemetryPayload {
  credits: number;
  stats: ShipStats;
  usedCargo: number;
  coreHp: number;
  coreMaxHp: number;
  warehouseCount: number;
  activePirates: number;
  activeConvoys?: number;
  wingmanCount?: number;
  wingmanOrder?: WingmanOrder;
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
  shield?: number;
  maxShield?: number;
  activeDrones?: number;
  maxDrones?: number;
  activeMissions?: ActiveMission[];
  simTimeSec?: number;
  bossStatus?: BossHudStatus;
  airspace?: AirspaceStatus;
  hullTier?: HullTier;
  heat?: number;
  maxHeat?: number;
  overheated?: boolean;
}

export interface ToastPayload {
  message: string;
  level?: 'info' | 'success' | 'warning' | 'danger';
}

export interface PlayerDestroyedPayload {
  destroyedPirates: number;
  collectedModules: number;
  credits: number;
  escapePod?: {
    fee: number;
    nominalFee: number;
    isPartialFee: boolean;
    cargoUnitsLost: number;
    destinationName: string;
  };
}

export type SoundKind =
  | 'pulse'
  | 'railgun'
  | 'scatter'
  | 'module_break'
  | 'core_explosion'
  | 'salvage'
  | 'dock'
  | 'trade';

export interface GameEventMap {
  'dock:open': {
    stationId: string;
    stationState: StationState;
    playerState: PlayerState;
    simTimeSec?: number;
    dockKind?: DockKind;
    playerBase?: PlayerBaseState;
    poiId?: string;
  };
  'dock:state-sync': { stationState: StationState; playerState: PlayerState };
  'base:state-sync': { playerBase: PlayerBaseState; playerState: PlayerState };
  'dock:close': { stationId: string };
  'ship:updated': { shipCells: PlacedModule[]; stats: ShipStats };
  'ship:damaged': { gx: number; gy: number; damage: number; coreDestroyed: boolean };
  'salvage:collected': { kind: 'module' | 'commodity' | 'credits'; itemId: string; quantity: number };
  'trade:completed': { stationId: string; commodityId: string; side: 'buy' | 'sell'; quantity: number; totalPrice: number };
  'hud:update': HudTelemetryPayload;
  'ui:toast': ToastPayload;
  'world:news': WorldNewsEvent;
  'starmap:update': StarMapSnapshot;
  'starmap:toggle': undefined;
  'wingman:order': { order: WingmanOrder };
  'boss:defeated': BossDefeatedPayload;
  'sfx:play': { kind: SoundKind };
  'audio:toggle': undefined;
  'audio:state': { muted: boolean };
  'session:started': { isNewSave: boolean; bossDefeated: boolean };
  'pirate:destroyed': { isBoss: boolean };
  'workshop:installed': { moduleId: string };
  'mission:accepted': { missionId: string };
  'wingman:hired': { wingmanId: string };
  'player:destroyed': PlayerDestroyedPayload;
  'game:load-save': undefined;
  'game:emergency-escape': undefined;
  'game:restart': undefined;
  'game:reset-save': undefined;
  'touch:input': {
    joyActive: boolean;
    dx: number;
    dy: number;
    magnitude: number;
    firing: boolean;
    autoAim: boolean;
    braking: boolean;
  };
  'camera:zoom': { delta: number };
  'dock:request': undefined;
  'ambitions:toggle': undefined;
  'ambitions:update': AmbitionSnapshot;
  'ambition:achieved': AmbitionAchievedPayload;
  'ambitions:viewed': undefined;
  'save-manager:open': undefined;
  'save:snapshot-request': undefined;
  'save:snapshot-ready': { data: SavedGameData };
  'station:capture-prompt': { stationId: string; stationName: string } | null;
  'station:capture-confirm': { stationId: string };
  'diplomacy:action': PlayerDiplomacyActionPayload;
  'dock:diplomacy-sync': {
    playerState: PlayerState;
    diplomacyMatrix: Record<string, Record<string, DiplomacyRelation>>;
    simTimeSec: number;
  };
  'narrative-event:open': { event: NarrativeEventDefinition; playerState: PlayerState };
  'narrative-event:choose': { eventId: string; optionId: string };
  'narrative-event:scan-request': undefined;
  'input:mode-changed': { mode: 'keyboard' | 'gamepad' | 'touch' | 'mouse'; autoAim: boolean };
  'autoaim:toggle': { enabled?: boolean };
  'graphics:quality-changed': { quality: 'high' | 'lite' | 'off' };
  'modal:close-active': undefined;
  'modal:tab-step': { delta: -1 | 1 };
}
