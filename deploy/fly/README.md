# fly-chess 部署说明（绿联 NAS Docker）

> **3.2.4 之上（最新热更）：三国军棋铁路直达/阻挡与扛旗判负修复**：新增邻国倒数第二排直达轨道 `ROUTE_TRACKS`（倒数第二排任意格 ↔ 邻国倒数第二排任意格，弧线穿过两端对应的两个公共门位格并纳入轨道，门位/翼轨/倒二排上有子阻挡即停、不绕过第三国）；`RAIL_ADJ` 同步经公共门位连接；`battle` 军旗判定提前到炸弹之前（军棋/四国/三国同步），炸弹攻军旗也直接扛旗出局并清空全部棋子。纯前端热更（dist），测试：lobby-e2e 165。
>
> **黑白棋翻转动画 + 四国/三国军棋复盘 + 军棋 AI 增强**：黑白棋被翻棋子逐枚翻转（`FLIP_MS=340` 水平压缩/展开，旧色→新色）；四国/三国军棋同军棋一样按手自动录到 sessionStorage（`siguo_record_*`/`sanguo_record_*`），结束后「复盘」弹窗逐步回看；军棋/四国/三国 AI 增加军旗被威胁必回吃/换掉来犯子、被吃后优先回吃、1-ply 避免送子、三国军棋护送军旗避开危险格。纯前端热更（dist），测试：lobby-e2e 163、API 128+18+35、timers 25、pad 40、引擎 34、棋种 11。
>
> **五子棋/黑白棋悔棋 + 复盘，全部 9 个游戏可认输**：服务端新增 `action:'undo'` / `'undo-respond'`（`applyBoardGameUndo` 按保留 `moves` 重放重建，`pendingUndo` 随 `publicTable` 下发；对电脑立即生效、对真人需对方同意）与 `action:'resign'`（auth 游戏五子棋/黑白棋/飞行棋；relay 游戏由房主端 `intent:{type:'resign'}` 处理）；五子棋/黑白棋前端自动录制 `bg_record_<kind>_v1`（sessionStorage）并提供复盘弹窗；全部游戏侧栏/顶栏新增二次确认「认输」按钮。测试：API tables 128 项、lobby-e2e 157 项、timers 25、pad 40、引擎 34、棋种 11。
>
> **跳棋顺时针轮转 + 先手顺序（军棋/跳棋/斗兽棋）**：① 跳棋行棋顺序改为严格顺时针：`CLOCKWISE_COLORS=[red,orange,yellow,blue,green,purple]`（下红→左下橙→左上黄→上蓝→右上绿→右下紫），`activeSeats()` 用 `clockwiseSort` 排序不再依赖座位插入顺序；服务端 `CHECKERS_SEATS_BY_PLAYERS` 同步为 2 人 `[red,blue]`、3 人 `[red,yellow,green]`（红→黄→绿）、6 人 `[red,orange,yellow,blue,green,purple]`。② 五子棋/黑白棋改为固定执黑先行（坐到黑方座位即先手，`startGame` 直接 `state.turn='black'`，不提供 `first` 规则）；军棋/跳棋/斗兽棋新增规则 `first`（`me` 玩家先手默认 / `ai` 电脑先手）：服务端 `GAME_DEFS`/`applyRules` 支持；军棋/斗兽棋/跳棋由 `room.rules.first` 在 `armyFirstSeat`/`jungleFirstSeat`/`firstSeatFor` 决定初始 turn（军棋布阵完成时也按规则设置 `full.turn` 与「X方先行」日志；跳棋电脑先手为从房主起顺时针下一位电脑座位先手）。服务端 `server.mjs` 有改动，部署需重建容器。测试：API tables 114 项（新增先手规则 14 项）、lobby-e2e 141 项（新增三款 relay 电脑先手断言、跳棋顺时针 3/6 人断言）。

> **3.2.4 之上（最新热更）：三款军棋保守自动标记 + 军棋我方棋盒**：① 自动标记（`autoMarkObserve`，军棋/四国/三国同步）：不亮明具体兵种，仅本机 `marks` 自动推断敌方幸存子——未标/旧标为特殊子时标“比阵亡子大一级”（如连长阵亡→营长）；撞死在对方后两排（`rel<=1`，可能埋雷）不标；己方司令撞死→标地雷；己方地雷被挖→标工兵；已有普通标记更大或相等保留、更小才覆盖。`__army/__siguo/__sanguo` 增 `clearMarks/setMark/syncView` 钩子。② `/army/` 侧栏新增「我方棋盒」记牌器：己方 25 子按兵种排成 5×5 筹码，阵亡自动置灰＋删除线，显示存活数（翻翻棋/观战隐藏）。测试：`lobby-e2e.mjs` 137 项（新增军棋棋盒初始/置灰、三款军棋自动标记规则断言）。

