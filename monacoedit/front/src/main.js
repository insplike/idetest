///入口：创建 Monaco 实例、按语言注册能力、对接宿主 cefQuery
import * as monaco from 'monaco-editor';
import EditorWorker from 'monaco-editor/esm/vs/editor/editor.worker?worker';
import JsonWorker from 'monaco-editor/esm/vs/language/json/json.worker?worker';
import CssWorker from 'monaco-editor/esm/vs/language/css/css.worker?worker';
import HtmlWorker from 'monaco-editor/esm/vs/language/html/html.worker?worker';
import TsWorker from 'monaco-editor/esm/vs/language/typescript/ts.worker?worker';

import './styles.css';
import { createEditorSession } from './editor.js';
import { createLspClient } from './lsp/client.js';
import { createCompletionApi } from './lsp/completion-api.js';
import { registerLuaProviders } from './lsp/monaco-providers.js';
import { createFileTree } from './tree.js';
import { createSearchPanel } from './search.js';
import { createCommandCenter } from './quickopen.js';
import { createMenuBar } from './menubar.js';
import { createMarkdownPreview } from './markdown-preview.js';
import { createOutputPanel } from './outputpanel.js';
import { createSymbolPanel } from './symbols.js';
import { createSettingsPanel, loadTheme, defineColorThemes, uiVariantFor } from './settings.js';
import { createRunView, LAUNCH_TEMPLATE } from './runview.js';
import { isHostAvailable, listenEvents, request } from './host.js';
import { alertDetails } from './modal.js';
import { isExternalFileDrag, resetExternalDrag } from './externaldrag.js';

///按语言分发 worker：Monaco 内置的 json/css/html/ts 语言服务需要各自的 worker，
///统一返回编辑 worker 时，语言服务会因 loadForeignModule 失败报「Unexpected usage」
self.MonacoEnvironment = {
    getWorker: (moduleId, label) =>
    {
        if(label === 'json')
        {
            return new JsonWorker();
        }

        if(label === 'css' || label === 'scss' || label === 'less')
        {
            return new CssWorker();
        }

        if(label === 'html' || label === 'handlebars' || label === 'razor')
        {
            return new HtmlWorker();
        }

        if(label === 'typescript' || label === 'javascript')
        {
            return new TsWorker();
        }

        ///其余语言（含 Lua）只用基础编辑 worker，高亮由 basic-languages 提供
        return new EditorWorker();
    },
};

function reportError(error)
{
    console.error(error && error.message ? error.message : error);
}

///注册自定义经典主题（Monokai / Dracula / Solarized 等），需在应用主题前执行
defineColorThemes(monaco);

///应用配色主题：Monaco 全局主题 + body 标记（供界面层样式适配）
function applyTheme(theme)
{
    monaco.editor.setTheme(theme);
    document.body.dataset.theme = uiVariantFor(theme);
}

///关于对话框：应用版本与 Qt / CEF / Chromium 等依赖库版本
function showAbout()
{
    request('app.info')
        .then((info) =>
        {
            const unknown = '未知';
            const name = info.name || 'monacoedit';
            const version = info.version ? ` ${info.version}` : '';

            alertDetails({
                title: '关于 monacoedit',
                details: [
                    { label: '版本', value: `${name}${version}` },
                    { label: 'Qt', value: info.qtVersion || unknown },
                    { label: 'CEF', value: info.cefVersion || unknown },
                    { label: 'Chromium', value: info.chromiumVersion || unknown },
                    { label: 'CEF 管理器', value: info.managerVersion || unknown },
                    { label: '系统', value: info.osVersion || unknown },
                ],
            });
        })
        .catch(reportError);
}

