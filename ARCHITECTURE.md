# 《星海拾荒客》架构与防崩规范

## 1. 技术栈锁定
- 构建工具：Vite + TypeScript（开启 strict 模式）
- 游戏渲染：Phaser 3（Arcade Physics，禁用 Matter.js 以避免刚体拼装抖动）
- 界面层：原生 TypeScript DOM 浮层（用于空间站交易、拼船工坊与 HUD）
- 测试框架：Vitest

## 2. 严格三层架构与单向依赖铁律
依赖方向严格为：`src/game` & `src/ui` -> `src/core` -> `src/data`。
1. `src/core/` **绝对禁止** `import Phaser` 或访问 `window/document`。所有飞船属性计算、断体 BFS、经济定价、派系模拟必须保持纯函数或无头状态机，确保可被 Vitest 直接测试。
2. 禁止在逻辑代码里硬编码模块数值、商品价格或派系名，必须从 `src/data/*.json` 读取。
3. `src/game/` 与 `src/ui/` 禁止互相直接持有复杂引用，统一通过 `src/core/eventBus.ts` 广播事件（如 `dock:open`、`ship:updated`、`salvage:collected`）。

## 3. 飞船网格与精确受击规范
- 每个模块网格尺寸固定为 `TILE_SIZE = 24` 像素。
- 坐标 `(0, 0)` 永远是 `core` 类型模块，不可移除；核心血量归零即飞船坠毁。
- 物理移动：飞船为 `Phaser.GameObjects.Container`，挂载圆形 Arcade Body（半径由当前模块最大外接距离动态更新），采用带阻尼的 2D 惯性飞行（推重比 = `totalThrust / totalMass`）。
- 精确受击：子弹进入飞船外接圆后，通过逆向旋转矩阵转换至飞船局部坐标系并取整得到 `(gx, gy)`，命中该格模块并扣血；模块摧毁后必须调用 `core/shipGrid.ts` 执行 BFS 连通检查，将脱落模块转为 `SalvageItem` 实体。

## 4. 零外部美术资源原则（MVP 阶段）
- 禁止引用本地 `.png/.mp3` 文件路径（防止 404 或资源加载卡死）。
- 所有视觉元素必须在 `ProceduralAssets.ts` 中通过 `Phaser.Graphics` 代码绘制纹理与粒子；音效（如需）使用 Web Audio API 合成基础脉冲声。

## 5. 代码整洁与验收红线
- 单文件代码尽量控制在 300 行以内；若 `SpaceScene.ts` 膨胀，必须拆分到 `entities/` 或专用 Manager。
- 每次完成一个里程碑，必须依次通过以下三项检查才能交付：
  1. `npx tsc --noEmit` 零类型错误；
  2. `npm test` 全部单元测试通过；
  3. 启动 Vite 开发服务器，在内置浏览器打开页面确认画面正常渲染且 Console 零报错。

## 6. 第二阶段扩展规范

### 6.1 宏观模拟与微观具象化严格分离
- **宏观模拟层（`src/core/worldSim.ts` 等纯逻辑模块）**：严格遵守 `src/core/` 纯逻辑铁律，**禁止** `import Phaser` 或访问 `window/document`。负责后台推进宏观舰队航线、派系外交演化、空间站驻防状态与视野外抽象结算，必须配备对应 Vitest 单元测试。
- **微观具象化层（`src/game/FleetDirector.ts`）**：位于 `src/game/` 层，仅负责滞回窗口（Hysteresis）内的实体生命周期管理：
  - 当宏观舰队进入玩家周围 **`2000px`** 半径内时，将其具象化为 `ShipEntity` 实例并接入战斗/拾荒循环；
  - 当已具象化的舰队离开玩家 **`2500px`** 半径外时，及时回收销毁物理实体，并将最新世界坐标、航向/状态及剩余模块耐久（`PlacedModule[]`）写回宏观世界状态，防止幽灵实体堆积或状态丢失。
- 配合 `SpaceScene.ts` 的 300 行上限红线，所有第二阶段场景级舰队编排、滞回调度与联动逻辑必须收口到 `FleetDirector.ts` 等专用模块，严禁直接膨胀 `SpaceScene.ts`。

### 6.2 数据结构向后兼容的增量扩展
- 对 `src/core/types.ts`（如 `PlayerState`、`StationState`、`SavedGameData`、`BlueprintDefinition`、`HudTelemetryPayload`、`GameEventMap`）及 `src/data/*.json` 仅做**向后兼容的增量扩展**：新增字段必须设为可选或通过归一化/工厂函数提供默认值，确保既有存档与全部现有单元测试（`tests/*.test.ts`）零破坏。
- 扩展 `PlayerState` 或 `StationState` 字段时，必须同步维护 `src/core/economy.ts`（`clonePlayerState` / `cloneStationState`）、`src/core/workshop.ts`（`clonePlayer`）、`src/game/scenes/SpaceScene.ts` 与 `src/ui/DockModal.ts` 中的状态克隆逻辑，避免停靠交易或工坊同步时丢失新增字段。

### 6.3 新增状态全量纳入现有存档系统
- 所有新增的**舰队（fleets）**、**外交（diplomacy）**、**驻防（garrisons）**、**僚机（wingmen）**状态都必须纳入 `SavedGameData`，通过 `src/core/storage.ts`（`SAVE_STORAGE_KEY = 'xhshk_save_v1'`）统一执行序列化、反序列化校验与持久化。
- `deserializeGameState` 必须向下兼容缺少第二阶段扩展字段的旧版 v1 存档（自动补全安全默认值），同时对已存在的新字段执行严格类型与结构校验，防止损坏存档导致运行时崩溃。