> **3.2.4 之上（最新热更）：军棋（暗棋）修复战斗泄露 + 自动录制/复盘**：① 三款军棋（军棋/四国/三国）暗棋战斗后不再自动把攻守双方 `revealed = true`（此前敌方大子吃掉己方棋子后会被直接亮明具体兵种，等同系统自动标记「司令」泄露暗子）；战报仍只给相对大小，敌方幸存子保持暗面，司令阵亡亮军旗规则保留。② `/army/` 新增自动录制：每手后的状态快照写入 `sessionStorage`（`army_record_${table}_${startedAt}`，仅浏览器会话、关闭标签页清除，不上传服务器）；对局结束后顶部出现「复盘」按钮，弹窗内可逐步/滑杆/自动播放回看双方棋子与战报（房主按完整状态录制、非房主按可见视角录制；翻翻棋同样支持）。测试：`lobby-e2e.mjs` 133 项（新增 军棋战斗不自动亮明/无自动标记、自动录制 sessionStorage 与复盘打开/步进/末手/关闭断言）。

> **3.2.4 之上（当前）：三国军棋改为真正的丫字形 120° 三向对称棋盘**：三块**相同的 6×5 长方形阵区**绕中心互成 **120°**——魏（下，90°）、蜀（左上，210°）、吴（右上，330°），格块随臂旋转 0°/120°/240°（棋子/行营文字反向旋转保持水平）；中央九宫 = 三国各 3 格门位（共 9 格，绕中心成三角）+ 正中「顶」格 1 格；共 **100 格**（各 30+9+1）、15 行营、75 子（50 暗），**C3 旋转对称**（`c3Symmetry` 校验，取代旧镜像）。绝对定位单位坐标布局（`CELL_POS`/`VIEW`，比例 ≈1.14），SVG 以单位坐标绘制三块旋转底板 + 圆台 + 铁路；铁路 **18 条直线轨**（各国底线/前线/左右翼至门位/侧门位连线/登顶直道）+ **3 条内收弧线**（相邻两国翼侧前角）；普通棋子按方向轴直行、弧线延续，工兵与军旗 BFS 拐弯。主页卡片插图/简介同步。测试：`lobby-e2e.mjs` 130 项（三国断言更新为 100 格 / 18 直线轨 / 3 弧线 / C3 对称 / 0-120-240 旋转）、`timers-e2e` 25、`pad-e2e` 40、API 154、引擎 45 全过。
> **3.2.4（当前）**：**四国军棋铁路修正 + 斗兽棋动物卡通棋子**：① 四国四角弧线由外凸改为**内收**（绕九宫角点，靠近棋盘中心控制点，等于原弧旋转 180°）；铁路直线合并贯通为 14 条 `STRAIGHT_TRACKS`（底线/前线各 4 + `c6/c10/r6/r10` 贯通长直线 4 + 九宫中线 2），普通棋子（除工兵）沿直线可直行任意格并可从己方倒数第二排直达对家倒数第二排，行至弧线端点方向吻合时可沿内弧（视为直道延续）转入相邻方位倒数第二排（`ARC_NEXT/ARC_START`），有子阻挡即停、直角交叉不能转弯；工兵仍可任意拐弯。② 斗兽棋棋子不再写汉字/数字，改为 canvas 绘制的 8 种动物卡通头像（鼠/猫/狗/狼/豹/虎/狮/象，红蓝仅底色区分）。测试：`lobby-e2e.mjs` 130 项（四国断言改为 14 条直线 + 4 条内收弧线；新增直通对家/邻家底线、阻挡、不可直角转弯、工兵可拐弯校验）。版本号 3.2.4。
> **3.2.3**：**三国军棋倒三角对称重排 + 三款军棋标记与观战优化**：① 三国棋盘改为倒三角 ▽ 摆放、左右镜像对称，三国阵区改为对称楔形（每方 30 格 = 23 兵站 + 5 行营 + 2 大本营，本地层 `s=0..6` 三角 + `s=7` 两格军门；大本营在角上 `s=1`，行营 `[2,0][2,2][4,0][4,2][4,4]`）；魏（下）、蜀（左上）、吴（右上）；铁路改 15 条（每国前线 `s=6` + 两翼 `flank-a/b`；三边联络线 3 条；穿过顶格沿三轴的登顶直道 3 条）；中原高地改为顶格周围 19 格正六边形，中原三营 `(6,3)(6,6)(3,6)`；公路 6 向 + 行营本地斜角 `(s,t)↔(s+2,t+1)`；布阵地雷限靠角 0~3 层、炸弹禁前线/军门（6、7 层）。② 四国军棋与三国军棋新增敌方暗子标记（点击未知敌子弹出 12 兵种面板，青色徽章仅本机可见、`localStorage` 持久、亮明后自动隐藏；棋子加不透明 `uid` 随视图下发；四国 `siguo_marks_`、三国 `sanguo_marks_`）。③ 三款军棋观战优化：`viewFor(full, null)` 加 `seat != null` 守卫，观战视图只含已亮明棋子；走空位的日志改为「XX 走了一步」不再泄露兵种；观战文案说明看不到暗子兵种。测试：`lobby-e2e.mjs` 130 项（新增 四国/三国标记与清除、三款军棋观战不泄露暗子与战报、三国对称盘断言 136 格 / 对称楔形 30 格 / 18 行营 / 19 格高地 / 15 条铁路 / 镜像对称）。版本号 3.2.3。
> **3.2.2**：**三国军棋改为真正的三角形棋盘**：废弃「四国棋盘少一家」的 17×17 十字盘（145 格、上方高地），改为等边三角格点棋盘（每边 16 点 / 136 格）：魏（上）、蜀（左下）、吴（右下）各据一角 6×5 阵区（30 格，互为 120° 旋转），中央 46 格为中立区（三翼走廊 + 顶格），顶格 `(5,5)` 为棋盘正中，中原高地 = 距顶格六角距离 ≤ 2 的中立 10 格，另设中原三营 3 个中立行营；铁路 18 条（各国城内 4 条 + 三边联络线 3 条 + 穿越顶格金色登顶直道 3 条）；三角格点 6 向公路、行营本地斜角；页面由 17×17 CSS 网格改为按三角格点等距绝对定位（棋盘比例 17.4/15.2），窄屏棋子单字简称避免溢出。测试：`lobby-e2e.mjs` 123 项（三国断言更新为 136 格 / 每排 1..16 格递增成三角形 / 三国各 30 格 / 18 行营 / 10 格高地 / 18 条铁路）。版本号 3.2.2。
> **3.2.1**：**四国军棋棋盘按标准版重做 + 四家四色**：标准 129 点（四方各 6×5 + 中央九宫 3×3，无中央行营；17×17 网格中九宫用行/列 6,8,10 隔行隔列的 9 个点表示）；铁路改为每方底线整行 + 两侧纵线 + 九宫纵横铁道（贯通每方前线左/中/右三点）+ 四方前线环形铁路与四角弧形线；普通棋子可沿直线/弧线，工兵可铁路任意拐弯。四国棋子改为每玩家独立颜色（南红/西蓝/北紫/东绿），暗子背面也按玩家分色；三国暗子背面同样按国家分色。测试：`lobby-e2e.mjs` 123 项（新增 129 点/20 行营/9 宫/四色背面/铁路规则断言）。
> **3.2.0**：**跳棋支持 2 / 3 / 6 人**：跳棋桌子新增规则「玩家人数」（2 人红/蓝；3 人红/绿/黄各占相隔 120° 的角；6 人六角六方），服务端按 `rules.players` 动态座位（`seatsOf(t)`），3/6 人新增座位需补满真人或电脑，减少人数前校验多余座位已腾空；页面按 6 色绘制棋臂/棋子/进度，AI 与轮转按当前人数运行。**新增游戏「三国军棋」`/sanguo/`**：魏（左/蓝）、蜀（下/红）、吴（右/绿）三方各自为战，各 25 子三暗布阵；17×17 棋盘上方为中立中原高地，三国铁道与围绕高地的环形弧线铁道连通；工兵与军旗可在铁路上任意拐弯，军旗可离开大本营且不能吃子；军旗登顶高地「顶」格立即获胜，或淘汰其他势力一统天下；司令阵亡亮军旗；复制四国军棋的中继/计时/掉线接管/手机手柄能力，主页导航改为 9 张卡片，服务端 `GAME_DEFS`/healthz `games` 增加 `sanguo`。测试：`tables.test.mjs` 101 项、`timers.test.mjs` 18 项、`controller.test.mjs` 35 项；`lobby-e2e.mjs` 121 项、`timers-e2e.mjs` 25 项、`pad-e2e.mjs` 40 项（全部通过）。
> **3.1.0**：**手机当手柄（8 个游戏，两种方式都支持）**：① 扫码 `?table=N` 直接入座当玩家；② 电脑端「📱 手机手柄」生成一次性二维码（`/<game>/?control=CODE&table=N`，2 分钟有效，`CONTROL_CODE_TTL_MS` 可调）→ 手机扫码绑定到电脑同一座位（不占额外座），直接进入同款对局界面并与大屏同步（五子棋/黑白棋落子、军棋/四国、跳棋、斗兽棋、井字棋走子/布阵）；飞行棋手柄端点「开启摇一摇」后用 `DeviceMotion` 摇一摇掷骰（iOS 需 HTTPS + 手势授权，不支持时提示回退大屏按钮）；PC 端可查看在线手柄并断开，手机断线/离开不影响电脑对局。服务端新增 `POST /control/pair`、`POST /control/claim`、`action: control-kick`，手柄 token 与主 token 共享座位、权限受限于玩家操作（不能 start/改规则/关桌/publish）；座位在线判定按「主 token 或任一手柄在线」，双端都掉线 1 分钟才电脑接管，任一端重连即交还控制权。局域网 HTTP 扫码链接自动改用 `https://fly.hebin.me`（可用 `PUBLIC_ORIGIN` 覆盖）。**四国军棋**新增**司令阵亡亮军旗**（南/西/北/东任一方司令阵亡后在所有人视图金色高亮该方军旗 + 坐标日志）。测试：`tests/controller.test.mjs`（35 项）+ `tests/pad-e2e.mjs`（37 项，390×844 手机视口实测 8 个游戏）；`lobby-e2e.mjs` 103 项（含四国亮旗）、`timers.test.mjs` 18 项、`timers-e2e.mjs` 22 项、`tables.test.mjs` 88 项。
> **3.0.0**：废弃「创建房间 / 房间号」，改为**每个游戏 10 张固定桌子**（`/api/tables*` + SSE）：进入游戏先看到 10 张桌子，选一张「坐下」，第一个坐下的人自动成为房主（加电脑、改规则、设密码、开始 / 再来一局）；邀请链接 / 二维码改为 `?table=N`；8 个游戏（飞行棋 / 五子棋 / 黑白棋 / 军棋 / 四国军棋 / 跳棋 / 斗兽棋 / 井字棋）全部复用同一套大厅（`dist/shared/tables.js` + `tables.css`）。新增：军棋与四国军棋**先排兵布阵再开战**、军棋绘制**铁道**、四国军棋相邻国家拐角处**弧形转弯铁道**（可沿弧线连续过弯）、跳棋棋盘美化（木质六角星 + 立体玻璃棋子）与**跳跃动画**（抛物线腾空越过棋子、金色弧线轨迹/残影/阴影/落地水波，连续跳跃逐段播放，房主与客人端同步；后台标签页定时器兜底）。五子棋/黑白棋页面拆分了 `#lobby-root` 与 `#game-root` 两个容器，修复走子后大厅刷新覆盖对局的问题；另加断线宽限（2 分钟无重连自动释放座位/移交房主，期间刷新可续座）；军棋暗棋支持**标记敌方未知子**（仅自己可见、刷新保留、随棋子移动）与**司令阵亡自动亮出该方军旗**（金色脉冲描边 + 日志坐标）。**多人计时与掉线接管**：每步限时 1 分钟（`TURN_LIMIT_MS` 默认 60000），超时电脑自动代走一步/完成该回合（军棋/四国布阵超时也会自动布阵）；对局中掉线 1 分钟（`OFFLINE_TAKEOVER_MS` 默认 60000）后电脑接管该座位（座位保留），原会话重连即清除 `auto` 交还控制权；未开局断线仍用 `DISCONNECT_GRACE_MS`（默认 120000）释放座位；`publicTable` 新增 `turnLimitMs / offlineTakeoverMs / turnDeadline / seats[].connected|auto`。测试：`tests/tables.test.mjs`（88 项）+ `tests/timers.test.mjs`（18 项），浏览器 `tests/lobby-e2e.mjs`（102 项）+ `tests/timers-e2e.mjs`（22 项）。
> 2.1.1 起：服务端 `server.mjs` 增加**联机房间**（`/api/rooms*` + SSE），依赖 `dist/server/core.mjs`（构建时由 `scripts/build-core.mjs` 自动生成，随 dist 一起部署）；`/healthz` 会返回 `roomReady: true/false`。（`/api/rooms*` 已在 3.0.0 被 `/api/tables*` 取代）
> 2.2.0 起：可选天气（下雨 / 台风 / 打雷）与叠子开关（默认关，默认不叠子一起走）；房间 `set-rules` 支持 `weathers` / `stack`，`applyMove` 注入服务端随机数。
> 2.7.0 起：新增 `/siguo/`（四国军棋）、`/jungle/`（斗兽棋）、`/tictactoe/`（井字棋）；导航页八张卡片；`/siguo` `/jungle` `/tictactoe` 也 301 补斜杠；healthz `games` 列表同步扩展。三款新游戏均为单页静态（电脑对战 / 双人，无房间），逻辑在各自 `game/site/<name>/index.html` 内。
> 2.6.0 起：`/army/`（军棋：暗棋 / 翻翻棋）与 `/checkers/`（跳棋）上线，导航页五张卡片并新增「正在进行的房间」列表（`GET /api/rooms`）。
> 2.5.0 起：房间支持多棋种（`POST /api/rooms {type}`：`fly` / `gomoku` / `reversi`，`GET /api/rooms?type=` 可按棋种筛选；五子棋/黑白棋座位为 `black`/`white`，走子 `action: 'move', {move:{r,c}}`，服务端用 `dist/server/core.mjs` 里的 `createGomoku/gomokuPlace/chooseGomokuAiMove`、`createReversi/reversiPlace/chooseReversiAiMove` 做权威判定与电脑走子；五子棋 `set-rules {renju}` 切换禁手）。飞行棋叠子规则修正：开启叠子后归位直道同一格也能叠子编队一起走（门垫起飞仍单架）。
> 2.4.0 起：`fly.hebin.me` 改为棋类站点 —— `/` 是游戏导航页，飞行棋移到 `/fly/`，新增 `/gomoku/`（五子棋）与 `/reversi/`（黑白棋）；`/fly`、`/gomoku`、`/reversi` 自动 301 补斜杠，`/fly/*` 无扩展名路径回落 `/fly/index.html`；房间 API 仍在站点根 `/api/rooms*`。
> 2.3.0 起：所有对局都必须开房间；主页只有开房间 + 已存在的房间列表（`GET /api/rooms`），座位/电脑/规则/天气/叠子/速度/房间密码全部移入房间大厅；房间支持密码（创建时可选、房主可在房间内 `set-password` 设置/清除）、`close-room` / `leave-room`；`fast` 房间电脑间隔 50ms。