///顶部前端菜单栏 + 其下的工作区（左侧侧栏/中间编辑区）
const root = document.getElementById('app');
root.className = 'app-shell';
root.innerHTML = '<div class="menu-bar" id="menu-bar"></div>'
    + '<div class="workspace" id="workspace">'
    + '<aside class="sidebar" id="sidebar">'
    + '<div class="activity-bar" id="activity-bar">'
    + '<button class="activity-btn active" type="button" data-panel="tree" aria-label="工程 (Ctrl+Shift+E)" data-tip="工程 (Ctrl+Shift+E)">'
    + '<svg viewBox="0 0 16 16" width="20" height="20" fill="currentColor">'
    + '<path d="M1.5 3.5h4.2l1.3 1.5h7.5v7.5h-13z"/>'
    + '</svg></button>'
    + '<button class="activity-btn" type="button" data-panel="search" aria-label="搜索 (Ctrl+Shift+F/H)" data-tip="搜索 (Ctrl+Shift+F/H)">'
    + '<svg viewBox="0 0 16 16" width="20" height="20">'
    + '<circle cx="7" cy="7" r="4.2" fill="none" stroke="currentColor" stroke-width="1.4"/>'
    + '<line x1="10.2" y1="10.2" x2="14" y2="14" stroke="currentColor" stroke-width="1.4"/>'
    + '</svg></button>'
    + '<button class="activity-btn" type="button" data-panel="run" aria-label="运行和调试 (Ctrl+Shift+D)" data-tip="运行和调试 (Ctrl+Shift+D)">'
    + '<svg viewBox="0 0 16 16" width="20" height="20">'
    + '<circle cx="8" cy="8" r="5.6" fill="none" stroke="currentColor" stroke-width="1.3"/>'
    + '<path d="M6.6 5.6 10.4 8l-3.8 2.4z" fill="currentColor"/>'
    + '</svg></button>'
    + '<div class="activity-spacer"></div>'
    + '<button class="activity-btn" type="button" data-panel="settings" aria-label="设置" data-tip="设置">'
    + '<svg viewBox="0 0 16 16" width="20" height="20" fill="currentColor">'
    + '<path fill-rule="evenodd" d="M15.24 6.46 A7.4 7.4 0 0 1 15.24 9.54 L13.05 9.26 A5.2 5.2 0 0 1 12.50 10.60 L14.21 12.03 A7.4 7.4 0 0 1 12.03 14.21 L10.68 12.46 A5.2 5.2 0 0 1 9.35 13.02 L9.54 15.24 A7.4 7.4 0 0 1 6.46 15.24 L6.74 13.05 A5.2 5.2 0 0 1 5.40 12.50 L3.97 14.21 A7.4 7.4 0 0 1 1.79 12.03 L3.54 10.68 A5.2 5.2 0 0 1 2.98 9.35 L0.76 9.54 A7.4 7.4 0 0 1 0.76 6.46 L2.95 6.74 A5.2 5.2 0 0 1 3.50 5.40 L1.79 3.97 A7.4 7.4 0 0 1 3.97 1.79 L5.32 3.54 A5.2 5.2 0 0 1 6.65 2.98 L6.46 0.76 A7.4 7.4 0 0 1 9.54 0.76 L9.26 2.95 A5.2 5.2 0 0 1 10.60 3.50 L12.03 1.79 A7.4 7.4 0 0 1 14.21 3.97 L12.46 5.32 A5.2 5.2 0 0 1 13.02 6.65 L15.24 6.46 Z M8 5.6 A2.4 2.4 0 1 0 8 10.4 A2.4 2.4 0 1 0 8 5.6 Z"/>'
    + '</svg></button>'
    + '<button class="activity-btn activity-collapse" id="sidebar-collapse" type="button" aria-label="隐藏侧栏" data-tip="隐藏侧栏">«</button>'
    + '</div>'
    + '<div class="sidebar-main">'
    + '<div class="sidebar-panel" id="sidebar-tree"></div>'
    + '<div class="sidebar-panel hidden" id="sidebar-search"></div>'
    + '<div class="sidebar-panel hidden" id="sidebar-run"></div>'
    + '<div class="sidebar-panel hidden" id="sidebar-settings"></div>'
    + '</div>'
    + '</aside>'
    + '<div class="splitter" id="splitter" title="拖拽调整宽度"></div>'
    + '<section class="editor-pane" id="editor-pane">'
    + '<button class="sidebar-reveal" id="sidebar-reveal" type="button" aria-label="显示工程" data-tip="显示工程">»</button>'
    + '<div class="editor-area">'
    + '<div class="editor-groups" id="editor-groups">'
    + '<div class="editor-group" id="editor-group-primary">'
    + '<div class="tab-bar-row">'
    + '<button class="tab-list-btn group-back" type="button" aria-label="后退" data-tip="后退 (Alt+←)">'
    + '<svg viewBox="0 0 16 16" width="14" height="14" fill="currentColor">'
    + '<path d="M10.5 3.5 5 8l5.5 4.5V3.5z"/>'
    + '</svg></button>'
    + '<button class="tab-list-btn group-forward" type="button" aria-label="前进" data-tip="前进 (Alt+→)">'
    + '<svg viewBox="0 0 16 16" width="14" height="14" fill="currentColor">'
    + '<path d="M5.5 3.5 11 8l-5.5 4.5V3.5z"/>'
    + '</svg></button>'
    + '<div class="tab-bar" id="tab-bar"></div>'
    + '<button class="tab-list-btn run-btn" id="run-btn" type="button" aria-label="运行当前文件 (F5)" data-tip="运行当前文件 (F5)">▶</button>'
    + '<button class="tab-list-btn group-tabs" type="button" aria-label="显示所有编辑器" data-tip="显示所有编辑器">'
    + '<svg viewBox="0 0 16 16" width="14" height="14" fill="currentColor">'
    + '<path d="M3 3.5h10V5H3zM3 7h10v1.5H3zM3 10.5h10V12H3z"/>'
    + '</svg></button>'
    + '<button class="tab-list-btn group-unsplit" type="button" aria-label="关闭分窗" data-tip="关闭分窗" hidden>'
    + '<svg viewBox="0 0 16 16" width="14" height="14" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round">'
    + '<path d="M4.5 4.5 11.5 11.5M11.5 4.5 4.5 11.5"/></svg></button>'
    + '</div>'
    + '<div class="breadcrumb" id="breadcrumb"></div>'
    + '<div class="editor-body">'
    + '<div class="editor-main">'
    + '<div class="editor-host" id="editor-host"></div>'
    + '<div class="markdown-preview" id="markdown-preview" hidden></div>'
    + '</div>'
    + '</div>'
    + '</div>'
    + '</div>'
    + '<aside class="symbol-panel" id="symbol-panel" hidden></aside>'
    + '</div>'
    + '<section class="output-panel" id="output-panel" hidden></section>'
    + '</section>'
    + '</div>';

