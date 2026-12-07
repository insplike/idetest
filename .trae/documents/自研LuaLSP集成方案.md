# 自研 Lua LSP 集成方案（LSP 协议 + cefQuery 传输）

## Context

M0–M3.3 已完成，Lua 编辑能力目前只有前端 `luaparse` 语法诊断（[lua.js](file:///e:/test/idetest/monacoedit/front/src/lua.js)）和一份硬编码的关键字/标准库补全。需要补齐真正的语言服务：诊断、补全、悬停、签名、跳转定义、文档符号、重命名、格式化，并且补全 API 可扩展。

> 状态：阶段一、阶段二均已实现并由用户实测验收通过（2026-12-07）。实现与原方案的差异见「阶段二实现差异与验收记录」。

已确认的决策：

- **不自研/引入外部 LSP 服务器进程，也不做 WebSocket/HTTP 桥**：在 C++ 宿主进程内实现 Lua 语言服务。
- **LSP 是协议，cefQuery 是传输**：报文体按 LSP JSON-RPC 2.0，请求走 `lsp.message` 的 cefQuery，服务器主动通知走现有 `event.listen` 持久通道（`lsp.notification`）。以后若换真服务器，只需换传输层。
- **补全 API 两种扩展方式都要**：`.monacoedit/lua-api/*.lua` 与 `<install>/lua-api/*.lua` 的 meta 存根（补全/悬停/签名共用），加前端运行时动态注册。
- **分两阶段交付**，每阶段可独立验收。

## 传输与协议

| 项 | 约定 |
| --- | --- |
| 请求 | `methodname:"lsp.message"`，`params:[{seq, json:"<JSON-RPC 报文>"}]` |
| 响应 | 该 query 回调返回 `{ok:true, result:{json:"<响应报文>"}}`；通知类返回 `{ok:true, result:{accepted:true}}` |
| 服务器通知 | 事件 `type:"lsp.notification"`，`data:{json}`（`textDocument/publishDiagnostics`、`window/logMessage`、自定义 `lua/apiReloaded`） |
| URI | `QUrl::fromLocalFile(path).toEncoded()` ⇄ `QUrl(uri).toLocalFile()`；比较用 canonicalPath、大小写不敏感；`inmemory://model/N` 只做内存文档 |
| 同步方式 | `didChange` 全量（`change:1`）：Lua 词法 O(n)，免去 UTF-16 增量换算与 CRLF 偏移问题 |

方法清单与 capability：

- 阶段一：`initialize` / `initialized` / `didOpen` / `didChange` / `didClose` / `didSave` / `completion` / `hover` / `signatureHelp` / `publishDiagnostics` / 自定义 `lsp.reloadApi`
- 阶段二：`definition` / `documentSymbol` / `prepareRename` / `rename` / `formatting`

## C++ 模块（新增 `editor/luaservice/`）

| 文件 | 职责 |
| --- | --- |
| `luatoken.h`、`lulexer.h/.cpp` | Token{kind,text,line,col,offset,end}；关键字/名字/数字/短转义字符串/长字符串 `[==[`/长注释/运算符；5.4 的 `<const>`/`<close>` 当普通 token |
| `document.h/.cpp` | Document{uri,path,version,text,lineOffsets,tokens,decls}；offset⇄Position（UTF-16），兼容 CRLF |
| `declcollector.h/.cpp` | 单遍宽容收集：`local`、`function a.b:c`、参数、`for`、块作用域、表构造字段、`a.b =`、`require`、`---@` 注解；坏 token 跳过 |
| `annotation.h/.cpp` | `---@class/@field/@param/@return/@type/@alias` → ClassDef/Signature（含重载） |
| `projectindex.h/.cpp` | 工程 `*.lua` + 两处 API 存根扫描；增量刷新（didSave / dir.changed） |
| `providers.cpp`（阶段一） | completion / hover / signature / diagnostic |
| `providerutils.h/.cpp` | 阶段一/二共享：range/contains、名称链解析、可见局部与全局查找 |
| `providers2.cpp`（阶段二） | definition / documentSymbol / prepareRename+rename / formatting |
| `lspdispatcher.h/.cpp` | JSON-RPC 解析、方法分发、能力声明、错误码（-32700/-32601） |
| `languageservice.h/.cpp` | facade：文档表、工程索引、存根加载、诊断回调 |

关键结构：`Scope{kind, range, parent, vars}`、`Decl{name, kind, range, nameRange, typeName, doc, params, returns, ownerClass}`、`ClassDef{name, parent, fields, doc}`、`FileIndex{path, globals, scopes, classes}`。

改动现有文件：

- [protocol.h](file:///e:/test/idetest/monacoedit/editor/protocol.h)：`Method::LspMessage`、`Method::LspReloadApi`、`Event::LspNotification`
- [editorview.h](file:///e:/test/idetest/monacoedit/editor/editorview.h)：`LuaLanguageService m_lua;`、`handleLspMessage/handleLspReloadApi`
- [editorview.cpp](file:///e:/test/idetest/monacoedit/editor/editorview.cpp)：构造函数注册方法（L104-126）、`queryExec` 分支（L385+）、`openProjectPath`（L267）调 `m_lua.openProject(root)`、`closeProject`（L280）调关闭、诊断用 `pushEvent`（L1167）
- [monacoedit.pro](file:///e:/test/idetest/monacoedit/monacoedit.pro)：追加 `editor/luaservice` 源文件与头文件（无需 Network/WebSockets）

## 前端模块（`front/src/`）

| 文件 | 职责 |
| --- | --- |
| `lsp/client.js` | `LspClient`：request/notify/onNotification、initialize、restart(root)、dispose；id→Promise、5s 超时；监听 `lsp.notification` |
| `lsp/monaco-providers.js` | 注册 completion/hover/signatureHelp/documentSymbol/rename；诊断 → `setModelMarkers(model,"lua",...)`，didClose 清空。definition/formatting 不注册 provider，改由 editor.js 应用级动作实现 |
| `lsp/completion-api.js` | `window.registerCompletionApi(owner, items)` / `removeCompletionApi(owner)`，与 LSP 结果按 label 去重（LSP 优先） |
| `symbols.js` | 右侧常驻符号面板：`documentSymbol` 树形渲染、点击定位、内容变化防抖刷新；「视图」菜单可开关，状态记忆 |

接入点：

- [main.js](file:///e:/test/idetest/monacoedit/front/src/main.js)：创建 client 与 providers；`applyProject`（L403）保存 root 并 `client.restart(root)`；`project.closed` 停止；删除 L435-436 的旧 `registerLuaCompletion/attachLuaLint`；创建右侧符号面板并接线「视图」菜单显隐
- [editor.js](file:///e:/test/idetest/monacoedit/front/src/editor.js)：`createDoc`（L287）发 didOpen；`handleContentChanged`（L264）300ms 防抖发 didChange；`close`（L617-625）发 didClose；保存（L521+）发 didSave；`renamePath/saveAs` 发 didClose(旧)+didOpen(新)；修改前先 flush 待发 didChange；新增应用级动作 `goToDefinition`（F12 / Ctrl+点击，跨文件由宿主读取后打开并定位）与 `formatDocument`（Shift+Alt+F），不依赖 Monaco 内置动作
- 未命名文档（`inmemory://`）参与补全/悬停，不参与跨文件定义/重命名
- 移除 [lua.js](file:///e:/test/idetest/monacoedit/front/src/lua.js) 的旧提供器；KEYWORDS/GLOBALS/LIBRARIES/snippet 迁入 C++ 补全与存根模板；`luaparse` 依赖暂留不引用

## 补全 API 扩展

1. **meta 存根**：启动扫描 `<appDir>/lua-api/*.lua`，工程再扫 `<root>/.monacoedit/lua-api/*.lua`（工程覆盖全局）。存根格式=普通 Lua + 注解：

```lua
---@class Vec3
---@field x number
---@field y number
---@field z number
Vec3 = {}

---@param a Vec3
---@param b Vec3
---@return Vec3
function Vec3.add(a, b) end
```

随应用提供一份示例模板；保存存根或调用 `lsp.reloadApi` 后重建索引，并推 `lua/apiReloaded`。

2. **前端动态注册**：`window.registerCompletionApi('my-plugin', [{label, kind, detail, documentation, insertText, triggerCharacters}])`，叠加在 LSP 补全之上；`removeCompletionApi('my-plugin')` 移除。

## 阶段一实施步骤

1. `protocol.h` 常量 + `lsp.message` query 骨架（`initialize` 返回 capability，未知方法 -32601）
2. 词法器 + 行表 + `Document`
3. didOpen/didClose/didChange + 基础诊断（块未闭合、字符串/注释未闭合），`publishDiagnostics` 推送
4. 作用域/声明收集 + 补全（关键字、标准库、局部/全局、`t.` 表成员、`---@` 注解）
5. 悬停（声明位置、类型、文档）+ 签名帮助（用户函数、存根函数、重载）
6. 注解/存根解析 + `lsp.reloadApi`
7. 前端 `lsp/client.js`、providers、接入 editor/main，删除旧 lua.js 能力，构建并覆盖 `install\web`

验收：capability 正确；`local t={a=1}` 后 `t.` 出字段；`string.` 出标准库；悬停显示类型/文档；函数括号内显示签名并支持重载；未闭合结构 300–600ms 出 marker、修复后消失；存根保存后新 API 立即生效；无重复补全。

## 阶段二实施步骤

1. `definition`：局部 → 同文件全局 → 工程全局 → `require` 模块
2. `documentSymbol`：函数/表/字段层级
3. `prepareRename` / `rename`：局部按作用域范围、全局按工程，成员按表路径；动态字段拒绝并说明原因
4. `formatting`：仅缩进归一、去行尾空白、统一末尾换行；返回前重新词法比对 token 序列，不一致则不返回编辑
5. didSave / `dir.changed` 增量刷新工程索引

验收：F12 / Ctrl+点击跳转、右侧符号面板、「视图→符号列表」开关、F2 重命名预览与应用、Shift+Alt+F 格式化后 token 序列不变。（2026-12-07 用户实测通过）

## 阶段二实现差异与验收记录

实测发现 Monaco 内置的 `editor.action.revealDefinition` 与 `editor.action.formatDocument` 在本应用 CEF OSR 环境下不可用（跨文件目标模型未加载时静默失败），因此阶段二前端按以下方式落地：

1. **跳转定义**：`monaco-providers.js` 移除 definition provider；`editor.js` 新增应用级动作 `goToDefinition`，请求 `textDocument/definition` 后自行打开目标文件（`hostApi.readPath` + `openFile`）并定位。快捷键 F12，另支持 Ctrl+点击；Ctrl+点击在 mouseup 且未拖动时触发，避免点击手势中途切换模型导致大段误选中。
2. **格式化**：移除 formatting provider；`editor.js` 新增 `formatDocument`，直接 `textDocument/formatting` 后用 `executeEdits` 应用，带撤销点；文件本就符合缩进/行尾规则时无修改属正常。
3. **符号列表**：不采用 Monaco 内置 Ctrl+Shift+O 列表，改为右侧常驻符号面板（`symbols.js`），默认显示、可点击定位；「视图」菜单首项可勾选开关，关闭状态写入 `localStorage['monacoedit.symbols']`；非 Lua 文件显示空态。
4. **刷新策略**：切换模型立即刷新，内容变化 500ms 防抖刷新，LSP `restart` 完成后刷新，带请求序号防竞态。

验收结论：F12 / Ctrl+点击、Shift+Alt+F、符号面板显隐与跳转均通过；F2 重命名已验证可用。

## 性能与边界

- 防抖 300ms；请求前 flush 未发 didChange
- 单文件 ≤1MB；工程 ≤5000 个 .lua / 64MB；诊断 ≤300 条；补全 ≤500 条
- 忽略 `.git .svn .hg node_modules .vs build dist install`；`.monacoedit` 只取 `lua-api`
- UTF-8 读写；格式化输出 `\n`，由 Monaco 按模型 EOL 归一
- 全部 GUI 线程同步处理，单请求预算 <50ms；超限用 QTimer 分批

## 验证

| 场景 | 操作 | 预期 |
| --- | --- | --- |
| 构建 | `front: npm run build`；qmake Release；`deploy.cmd release` | `install\web` 更新，启动无报错 |
| 初始化 | 打开含 .lua 的工程 | 输出面板出现 LSP 初始化日志 |
| 补全 | `local t={a=1}` 后 `t.`；`string.` | 字段/库成员，无重复 |
| 悬停/签名 | 悬停变量；调用括号内 | 类型/文档；参数高亮、重载切换 |
| 存根 | 编辑 `.monacoedit/lua-api/*.lua` 保存 | 新 API 进入补全/悬停/签名 |
| 动态 API | 控制台 `registerCompletionApi(...)` 后输入 | 动态项出现，可移除 |
| 诊断 | 删除 `end`、未闭合长字符串 | 300–600ms 出 marker，修复后清空 |
| 工程切换 | 关闭/打开另一工程 | 旧诊断清除，索引换根 |
| 阶段二 | F12 / Ctrl+点击 / 视图→符号列表 / F2 / Shift+Alt+F | 跳转定位准确、符号面板可显隐与点击跳转、重命名正确、格式化后 token 序列不变 |

## 风险与规避

| 风险 | 规避 |
| --- | --- |
| Windows 路径/URI 编码 | 统一 QUrl 编解码 + canonicalPath，大小写不敏感比较 |
| 长字符串/长注释 | 按等号数匹配闭合 `]==]`，整体跳过 |
| 跨文件同名 | 最近作用域 → 同文件全局 → 工程全局；歧义返回多候选 |
| 重命名越界 | 只改可解析引用；动态字段/表键拒绝 |
| 格式化改语义 | 只动缩进/行尾空白；token 序列比对兜底 |
| GUI 卡顿 | 工程/文件上限、索引分批、请求预算 |