线上地址：<https://fly.hebin.me>（内网：`http://192.168.188.102:10005`）
部署时间：2026-12-15。服务内容：`game/` 构建出的整站（导航页 + 飞行棋 `/fly/` + 五子棋 `/gomoku/` + 黑白棋 `/reversi/` + 军棋 `/army/` + 跳棋 `/checkers/` + 四国军棋 `/siguo/` + 斗兽棋 `/jungle/` + 井字棋 `/tictactoe/`，静态 SPA + 零依赖 Node 服务器）。

## 旧版情况（已备份，可回滚）

- 旧容器：镜像 `ghcr.io/hebin123456/fly-chess:latest`（v1.5.4，2026-11-16 构建），
  是一套「平板当棋盘 + 手机扫码加入 + 陀螺仪掷骰」的多人版（Express + socket.io + qrcode）。
- 旧版文件备份：`/volume1/docker/fly/backup/app-v1.5.4.tar.gz`（server.js、package*.json、src/、public/，不含 node_modules）。
- 旧版 compose 备份：`/volume1/docker/fly/backup/docker-compose.yaml.bak.20261215-173535`。
- 旧镜像仍保留在 NAS 本地（`ghcr.io/hebin123456/fly-chess:latest`），未删除。

### 回滚到旧版多人版