let session = null;

///当前工程（project.opened 推送的 {root, name, workspace}）
let currentProject = null;

///运行状态：标签栏按钮与「运行」菜单共用
const runState = { running: false };

///侧栏宽度/隐藏状态挂在 workspace 上，root 现在是外层壳
const workspaceEl = document.getElementById('workspace');

///打开工程文件夹：先把当前工作区落盘，切换工程不丢最新布局
function openFolderDialog()
{
    flushWorkspaceSave()
        .then(() => request('project.openDialog'))
        .catch(reportError);
}

///关闭工程：先把当前工作区落盘，再让宿主关闭
function closeProject()
{
    flushWorkspaceSave()
        .then(() => request('project.close'))
        .catch(reportError);
}

///顶部菜单：文件（含最近目录）/ 视图；原生菜单栏已在宿主侧隐藏
createMenuBar(document.getElementById('menu-bar'), {
    onOpenFile: () => session.open().catch(reportError),
    onOpenFolder: () => openFolderDialog(),
    onCloseProject: () => closeProject(),
    isProjectOpen: () => !! currentProject,
    onSave: () => session.save().catch(reportError),
    onSaveAs: () => session.saveAs().catch(reportError),
    onToggleConsole: () => toggleOutputPanel(),
    onToggleMarkdown: () => toggleMarkdownPreview(),
    onToggleSymbols: () => toggleSymbolPanel(),
    isSymbolsVisible: () => symbolPanel.isVisible(),
    onSplitEditor: () => session.splitEditor('right'),
    onUnsplit: () => session.unsplit(),
    isSplit: () => session.isSplit(),
    onRun: () => runCurrentFile(),
    onStop: () => stopRun(),
    onOpenLaunchConfig: () => openLaunchConfig().catch(reportError),
    isRunning: () => runState.running,
    getRecentFileItems: readRecentFileItems,
    onOpenRecentFile: (path) => session.openPath(path).catch(reportError),
    onClearRecentFiles: clearRecentFiles,
    onShowWelcome: () => session.showWelcome(),
    onAbout: () => showAbout(),
});

session = createEditorSession(monaco, {
    groupsRoot: document.getElementById('editor-groups'),
    primary: {
        element: document.getElementById('editor-group-primary'),
        tabBarEl: document.getElementById('tab-bar'),
        breadcrumbEl: document.getElementById('breadcrumb'),
        hostEl: document.getElementById('editor-host'),
        previewEl: document.getElementById('markdown-preview'),
    },
    onDocOpened: recordRecentFile,
    resolvePath: resolveAbsolutePath,
    ///欢迎页快捷入口
    onWelcomeAction: (action, groupId) =>
    {
        if(action === 'openFile')
        {
            ///在欢迎页所属的编辑组里打开文件
            session.open(groupId).catch(reportError);
        }
        else if(action === 'openFolder')
        {
            openFolderDialog();
        }
        else if(action === 'search')
        {
            switchSidebarPanel('search');
        }
    },
});

///主题：先应用本地保存的配色主题，之后新建的编辑组也沿用
applyTheme(loadTheme());

///进程内 Lua LSP：补全/悬停/签名/诊断 + 前端动态补全注册
const lspClient = createLspClient(monaco);
const completionApi = createCompletionApi(monaco);
registerLuaProviders(monaco, lspClient, completionApi);
session.setLsp(lspClient);
window.registerCompletionApi = (owner, items) => completionApi.register(owner, items);
window.removeCompletionApi = (owner) => completionApi.remove(owner);

///Markdown 预览：每个编辑组各自维护预览层
createMarkdownPreview(session);

///输出面板：宿主日志通过 log.append 事件进入，视图菜单负责显隐
const outputPanel = createOutputPanel(document.getElementById('output-panel'));

function toggleOutputPanel()
{
    outputPanel.toggle();
}

///------------- 运行和调试视图 -------------

const runView = createRunView(document.getElementById('sidebar-run'), {
    onRun: () => runCurrentFile(),
    onStop: () => stopRun(),
    onCreateLaunchFile: () => openLaunchConfig().catch(reportError),
    onOpenLaunchFile: () => openLaunchConfig().catch(reportError),
});

///运行视图常驻显示当前文件与工作路径
runView.setCurrentFile(resolveAbsolutePath((session.getState().active || '')));

///打开工程根 launch.json（不存在则创建）；新建的空文件写入模板
async function openLaunchConfig()
{
    if(! currentProject || ! currentProject.root)
    {
        outputPanel.show('run');
        outputPanel.clear('run');
        appendRunNotice('请先打开工程文件夹', 'warn');
        return;
    }

    if(! runView.launchExists())
    {
        await request('file.create', { relDir: '', name: 'launch.json', isDir: false });
        tree.refresh('');
    }

    const doc = await session.openByRelPath('launch.json');

    if(doc && doc.kind === 'text' && doc.model && doc.model.getValue().trim() === '')
    {
        doc.model.setValue(LAUNCH_TEMPLATE);
        await session.save();
    }

    await runView.refresh();
}

///------------- 运行当前 Lua 文件 -------------

///运行按钮：主分窗与拆分出的副分窗各有一个，共用同一运行状态
const runButtons = new Set();

///按当前运行状态刷新所有运行按钮（图标/提示/运行态配色）
function applyRunButtonState()
{
    runButtons.forEach((button) =>
    {
        if(! button.isConnected)
        {
            runButtons.delete(button);
            return;
        }

        button.classList.toggle('running', runState.running);
        button.textContent = runState.running ? '■' : '▶';

        const tip = runState.running ? '停止运行 (Shift+F5)' : '运行当前文件 (F5)';
        button.dataset.tip = tip;
        button.setAttribute('aria-label', tip);
    });
}

///给当前 DOM 里尚未接线的运行按钮绑定点击（拆分/合并分窗后按钮会增删）
function bindRunButtons()
{
    document.querySelectorAll('.run-btn').forEach((button) =>
    {
        if(button.dataset.runBound)
        {
            return;
        }

        button.dataset.runBound = '1';
        button.addEventListener('click', () =>
        {
            if(runState.running)
            {
                stopRun();
            }
            else
            {
                runCurrentFile();
            }
        });
        runButtons.add(button);
    });

    applyRunButtonState();
}

function setRunning(running)
{
    runState.running = running;
    applyRunButtonState();
}

function appendRunNotice(text, level = 'info')
{
    outputPanel.appendRun({ level, text });
}

async function runCurrentFile()
{
    const doc = session.getActiveDocument();

    if(! doc || doc.kind !== 'text')
    {
        outputPanel.show('run');
        outputPanel.clear('run');
        appendRunNotice('当前没有可运行的文件', 'warn');
        return;
    }

    if(! doc.path)
    {
        outputPanel.show('run');
        outputPanel.clear('run');
        appendRunNotice('请先保存文件再运行', 'warn');
        return;
    }

    ///每次运行前清空运行通道，再展开面板
    outputPanel.show('run');
    outputPanel.clear('run');

    try
    {
        ///脏文件先落盘，保证运行的是最新内容
        const saved = await session.save();
        const path = (saved && saved.path) || doc.path;
        await request('run.start', { path, name: runView.getSelectedName() });
    }
    catch(error)
    {
        setRunning(false);
        appendRunNotice(error && error.message ? error.message : String(error), 'error');
    }
}

async function stopRun()
{
    try
    {
        await request('run.stop');
    }
    catch(error)
    {
        appendRunNotice(error && error.message ? error.message : String(error), 'error');
    }

    setRunning(false);
    runView.setRunning(false);
}

///初始绑定主分窗的运行按钮
bindRunButtons();

///右侧符号面板：常驻展示当前活动组的文档符号，视图菜单负责显隐
const symbolPanel = createSymbolPanel(document.getElementById('symbol-panel'), {
    getEditor: () => session.getActiveEditor(),
    fetchSymbols: (model) => lspClient.documentSymbol(model),
    onDidChangeModel: (listener) => session.onDidChangeActiveDoc(listener),
    onDidChangeContent: (listener) => session.onDidChangeContent(listener),
    onLayout: () => session.layout(),
    onClose: () => symbolPanel.setVisible(false),
});

function toggleSymbolPanel(visible)
{
    const next = typeof visible === 'boolean' ? visible : ! symbolPanel.isVisible();
    symbolPanel.setVisible(next);
}

function toggleMarkdownPreview()
{
    ///在源文件与预览标签之间切换；非 Markdown 文件不响应
    session.openPreview();
}

const sidebar = document.getElementById('sidebar');
const splitter = document.getElementById('splitter');
const revealButton = document.getElementById('sidebar-reveal');
const collapseButton = document.getElementById('sidebar-collapse');
const activityBar = document.getElementById('activity-bar');
const treePanel = document.getElementById('sidebar-tree');
const searchPanel = document.getElementById('sidebar-search');
const runPanel = document.getElementById('sidebar-run');
const settingsPane = document.getElementById('sidebar-settings');

///设置面板：主题设置切换立即生效
createSettingsPanel(settingsPane, {
    onChange: (theme) => applyTheme(theme),
});

///------------- 侧栏显隐与宽度 -------------

const MIN_SIDEBAR_WIDTH = 160;
const MAX_SIDEBAR_WIDTH = 600;

let sidebarWidth = Number(localStorage.getItem('monacoedit.sidebarWidth'));
if(! (sidebarWidth >= MIN_SIDEBAR_WIDTH && sidebarWidth <= MAX_SIDEBAR_WIDTH))
{
    sidebarWidth = 260;
}

workspaceEl.style.setProperty('--sidebar-width', `${sidebarWidth}px`);

///侧边栏显示/隐藏；隐藏后编辑器占满，需重新布局 Monaco
function toggleSidebar(visible)
{
    workspaceEl.classList.toggle('sidebar-hidden', ! visible);
    session.layout();
    scheduleWorkspaceSave();
}

function applySidebarWidth(width)
{
    const clamped = Math.min(MAX_SIDEBAR_WIDTH, Math.max(MIN_SIDEBAR_WIDTH, width));
    sidebarWidth = clamped;
    workspaceEl.style.setProperty('--sidebar-width', `${clamped}px`);
    localStorage.setItem('monacoedit.sidebarWidth', String(Math.round(clamped)));
    scheduleWorkspaceSave();
}