```bash
cd /volume1/docker/fly
cp backup/docker-compose.yaml.bak.20261215-173535 docker-compose.yaml
docker compose up -d --force-recreate
```

## 当前部署（新版）

NAS 上的目录：

```
/volume1/docker/fly/
├─ docker-compose.yaml        # compose 工程 fly / 服务 fly-chess
├─ app/
│  ├─ server.mjs              # 零依赖 Node 静态服务器（本仓库 deploy/fly/server.mjs）
│  └─ dist/                   # 整站构建产物（game/dist）：index.html（导航）
│                             #   fly/（飞行棋 index.html、assets/*、board.svg）
│                             #   gomoku/index.html、reversi/index.html（+ 根级 assets/ 为其脚本样式）
│                             #   army/index.html、checkers/index.html、siguo/index.html、
│                             #   jungle/index.html、tictactoe/index.html（单文件静态）
│                             #   shared/（旧版共享模块与样式的兼容路径）
│                             #   server/core.mjs（规则引擎，含飞行棋/五子棋/黑白棋，服务端权威判定）
└─ backup/                    # 旧版备份（见上）
```

- 镜像复用 NAS 本地已有的 `node:22-alpine`（无需构建自定义镜像、无需拉取外网）。
- 端口：`10005:3000`（与旧版一致，cloudflared 隧道 `fly_cloud-cloudflared-1` 无需改动）。
- 容器名 `fly-chess`、`restart: unless-stopped`、挂载 `app/server.mjs` 与 `app/dist`（只读）。
- 健康检查：`wget -qO- http://127.0.0.1:3000/healthz`，返回 `{"ok":true,"app":"flygames","version":"3.2.4","tables":...,"games":["fly","gomoku","reversi","army","siguo","sanguo","checkers","jungle","tictactoe"],"roomReady":true}`。
- `/assets/*` 和 `/fly/assets/*` 文件名带内容哈希，浏览器可缓存一年。HTML 入口及旧版未带哈希的路径通过 ETag 验证更新。
- 大于等于 1 KiB 的文本资源与公开桌况按浏览器支持情况选择 Brotli、gzip 或原文。静态文件按版本与编码在进程内复用，最多缓存 96 项，每项原文件不超过 256 KiB。公开桌况仍为 `no-store`，不会缓存对局数据。SSE 保持实时推送。