function getSidebarState()
{
    return {
        visible: ! workspaceEl.classList.contains('sidebar-hidden'),
        width: Math.round(sidebarWidth),
    };
}

function applySidebarState(state)
{
    if(! state)
    {
        return;
    }

    if(Number(state.width) > 0)
    {
        applySidebarWidth(Number(state.width));
    }

    toggleSidebar(state.visible !== false);
}

revealButton.addEventListener('click', () => toggleSidebar(true));
collapseButton.addEventListener('click', () => toggleSidebar(false));

let dragging = false;
let layoutFrame = 0;

splitter.addEventListener('mousedown', (event) =>
{
    if(workspaceEl.classList.contains('sidebar-hidden'))
    {
        return;
    }

    dragging = true;
    document.body.classList.add('resizing');
    event.preventDefault();
});

document.addEventListener('mousemove', (event) =>
{
    if(! dragging)
    {
        return;
    }

    applySidebarWidth(event.clientX);

    ///拖拽中的布局合并到下一帧，避免频繁重建 Monaco 布局
    if(layoutFrame === 0)
    {
        layoutFrame = requestAnimationFrame(() =>
        {
            layoutFrame = 0;
            session.layout();
        });
    }
});

document.addEventListener('mouseup', () =>
{
    if(! dragging)
    {
        return;
    }

    dragging = false;
    document.body.classList.remove('resizing');
    session.layout();
});

///------------- 工程面板 / 搜索面板 -------------

const tree = createFileTree(treePanel, {
    onOpenFile: (relPath) => session.openByRelPath(relPath),
    onRenamed: (oldPath, newPath) => session.renamePath(oldPath, newPath),
    onDeleted: (path) => session.closeByPath(path).catch(reportError),
    ///删除（含取消）时移除记忆：最近文件列表 + 关闭干净标签让工作区记忆不再包含该文件
    onForget: (relPath) =>
    {
        forgetRecentFile(relPath);
        session.closeByPath(resolveAbsolutePath(relPath)).catch(reportError);
    },
});

///------------- 外部文件拖入（操作系统） -------------
///拖入的绝对路径由宿主在 dragEnter 时注入；工程树与编辑区各自处理落点，
///这里统一兜底，阻止 CEF 把外部文件当作页面导航直接打开
window.__monacoeditExternalDragReset = resetExternalDrag;

document.addEventListener('dragover', (event) =>
{
    if(! isExternalFileDrag(event))
    {
        return;
    }

    event.preventDefault();
    if(event.dataTransfer)
    {
        event.dataTransfer.dropEffect = 'copy';
    }
}, true);

document.addEventListener('drop', (event) =>
{
    if(! isExternalFileDrag(event))
    {
        return;
    }

    ///落在工程树/编辑区以外：只拦截，不处理
    event.preventDefault();
    resetExternalDrag();
});

const search = createSearchPanel(searchPanel, {
    onOpenResult: async (relPath, line, column, keyword) =>
    {
        const doc = await session.openByRelPath(relPath);
        session.reveal(doc, line, column, keyword);
    },
    openFiles: () => session.openFileContents(),
    applyReplaceFiles: (files) => session.applyReplaceFiles(files),
});

///顶部常驻命令中心：输入框固定在菜单栏中央，Ctrl+P 搜文件、F1 执行命令
///左侧后退/前进沿用活动分窗的导航栈
const commandCenter = createCommandCenter({
    host: document.getElementById('menu-bar'),
    onOpenFile: (relPath) => session.openByRelPath(relPath),
    getCommands: () => session.getSupportedActions(),
    focusEditor: () => session.focus(),
    resolvePath: resolveAbsolutePath,
    getRecentFiles: readRecentFiles,
    onGoBack: () => session.goBack(),
    onGoForward: () => session.goForward(),
    canGoBack: () => session.canGoBack(),
    canGoForward: () => session.canGoForward(),
});

function switchSidebarPanel(panel)
{
    activityBar.querySelectorAll('.activity-btn').forEach((button) =>
    {
        button.classList.toggle('active', button.dataset.panel === panel);
    });

    treePanel.classList.toggle('hidden', panel !== 'tree');
    searchPanel.classList.toggle('hidden', panel !== 'search');
    runPanel.classList.toggle('hidden', panel !== 'run');
    settingsPane.classList.toggle('hidden', panel !== 'settings');

    ///侧栏被隐藏时点击图标，顺便把侧栏显示出来
    if(workspaceEl.classList.contains('sidebar-hidden'))
    {
        toggleSidebar(true);
    }

    if(panel === 'search')
    {
        search.focus();
    }
    else if(panel === 'run')
    {
        ///每次切到运行视图都重新读一次 launch.json
        runView.refresh();
    }
}

///宿主（Qt）通过 executeJavaScript 调用，作为快捷键兜底入口
window.monacoeditSwitchPanel = switchSidebarPanel;

activityBar.addEventListener('click', (event) =>
{
    const button = event.target.closest('.activity-btn');
    if(button && button.dataset.panel)
    {
        switchSidebarPanel(button.dataset.panel);
    }
});

///快捷键：Ctrl+PageUp / Ctrl+PageDown 切换上一个/下一个编辑器
document.addEventListener('keydown', (event) =>
{
    if(! (event.ctrlKey || event.metaKey) || event.altKey || event.shiftKey)
    {
        return;
    }

    if(event.key === 'PageUp' || event.key === 'PageDown')
    {
        event.preventDefault();

        if(event.key === 'PageUp')
        {
            session.prevTab();
        }
        else
        {
            session.nextTab();
        }
    }
    ///Ctrl+O 打开文件
    else if(event.key.toLowerCase() === 'o')
    {
        event.preventDefault();
        session.open().catch(reportError);
    }
    ///Ctrl+P 快速打开文件：浏览器默认为打印，必须拦掉
    else if(event.key.toLowerCase() === 'p')
    {
        event.preventDefault();
        commandCenter.openFiles();
    }
    ///Ctrl+\ 拆分编辑器（已拆分时合并回单组）
    else if(event.key === '\\')
    {
        event.preventDefault();

        if(session.isSplit())
        {
            session.unsplit();
        }
        else
        {
            session.splitEditor('right');
        }
    }
}, true);

///F1 命令面板：定位到顶部常驻输入框并展开命令列表
document.addEventListener('keydown', (event) =>
{
    if(event.key !== 'F1')
    {
        return;
    }

    event.preventDefault();
    ///Monaco 在编辑器容器上监听 keydown，不阻止冒泡时它还会弹出内置命令面板（位置不同）
    event.stopPropagation();
    commandCenter.openCommands();
}, true);

///快捷键：Ctrl+Shift+E 工程、Ctrl+Shift+F 搜索
///捕获阶段处理，避免 Monaco 抢走按键
document.addEventListener('keydown', (event) =>
{
    if(! (event.ctrlKey || event.metaKey) || event.altKey || ! event.shiftKey)
    {
        return;
    }

    const key = event.key.toLowerCase();
    if(key === 'e')
    {
        event.preventDefault();
        switchSidebarPanel('tree');
    }
    ///Ctrl+Shift+F 常被输入法（微软拼音简繁切换）占用，额外支持 Ctrl+Shift+H
    else if(key === 'f' || key === 'h')
    {
        event.preventDefault();
        switchSidebarPanel('search');
    }
    ///Ctrl+Shift+D 运行和调试
    else if(key === 'd')
    {
        event.preventDefault();
        switchSidebarPanel('run');
    }
    ///Ctrl+Shift+P 命令面板：与 F1 一样展开顶部命令列表
    else if(key === 'p')
    {
        event.preventDefault();
        commandCenter.openCommands();
    }
    ///Markdown 文件：Ctrl+Shift+V 直接开关预览，非 Markdown 不拦截（保留原生粘贴行为）
    else if(key === 'v')
    {
        const doc = session.getActiveDocument();
        if(doc && /\.(md|markdown)$/i.test(doc.path || doc.name || ''))
        {
            event.preventDefault();
            toggleMarkdownPreview();
        }
    }
}, true);

///快捷键：F5 运行当前文件，Shift+F5 停止；捕获阶段处理，避免 Monaco 抢走按键
document.addEventListener('keydown', (event) =>
{
    if(event.key !== 'F5' || event.ctrlKey || event.altKey || event.metaKey)
    {
        return;
    }

    event.preventDefault();
    event.stopPropagation();

    if(event.shiftKey)
    {
        stopRun();
    }
    else
    {
        runCurrentFile();
    }
}, true);

///------------- 工作区记忆 -------------

let workspaceSaveTimer = null;

///防抖保存：标签切换、光标移动、保存、侧栏调整都会触发
function scheduleWorkspaceSave()
{
    if(workspaceSaveTimer !== null)
    {
        clearTimeout(workspaceSaveTimer);
    }

    workspaceSaveTimer = setTimeout(() =>
    {
        workspaceSaveTimer = null;

        if(! isHostAvailable())
        {
            return;
        }

        const state = session.getState();

        ///工作区配置文件本身在编辑器中打开时先不回写，避免宿主改写正在编辑的内容
        if(state.tabs.some((tab) => tab.path.toLowerCase().endsWith('.monacoedit.json')))
        {
            return;
        }

        request('workspace.save', {
            version: 1,
            tabs: state.tabs,
            active: state.active,
            groups: state.groups,
            layout: state.layout,
            layoutTree: state.layoutTree,
            activeGroup: state.activeGroup,
            sidebar: getSidebarState(),
        }).catch(() =>
        {
            ///未打开工程时宿主会拒绝，忽略即可
        });
    }, 1200);
}

///立即保存工作区状态（关闭/切换工程前调用，避免防抖窗口内丢失最新布局）
function flushWorkspaceSave()
{
    if(! isHostAvailable())
    {
        return Promise.resolve();
    }

    if(workspaceSaveTimer !== null)
    {
        clearTimeout(workspaceSaveTimer);
        workspaceSaveTimer = null;
    }

    const state = session.getState();

    if(state.tabs.some((tab) => tab.path.toLowerCase().endsWith('.monacoedit.json')))
    {
        return Promise.resolve();
    }

    return request('workspace.save', {
        version: 1,
        tabs: state.tabs,
        active: state.active,
        groups: state.groups,
        layout: state.layout,
        layoutTree: state.layoutTree,
        activeGroup: state.activeGroup,
        sidebar: getSidebarState(),
    }).catch(() =>
    {
        ///未打开工程时宿主会拒绝，忽略即可
    });
}