## 更新代码（下次发版）

在项目根目录（Windows 本机）：

```bash
cd game && npm run build && cd ..                 # 产出 game/dist
rm -rf /tmp/fly-stage && mkdir -p /tmp/fly-stage && cp -r game/dist /tmp/fly-stage/dist && cp deploy/fly/server.mjs /tmp/fly-stage/
tar -czf /tmp/fly-app.tgz -C /tmp/fly-stage server.mjs dist
export NAS_PASS='<nas 密码>'
MSYS_NO_PATHCONV=1 python scripts/nas_ssh.py -f /tmp/fly-app.tgz /tmp/fly-app.tgz
# 关键：解压到「现有的」/volume1/docker/fly/app 目录里原地覆盖，不要 rm -rf 或重命名 app（否则容器 bind mount 仍指向旧目录 inode，页面不会更新）
MSYS_NO_PATHCONV=1 python scripts/nas_ssh.py 'tar -xzf /tmp/fly-app.tgz -C /volume1/docker/fly/app && rm -f /volume1/docker/fly/app/dist/board.svg && cd /volume1/docker/fly && docker compose up -d --force-recreate >/dev/null && curl -s http://127.0.0.1:10005/healthz'
# 注：dist/board.svg 是 2.4.0 之前飞行棋放在根目录时的遗留文件（现在在 dist/fly/ 下），顺手清掉；
# dist/assets 还包含共享大厅、军棋和按需加载的二维码模块，请完整保留
```

纯静态文件的替换不需要重启容器（bind mount 目录原地生效，带哈希的 assets 文件名会换新，旧文件残留无害）；
**如果把 `app` 目录整个删掉/改名重建了**，容器会继续读旧 inode，必须 `cd /volume1/docker/fly && docker compose up -d --force-recreate` 才会重新挂载。
改过 `server.mjs` 或 compose 时也需要 `--force-recreate`。

> 提示：Git Bash 会把 `/tmp/...` 这类参数自动转成 Windows 路径，调用 `scripts/nas_ssh.py -f` 时记得加 `MSYS_NO_PATHCONV=1`。

## 验证

```bash
curl http://192.168.188.102:10005/healthz
curl -s http://192.168.188.102:10005/ | grep -o '<title>[^<]*</title>'
# 本机自动化回归（自起本地服务器，不依赖公网）：先构建再跑
cd game && npm run build && npm run test:api && npm run test:e2e
# 线上人工 / 冒烟：打开 https://fly.hebin.me/ 点任一游戏 → 选一张桌子坐下 → 看是否出现 10 张桌与房主面板
```