session.onStateChanged(() =>
{
    scheduleWorkspaceSave();

    ///拆分/合并分窗后补绑新出现的运行按钮
    bindRunButtons();

    ///活动分窗或导航栈变化时刷新命令中心的后退/前进可用状态
    commandCenter.refreshHistory();

    ///切换标签/文件后同步运行视图的当前文件
    const state = session.getState();
    runView.setCurrentFile(resolveAbsolutePath(state.active || ''));
});

///同一工程只恢复一次，避免 project.opened 与 project.info 重复触发
let appliedRoot = '';

///工程内绝对路径转成树中的相对路径；不在工程内返回空串
function projectRelPath(absPath, root)
{
    if(! absPath || ! root)
    {
        return '';
    }

    const normalizedRoot = String(root).replace(/[\\/]+$/, '').replace(/\\/g, '/');
    const normalizedPath = String(absPath).replace(/\\/g, '/');

    if(! normalizedPath.toLowerCase().startsWith(`${normalizedRoot.toLowerCase()}/`))
    {
        return '';
    }

    return normalizedPath.slice(normalizedRoot.length + 1);
}

///相对路径补上工程根得到绝对路径；已是绝对路径（含盘符、UNC、/ 开头）直接返回
function resolveAbsolutePath(path)
{
    if(! path)
    {
        return '';
    }

    const text = String(path);
    if(/^([a-zA-Z]:[\\/]|[\\/]{2}|\/)/.test(text))
    {
        return text;
    }

    const root = currentProject && currentProject.root ? String(currentProject.root) : '';
    if(! root)
    {
        return text;
    }

    const sep = root.indexOf('\\') >= 0 && root.indexOf('/') < 0 ? '\\' : '/';
    return root.replace(/[\\/]+$/, '') + sep + text.replace(/^[\\/]+/, '');
}

///最近打开的文件（存绝对路径，最新在前）：用于 Ctrl+P 空输入时优先展示
const RECENT_FILES_KEY = 'monacoedit.recentFiles';
const RECENT_FILES_LIMIT = 30;

function readRecentFiles()
{
    try
    {
        const list = JSON.parse(localStorage.getItem(RECENT_FILES_KEY) || '[]');
        return Array.isArray(list) ? list.filter((item) => typeof item === 'string') : [];
    }
    catch(error)
    {
        return [];
    }
}

function recordRecentFile(doc)
{
    if(! doc || ! doc.path)
    {
        return;
    }

    const absolutePath = resolveAbsolutePath(doc.path);
    if(! absolutePath)
    {
        return;
    }

    const list = readRecentFiles().filter((item) => item !== absolutePath);
    list.unshift(absolutePath);

    try
    {
        localStorage.setItem(RECENT_FILES_KEY, JSON.stringify(list.slice(0, RECENT_FILES_LIMIT)));
    }
    catch(error)
    {
        ///存储不可用时只影响最近列表，不影响打开文件
    }
}

///删除文件时从最近文件记忆中移除（确认框取消也一样移除）
function forgetRecentFile(path)
{
    const absolutePath = resolveAbsolutePath(path);
    if(! absolutePath)
    {
        return;
    }

    ///Windows 路径不区分大小写，按小写对齐
    const target = absolutePath.toLowerCase();
    const list = readRecentFiles().filter((item) => item.toLowerCase() !== target);

    try
    {
        localStorage.setItem(RECENT_FILES_KEY, JSON.stringify(list));
    }
    catch(error)
    {
        ///忽略存储异常
    }
}

///菜单「最近文件」：不做工程过滤，工程内外的文件都能按绝对路径重新打开
function readRecentFileItems()
{
    return readRecentFiles().map((absolutePath) => ({ path: absolutePath }));
}

function clearRecentFiles()
{
    try
    {
        localStorage.removeItem(RECENT_FILES_KEY);
    }
    catch(error)
    {
        ///忽略存储异常
    }
}

function applyProject(project)
{
    currentProject = project;

    ///工程切换时重建 Lua 语言服务索引；空根目录表示关闭工程
    lspClient.restart(project && project.root ? project.root : '')
        .then(() => symbolPanel.refresh())
        .catch(reportError);

    ///运行视图跟随工程刷新 launch.json 配置
    runView.setProject(project);

    if(! project || ! project.root)
    {
        appliedRoot = '';
        session.setProject('');
        tree.setProject(null);
        search.clear();
        return;
    }

    tree.setProject(project);
    search.clear();

    const workspace = project.workspace || {};
    applySidebarState(workspace.sidebar);

    const hasWorkspace = (Array.isArray(workspace.groups) && workspace.groups.length > 0)
        || (Array.isArray(workspace.tabs) && workspace.tabs.length > 0);

    if(hasWorkspace && project.root !== appliedRoot)
    {
        session.restoreState(workspace)
            .then(() =>
            {
                ///恢复完成后在工程树中展开并定位上次激活的标签
                const active = session.getState().active;
                tree.reveal(projectRelPath(active, project.root)).catch(reportError);
            })
            .catch(reportError);
    }

    appliedRoot = project.root;
    session.setProject(appliedRoot);
}

///------------- 宿主通信 -------------

///宿主菜单命令入口（EditorView::requestSave / requestSaveAs 调用）
window.editorHost = {
    onCommand(command)
    {
        if(! command)
        {
            return;
        }

        if(command.type === 'command.save')
        {
            session.save().catch(reportError);
        }
        else if(command.type === 'command.saveAs')
        {
            session.saveAs().catch(reportError);
        }
    },
};

///页面内链接交给系统默认浏览器：阻止 CEF 在应用内跳转/弹窗
///Ctrl+左键、普通左键、target=_blank 都走同一入口
document.addEventListener('click', (event) =>
{
    const anchor = event.target && event.target.closest ? event.target.closest('a[href]') : null;
    if(! anchor)
    {
        return;
    }

    const href = anchor.getAttribute('href') || '';

    ///锚点、脚本链接、站内相对链接保持原行为
    if(! /^(https?:|mailto:)/i.test(href))
    {
        return;
    }

    event.preventDefault();
    event.stopPropagation();

    request('shell.openUrl', { url: href }).catch(reportError);
}, true);

///window.open 同样转交系统浏览器（OSR 下没有弹出窗口）
window.open = (url) =>
{
    if(url)
    {
        request('shell.openUrl', { url: String(url) }).catch(reportError);
    }

    return null;
};

///宿主主动推送的文档事件
listenEvents((event) =>
{
    if(! event || ! event.type)
    {
        return;
    }

    if(event.type === 'project.opened')
    {
        applyProject(event.data || {});
    }

    if(event.type === 'project.closed')
    {
        applyProject(null);

        ///关闭目录同时关闭所有标签（脏文档会先弹出确认）
        session.closeAll().catch(reportError);
    }

    if(event.type === 'file.opened')
    {
        session.applyFile(event.data || {});
    }

    ///目录内容被外部修改：刷新对应层级
    if(event.type === 'dir.changed')
    {
        const relPath = (event.data && event.data.relPath) || '';
        tree.refresh(relPath);
        commandCenter.invalidate();

        ///工程根变化意味着 launch.json 可能被新增/删除/修改
        if(relPath === '')
        {
            runView.refresh();
        }
    }

    ///已打开的文件被外部修改：提示重载或直接同步
    if(event.type === 'file.externalChanged')
    {
        session.handleExternalChange(event.data || {}).catch(reportError);

        const path = String((event.data && event.data.path) || '');
        if(path.toLowerCase().endsWith('launch.json'))
        {
            runView.refresh();
        }
    }

    ///宿主日志（Qt 日志 / 页面 console）
    if(event.type === 'log.append')
    {
        outputPanel.append(event.data || {});
    }

    ///运行：开始 / 输出 / 结束
    if(event.type === 'run.started')
    {
        const data = event.data || {};
        setRunning(true);
        outputPanel.show('run');

        const entryPath = String(data.path || '');
        const name = entryPath.split(/[\\/]/).pop();

        ///入口文件在工程内时显示相对路径，否则显示完整路径
        const root = (currentProject && currentProject.root ? String(currentProject.root) : '')
            .replace(/[\\/]+$/, '')
            .replace(/\\/g, '/');
        const normalized = entryPath.replace(/\\/g, '/');
        const entry = root && normalized.toLowerCase().startsWith(`${root.toLowerCase()}/`)
            ? normalized.slice(root.length + 1)
            : entryPath;

        runView.setRunning(true, {
            name: runView.getSelectedName() || name,
            interpreter: data.interpreter,
            entry,
            entryPath,
        });
        appendRunNotice(`> 运行 ${name}（${data.interpreter || 'lua'}）`);
        ///输出入口绝对路径与工作目录，方便确认 require 基准
        appendRunNotice(`> 文件：${entryPath || '-'}`);
        appendRunNotice(`> cwd：${String(data.cwd || '-')}`);
    }

    if(event.type === 'run.output')
    {
        const data = event.data || {};
        outputPanel.appendRunLines(data.stream, data.text);
    }

    if(event.type === 'run.finished')
    {
        const data = event.data || {};
        const code = Number(data.code) || 0;
        setRunning(false);
        runView.setRunning(false);
        appendRunNotice(data.crashed ? `进程异常退出，代码 ${code}` : `进程退出，代码 ${code}`,
            data.crashed || code !== 0 ? 'error' : 'info');
    }

    ///LSP 服务器主动通知：诊断等
    if(event.type === 'lsp.notification')
    {
        lspClient.handleNotification(event.data && event.data.json);
    }
});

if(isHostAvailable())
{
    request('app.ready')
        .then((result) =>
        {
            console.info(`编辑器已就绪，宿主版本 ${result.managerVersion || 'unknown'}`);
        })
        ///页面刷新时恢复已打开的工程与工作区
        .then(() => request('project.info'))
        .then((project) =>
        {
            applyProject(project);
        })
        .catch(reportError);
}
else
{
    console.warn('未检测到宿主 cefQuery，当前为纯浏览器调试模式');
}
