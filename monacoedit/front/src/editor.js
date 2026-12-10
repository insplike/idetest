///编辑器会话：多标签文档（每个文件独立 Monaco Model）+ 双编辑组（VS Code 式分屏）
///文档模型全局共享，每个编辑组拥有独立的编辑器、标签栏与活动文件
import { request } from './host.js';
import { confirmAction } from './modal.js';
import { createQuickPick } from './quickpick.js';
import { createTabBar, getTabDragSource } from './tabs.js';
import { createBreadcrumb } from './breadcrumb.js';
import { createEditorsPicker } from './editors-picker.js';
import { detectLanguage, defaultFileName, imageMime } from './language.js';
import { clearExternalDropHighlight, getExternalDragPaths, isExternalFileDrag, resetExternalDrag } from './externaldrag.js';

///宿主接口集中定义：方法名和参数结构只在这里出现一次，便于查看与修改
const hostApi = {
    openDialog: () => request('file.openDialog'),
    ///按绝对路径打开任意文件（最近文件使用，不受工程范围限制）
    openPath: (path) => request('file.openPath', { path }),
    read: (relPath) => request('file.read', { relPath }),
    ///图片预览：按工程内相对路径读取 base64
    readImage: (relPath) => request('file.readImage', { relPath }),
    ///外部变更重载：按绝对路径读取（宿主仍会校验是否在工程内）
    readPath: (path) => request('file.read', { path }),
    ///二进制「仍然打开」：无视二进制判定，按文本强制解码
    readForce: (path) => request('file.read', /^[A-Za-z]:[\\/]/.test(path)
        ? { path, force: true }
        : { relPath: path, force: true }),
    save: (payload) => request('file.save', payload),
    saveAs: (payload) => request('file.saveAs', payload),
    activate: (payload) => request('editor.activate', payload),
    dirty: (dirty) => request('editor.dirty', { dirty }),
    cursor: (line, column) => request('editor.cursor', { line, column }),
};

///可用的拆分方向：新编辑组相对当前组的位置
const SPLIT_DIRECTIONS = ['left', 'right', 'up', 'down'];

///欢迎页虚拟标签 id：只用于标签栏展示，不是真实文档
const WELCOME_TAB_ID = '__welcome__';

///标签行图标：后退/前进/显示所有编辑器/关闭分窗（向量图形，替代文本字符）
const ICON_BACK = '<svg viewBox="0 0 16 16" width="14" height="14" fill="currentColor">'
    + '<path d="M10.5 3.5 5 8l5.5 4.5V3.5z"/></svg>';
const ICON_FORWARD = '<svg viewBox="0 0 16 16" width="14" height="14" fill="currentColor">'
    + '<path d="M5.5 3.5 11 8l-5.5 4.5V3.5z"/></svg>';
const ICON_ALL_EDITORS = '<svg viewBox="0 0 16 16" width="14" height="14" fill="currentColor">'
    + '<path d="M3 3.5h10V5H3zM3 7h10v1.5H3zM3 10.5h10V12H3z"/></svg>';
///关闭分窗：两块面板中间的合并叉线
const ICON_CLOSE_SPLIT = '<svg viewBox="0 0 16 16" width="14" height="14" fill="none"'
    + ' stroke="currentColor" stroke-width="1.5" stroke-linecap="round">'
    + '<path d="M4.5 4.5 11.5 11.5M11.5 4.5 4.5 11.5"/></svg>';

function baseName(path)
{
    const index = Math.max(path.lastIndexOf('/'), path.lastIndexOf('\\'));
    return index >= 0 ? path.slice(index + 1) : path;
}

function warn(error)
{
    console.warn(error && error.message ? error.message : error);
}

///每个编辑组独立的编辑器实例（共享 Monaco Model，不共享视图）
function createMonacoEditor(monaco, hostEl)
{
    const editor = monaco.editor.create(hostEl, {
        value: '',
        language: 'plaintext',
        automaticLayout: true,
        fontSize: 14,
        tabSize: 4,
        insertSpaces: true,
        detectIndentation: false,
        wordWrap: 'off',
        minimap: { enabled: true },
        ///目录层级由自定义面包屑（breadcrumb.js）提供，关闭原生仅含文件名的版本
        breadcrumbs: { enabled: false },
        scrollBeyondLastLine: false,
        renderWhitespace: 'selection',
        smoothScrolling: true,
        cursorBlinking: 'smooth',
        fontFamily: "'Cascadia Mono', Consolas, 'Courier New', monospace",
        largeFileOptimizations: true,
        wordBasedSuggestions: true,
    });

    ///初始空 Model 由第一个标签接管，直接丢弃以免泄漏
    const initialModel = editor.getModel();
    editor.setModel(null);
    if(initialModel)
    {
        initialModel.dispose();
    }

    return editor;
}

export function createEditorSession(monaco, options = {})
{
    const groupsRoot = options.groupsRoot || null;
    const primaryRefs = options.primary || null;
    const onDocOpened = options.onDocOpened || null;
    ///欢迎页快捷入口（打开文件 / 打开工程 / 搜索）由外部注入处理
    const onWelcomeAction = options.onWelcomeAction || null;
    const resolveTabPath = options.resolvePath || null;

    const docs = new Map();
    ///编辑组：第一个为主组，拆分后增加副组
    const groups = [];
    let activeGroupId = null;
    ///布局树：叶子 { type:'leaf', groupId }，拆分节点 { type:'split', direction, ratio, children }
    ///拆分节点可嵌套，children 顺序即视觉顺序（row 左到右 / column 上到下）
    let layoutRoot = null;
    ///按帧合并的 layout 调度
    let splitLayoutFrame = 0;
    let groupSeq = 0;
    let untitledSeq = 0;
    let stateListener = null;
    ///内容/活动文档可能有多个消费者（Markdown 预览、符号面板），用集合分别通知
    const contentListeners = new Set();
    const activeDocListeners = new Set();
    let restoring = false;
    ///Lua 语言服务桥（由 main.js 注入）
    let lsp = null;
    let projectRoot = '';
    let binaryOpening = false;

    const quickPick = createQuickPick();

    ///------------- 编辑组基础查询 -------------

    function groupById(id)
    {
        return groups.find((group) => group.id === id) || null;
    }

    function primaryGroup()
    {
        return groups[0] || null;
    }

    function activeGroup()
    {
        return groupById(activeGroupId) || groups[0] || null;
    }

    function groupOf(docId)
    {
        return groups.find((group) => group.openIds.indexOf(docId) >= 0) || null;
    }

    function activeDoc(groupId)
    {
        const group = groupById(groupId) || activeGroup();
        return group ? (docs.get(group.activeId) || null) : null;
    }

    function isActiveInActiveGroup(docId)
    {
        const group = activeGroup();
        return !! (group && group.activeId === docId);
    }

    ///------------- 通知外部 -------------

    ///标签/光标变化时通知外部（工作区记忆据此做防抖保存）
    function notifyStateChanged()
    {
        ///恢复过程中标签尚未齐全，先不触发保存
        if(! stateListener || restoring)
        {
            return;
        }

        try
        {
            stateListener();
        }
        catch(error)
        {
            warn(error);
        }
    }

    ///活动文件切换（供 Markdown 预览、符号面板等旁路视图刷新）
    function notifyActiveDocChanged()
    {
        activeDocListeners.forEach((listener) =>
        {
            try
            {
                listener();
            }
            catch(error)
            {
                warn(error);
            }
        });
    }

    ///任意模型内容变化（Markdown 预览、符号面板据此刷新）
    function notifyContentChanged()
    {
        contentListeners.forEach((listener) =>
        {
            try
            {
                listener();
            }
            catch(error)
            {
                warn(error);
            }
        });
    }

    ///------------- 语言服务 -------------

    function isLuaModel(model)
    {
        return !! (model && ! model.isDisposed() && model.getLanguageId() === 'lua');
    }

    ///立即把最新内容同步给 LSP（保存前 / 关闭前调用）
    function flushLspChange(doc)
    {
        if(! doc || ! lsp)
        {
            return;
        }

        if(doc.lspTimer)
        {
            clearTimeout(doc.lspTimer);
            doc.lspTimer = null;
        }

        lsp.flushContentChanges(doc.model);
    }

    ///编辑防抖：300ms 内只发一次 didChange（增量变更在此合并）
    function scheduleLspChange(doc)
    {
        if(! lsp || ! isLuaModel(doc.model))
        {
            return;
        }

        if(doc.lspTimer)
        {
            clearTimeout(doc.lspTimer);
        }

        doc.lspTimer = setTimeout(() =>
        {
            doc.lspTimer = null;

            if(lsp)
            {
                lsp.flushContentChanges(doc.model);
            }
        }, 300);
    }

    ///接入语言服务：把已经打开的 Lua 文档补发 didOpen
    function setLsp(bridge)
    {
        lsp = bridge;

        if(! lsp)
        {
            return;
        }

        docs.forEach((doc) =>
        {
            if(doc.model)
            {
                lsp.openDocument(doc.model);
            }
        });
    }

    ///------------- 编辑组视图层 -------------

    ///图片/二进制提示层：盖在编辑器上，跟随各编辑组独立显示
    function attachViews(group)
    {
        const host = group.hostEl;

        const imageView = document.createElement('div');
        imageView.className = 'image-preview hidden';
        const imageEl = document.createElement('img');
        imageEl.alt = '';
        imageView.appendChild(imageEl);
        host.appendChild(imageView);

        const binaryView = document.createElement('div');
        binaryView.className = 'binary-preview hidden';
        const binaryTitle = document.createElement('div');
        binaryTitle.className = 'binary-preview-title';
        binaryTitle.textContent = '无法在编辑器中显示该文件';
        const binaryDetail = document.createElement('div');
        binaryDetail.className = 'binary-preview-detail';
        const binaryPath = document.createElement('div');
        binaryPath.className = 'binary-preview-path';
        const binaryOpen = document.createElement('button');
        binaryOpen.type = 'button';
        binaryOpen.className = 'binary-preview-open';
        binaryOpen.textContent = '仍然打开';
        binaryView.append(binaryTitle, binaryDetail, binaryPath, binaryOpen);
        host.appendChild(binaryView);

        ///欢迎页：组内没有任何标签时显示，不作为标签存在（替代空白「未命名」）
        const welcomeView = document.createElement('div');
        welcomeView.className = 'welcome-view hidden';

        const welcomeInner = document.createElement('div');
        welcomeInner.className = 'welcome-inner';

        const welcomeTitle = document.createElement('div');
        welcomeTitle.className = 'welcome-title';
        welcomeTitle.textContent = 'Monaco Lua Editor';

        const welcomeSubtitle = document.createElement('div');
        welcomeSubtitle.className = 'welcome-subtitle';
        welcomeSubtitle.textContent = '从左侧打开文件，或使用下面的快捷入口开始';

        const welcomeActions = document.createElement('div');
        welcomeActions.className = 'welcome-actions';

        [
            { action: 'openFile', label: '打开文件…', key: 'Ctrl+O' },
            { action: 'openFolder', label: '打开工程文件夹…', key: '' },
            { action: 'search', label: '在工作区中搜索', key: 'Ctrl+Shift+F' },
        ].forEach((item) =>
        {
            const button = document.createElement('button');
            button.type = 'button';
            button.className = 'welcome-action';

            const label = document.createElement('span');
            label.className = 'welcome-action-label';
            label.textContent = item.label;
            button.appendChild(label);

            if(item.key)
            {
                const key = document.createElement('span');
                key.className = 'welcome-action-key';
                key.textContent = item.key;
                button.appendChild(key);
            }

            button.addEventListener('click', () =>
            {
                if(onWelcomeAction)
                {
                    ///带上所属编辑组：欢迎页所在组就是打开目标组
                    onWelcomeAction(item.action, group.id);
                }
            });
            welcomeActions.appendChild(button);
        });

        welcomeInner.append(welcomeTitle, welcomeSubtitle, welcomeActions);
        welcomeView.appendChild(welcomeInner);
        host.appendChild(welcomeView);

        group.welcomeView = welcomeView;

        group.imageView = imageView;
        group.imageEl = imageEl;
        group.binaryView = binaryView;
        group.binaryDetail = binaryDetail;
        group.binaryPath = binaryPath;
        group.binaryDoc = null;

        binaryOpen.addEventListener('click', () =>
        {
            if(! group.binaryDoc)
            {
                return;
            }

            ///像 VS Code 的「打开方式」：顶部弹出可搜索的编辑器列表
            quickPick.open(
                {
                    placeholder: '选择打开方式…',
                    items: [
                        {
                            id: 'text',
                            label: '文本编辑器',
                            description: '忽略二进制判定，按文本强制解码',
                        },
                    ],
                },
                (item) =>
                {
                    if(item.id === 'text')
                    {
                        openBinaryAnyway(group.binaryDoc, group);
                    }
                });
        });
    }

    function showBinary(group, doc)
    {
        group.binaryDoc = doc && doc.kind === 'binary' ? doc : null;

        if(group.binaryDoc)
        {
            group.binaryDetail.textContent = doc.message || '二进制文件不支持预览';
            group.binaryPath.textContent = doc.path || '';
            group.binaryView.classList.remove('hidden');
        }
        else
        {
            group.binaryView.classList.add('hidden');
        }
    }

    function showImage(group, doc)
    {
        if(doc && doc.kind === 'image')
        {
            group.imageEl.src = doc.dataUrl;
            group.imageEl.alt = doc.name;
            group.imageView.classList.remove('hidden');
        }
        else
        {
            group.imageEl.removeAttribute('src');
            group.imageView.classList.add('hidden');
        }
    }

    function renderTabs(group)
    {
        if(! group || ! group.tabBar)
        {
            return;
        }

        ///组内没有标签且欢迎页未被关闭时，把欢迎页作为虚拟标签渲染
        const empty = group.openIds.length === 0;
        const showWelcome = ! group.welcomeDismissed && (empty || group.welcomeActive);

        const items = group.openIds
            .map((id) => docs.get(id))
            .filter(Boolean)
            .map((doc) => ({
                id: doc.id,
                name: doc.name,
                path: doc.path,
                dirty: doc.dirty,
                languageId: doc.model && ! doc.model.isDisposed() ? doc.model.getLanguageId() : '',
            }));

        if(showWelcome)
        {
            items.push({
                id: WELCOME_TAB_ID,
                name: '欢迎',
                path: '',
                dirty: false,
                languageId: '',
                virtual: true,
            });
        }

        group.tabBar.render(items, showWelcome ? WELCOME_TAB_ID : group.activeId);

        ///欢迎页在空组或帮助菜单主动打开时显示，打开真实文件后自动隐藏
        if(group.welcomeView)
        {
            group.welcomeView.classList.toggle('hidden', ! showWelcome);
        }
    }

    ///聚焦欢迎页：不改变活动文档，只让该编辑组成为活动组
    function focusWelcome(group)
    {
        setActiveGroup(group);
        updateBreadcrumb(group);
        updateTitle();
    }

    ///显示欢迎页（帮助菜单入口）：不关闭现有标签，用欢迎标签覆盖当前组编辑区
    function showWelcome(groupId)
    {
        const group = groupById(groupId) || activeGroup();
        if(! group)
        {
            return;
        }

        group.welcomeDismissed = false;
        group.welcomeActive = true;
        setActiveGroup(group);
        renderTabs(group);
        updateBreadcrumb(group);
        updateTitle();

        ///预览层层级高于欢迎页，显示欢迎页时先收起
        if(group.previewEl)
        {
            group.previewEl.hidden = true;
        }

        ///把焦点交给欢迎页按钮，避免继续编辑被遮住的文件
        const firstAction = group.welcomeView ? group.welcomeView.querySelector('.welcome-action') : null;
        if(firstAction)
        {
            firstAction.focus();
        }
    }

    ///关闭欢迎标签：与关闭组内最后一个标签一致，分屏时解散该组
    function dismissWelcome(group)
    {
        ///只有空组关闭欢迎标签时才解散分组；有标签时仅收起覆盖层
        if(group.openIds.length === 0 && collapseGroup(group))
        {
            return;
        }

        group.welcomeActive = false;
        group.welcomeDismissed = true;
        renderTabs(group);
        updateBreadcrumb(group);
        updateTitle();
        notifyActiveDocChanged();
    }

    function renderAllTabs()
    {
        groups.forEach((group) => renderTabs(group));
    }

    function updateTitle()
    {
        const group = activeGroup();
        ///欢迎页覆盖编辑区时标题栏不显示被遮住的文件名
        const doc = group && group.welcomeActive ? null : activeDoc();
        const name = doc ? doc.name : '';
        const pending = doc && doc.dirty ? '* ' : '';
        document.title = name ? `${pending}${name} - Monaco Lua Editor` : 'Monaco Lua Editor';
    }

    function updateBreadcrumb(group)
    {
        if(! group || ! group.breadcrumb)
        {
            return;
        }

        const doc = group.welcomeActive ? null : docs.get(group.activeId);
        group.breadcrumb.setPath(doc ? doc.path : '');
    }

    ///把当前活动文档的路径/编码/换行/脏状态同步给宿主，驱动标题栏与状态栏
    function syncHost(doc)
    {
        hostApi.activate({
            path: doc.path,
            encoding: doc.encoding,
            eol: doc.eol,
            dirty: doc.dirty,
        }).catch(warn);
    }

    function updateGroupActiveClass()
    {
        groups.forEach((group) => group.element.classList.toggle('active', group.id === activeGroupId));
    }

    ///切换活动编辑组：只改变焦点归属，标题/状态栏由调用方同步
    function setActiveGroup(group)
    {
        if(! group || activeGroupId === group.id)
        {
            return;
        }

        activeGroupId = group.id;
        updateGroupActiveClass();
        ///标题跟随活动组：空组（欢迎页）也要显示应用名
        updateTitle();
        notifyActiveDocChanged();
        notifyStateChanged();
    }

    ///------------- 布局树 -------------

    function leafNode(groupId)
    {
        return { type: 'leaf', groupId };
    }

    ///在布局树中查找包含指定编辑组的叶子
    function findLeaf(node, groupId)
    {
        if(! node)
        {
            return null;
        }

        if(node.type === 'leaf')
        {
            return node.groupId === groupId ? node : null;
        }

        for(const child of node.children)
        {
            const hit = findLeaf(child, groupId);
            if(hit)
            {
                return hit;
            }
        }

        return null;
    }

    ///用新节点替换树中的目标叶子，返回替换后的根节点
    function replaceLeaf(node, target, replacement)
    {
        if(! node || node === target)
        {
            return replacement;
        }

        if(node.type === 'split')
        {
            node.children = node.children.map((child) => replaceLeaf(child, target, replacement));
        }

        return node;
    }

    ///从布局树中移除编辑组；只剩一个子节点的拆分折叠为该子节点
    function removeLeaf(node, groupId)
    {
        if(! node)
        {
            return null;
        }

        if(node.type === 'leaf')
        {
            return node.groupId === groupId ? null : node;
        }

        const children = [];
        node.children.forEach((child) =>
        {
            const next = removeLeaf(child, groupId);
            if(next)
            {
                children.push(next);
            }
        });

        if(children.length === 0)
        {
            return null;
        }

        if(children.length === 1)
        {
            return children[0];
        }

        node.children = children;
        return node;
    }

    ///按视觉顺序列出布局树中的编辑组 id
    function leafGroupIds(node, out = [])
    {
        if(! node)
        {
            return out;
        }

        if(node.type === 'leaf')
        {
            out.push(node.groupId);
            return out;
        }

        node.children.forEach((child) => leafGroupIds(child, out));
        return out;
    }

    ///相邻编辑组：关闭某组时把标签并入它，优先左右/上下相邻的组
    function neighborGroup(group)
    {
        const order = leafGroupIds(layoutRoot);
        const index = order.indexOf(group.id);
        const candidates = [];

        if(index >= 0)
        {
            if(order[index + 1])
            {
                candidates.push(order[index + 1]);
            }

            if(index > 0)
            {
                candidates.push(order[index - 1]);
            }
        }

        order.forEach((id) =>
        {
            if(id !== group.id && candidates.indexOf(id) < 0)
            {
                candidates.push(id);
            }
        });

        return groupById(candidates[0]) || primaryGroup();
    }

    ///布局树缺失时的兜底：主组单列或所有组横向均分
    function buildDefaultLayout()
    {
        if(groups.length < 2)
        {
            return groups[0] ? leafNode(groups[0].id) : null;
        }

        return {
            type: 'split',
            direction: 'row',
            ratio: 1 / groups.length,
            children: groups.map((group) => leafNode(group.id)),
        };
    }

    ///------------- 布局渲染 -------------

    ///刷新分窗按钮/整体标记，并按布局树重建 DOM
    function applyLayout()
    {
        if(! groupsRoot)
        {
            return;
        }

        const split = groups.length > 1;
        groupsRoot.classList.toggle('is-split', split);

        ///主组的关闭分窗按钮只在拆分时显示（副组随分组创建/销毁）
        groups.forEach((group) =>
        {
            const btn = group.element.querySelector('.group-unsplit');
            if(btn)
            {
                btn.hidden = ! split;
            }
        });

        ///布局树缺失或与编辑组集合不一致时重建，避免有组没有落点
        if(groups.length === 0)
        {
            layoutRoot = null;
        }
        else if(! layoutRoot || groups.some((group) => ! findLeaf(layoutRoot, group.id)))
        {
            layoutRoot = buildDefaultLayout();
        }

        const rootEl = layoutRoot ? renderLayoutNode(layoutRoot) : null;
        groupsRoot.replaceChildren(...(rootEl ? [rootEl] : []));

        ///根节点直接是编辑组时铺满整个容器
        if(rootEl && rootEl.classList.contains('editor-group'))
        {
            rootEl.style.flex = '';
        }
    }

    ///按布局树渲染：拆分节点是 flex 容器，叶子直接复用编辑组元素
    function renderLayoutNode(node)
    {
        if(node.type === 'leaf')
        {
            const group = groupById(node.groupId);
            return group ? group.element : null;
        }

        const container = document.createElement('div');
        container.className = 'editor-split';
        container.dataset.direction = node.direction;

        const children = node.children.map((child) => renderLayoutNode(child)).filter(Boolean);
        if(children.length === 1)
        {
            return children[0];
        }

        children.forEach((childEl, index) =>
        {
            if(index > 0)
            {
                container.appendChild(createSplitter(node, container));
            }

            ///首个子节点按比例占位，其余均分剩余空间
            childEl.style.flex = index === 0 ? `0 0 ${(node.ratio * 100).toFixed(3)}%` : '1 1 0';
            container.appendChild(childEl);
        });

        return container;
    }

    ///为拆分节点创建分隔条：拖拽只调整该节点两个子节点的占比
    function createSplitter(node, container)
    {
        const splitter = document.createElement('div');
        splitter.className = 'group-splitter';
        splitter.dataset.axis = node.direction === 'row' ? 'col' : 'row';
        splitter.addEventListener('pointerdown', (event) => startSplitDrag(event, node, container, splitter));
        return splitter;
    }

    ///拖拽分隔条：按指针在该容器内的位置计算首个子节点占比
    function startSplitDrag(event, node, container, splitter)
    {
        if(event.button !== 0 || ! container)
        {
            return;
        }

        event.preventDefault();

        const rect = container.getBoundingClientRect();
        const horizontal = node.direction === 'row';
        const size = horizontal ? rect.width : rect.height;
        if(size <= 0)
        {
            return;
        }

        ///两侧至少保留 120px，避免把某一组拖到不可用
        const minRatio = Math.min(0.45, 120 / size);
        splitter.setPointerCapture(event.pointerId);
        document.body.style.cursor = horizontal ? 'col-resize' : 'row-resize';

        const first = container.firstElementChild;

        const onMove = (moveEvent) =>
        {
            const position = horizontal
                ? moveEvent.clientX - rect.left
                : moveEvent.clientY - rect.top;
            node.ratio = Math.min(1 - minRatio, Math.max(minRatio, position / size));

            if(first)
            {
                first.style.flex = `0 0 ${(node.ratio * 100).toFixed(3)}%`;
            }

            scheduleLayoutAll();
        };

        const onEnd = () =>
        {
            splitter.removeEventListener('pointermove', onMove);
            splitter.removeEventListener('pointerup', onEnd);
            splitter.removeEventListener('pointercancel', onEnd);

            if(splitter.hasPointerCapture(event.pointerId))
            {
                splitter.releasePointerCapture(event.pointerId);
            }

            document.body.style.cursor = '';
            layoutAll();
            notifyStateChanged();
        };

        splitter.addEventListener('pointermove', onMove);
        splitter.addEventListener('pointerup', onEnd);
        splitter.addEventListener('pointercancel', onEnd);
    }

    ///拖拽过程中按帧合并 Monaco layout，避免高频重排
    function scheduleLayoutAll()
    {
        if(splitLayoutFrame)
        {
            return;
        }

        splitLayoutFrame = requestAnimationFrame(() =>
        {
            splitLayoutFrame = 0;
            layoutAll();
        });
    }

    function layoutAll()
    {
        groups.forEach((group) => group.editor.layout());
    }

    ///保存当前组的活动文档视图状态与光标，供组内切标签/工作区记忆使用
    function saveGroupView(group)
    {
        const doc = docs.get(group.activeId);
        if(! doc || ! doc.model || ! group.editor.getModel())
        {
            return;
        }

        group.viewStates.set(doc.id, group.editor.saveViewState());
        group.cursors.set(doc.id, group.editor.getPosition());
    }

    ///------------- 文档创建与内容变更 -------------

    function handleContentChanged(doc, event)
    {
        if(doc.applying)
        {
            return;
        }

        ///把 Monaco 的增量范围记入待发队列，由防抖定时器合并发送
        if(lsp && event && event.changes && event.changes.length > 0)
        {
            lsp.recordContentChanges(doc.model, event.changes);
        }

        scheduleLspChange(doc);
        notifyContentChanged();

        const dirty = doc.model.getAlternativeVersionId() !== doc.savedVersionId;
        if(dirty === doc.dirty)
        {
            return;
        }

        doc.dirty = dirty;
        groups.forEach((group) =>
        {
            if(group.openIds.indexOf(doc.id) >= 0)
            {
                renderTabs(group);
            }
        });

        if(isActiveInActiveGroup(doc.id))
        {
            updateTitle();
            hostApi.dirty(dirty).catch(warn);
        }
    }

    function createDoc(file)
    {
        const path = file.path || '';
        const id = path || `untitled:${++untitledSeq}`;
        const uri = path
            ? monaco.Uri.file(path)
            : monaco.Uri.parse(`inmemory://model/${untitledSeq}`);

        ///同一文件被并发打开（如快速双击/连点“仍然打开”）时模型可能已存在，
        ///直接复用并覆盖内容，避免 ModelService 报重复 URI
        let model = monaco.editor.getModel(uri);
        if(model)
        {
            model.setValue(file.content || '');
        }
        else
        {
            model = monaco.editor.createModel(file.content || '', detectLanguage(path), uri);
        }
        const doc = {
            id,
            path,
            name: path ? baseName(path) : '未命名',
            kind: 'text',
            encoding: file.encoding || 'utf-8',
            eol: file.eol || 'lf',
            mtime: Number(file.mtime) || 0,
            model,
            savedVersionId: model.getAlternativeVersionId(),
            dirty: false,
            applying: false,
            lspTimer: null,
        };

        ///注意：ITextModel 的事件是 onDidChangeContent，onDidChangeModelContent 属于 editor
        doc.subscription = model.onDidChangeContent((event) => handleContentChanged(doc, event));
        docs.set(id, doc);

        if(lsp)
        {
            ///强制打开的二进制文件让宿主忽略二进制判定后读盘
            lsp.openDocument(model, { force: !! file.force });
        }

        return doc;
    }

    ///图片文档：只读预览，不创建 Monaco Model
    function createImageDoc(file)
    {
        const path = file.path || '';
        const id = path || `image:${++untitledSeq}`;
        const doc = {
            id,
            path,
            name: path ? baseName(path) : '图片',
            kind: 'image',
            mime: file.mime || '',
            dataUrl: `data:${file.mime || 'image/png'};base64,${file.data || ''}`,
            encoding: '',
            eol: '',
            mtime: Number(file.mtime) || 0,
            model: null,
            savedVersionId: 0,
            dirty: false,
            applying: false,
            subscription: null,
        };

        docs.set(id, doc);
        return doc;
    }

    ///二进制等无法解析的文件：只保留标签与提示信息，不创建编辑器模型
    function createBinaryDoc(relPath, message)
    {
        const doc = {
            id: relPath,
            path: relPath,
            name: baseName(relPath),
            kind: 'binary',
            message,
            encoding: '',
            eol: '',
            mtime: 0,
            model: null,
            savedVersionId: 0,
            dirty: false,
            applying: false,
            subscription: null,
        };

        docs.set(doc.id, doc);
        return doc;
    }

    function markSaved(doc)
    {
        doc.savedVersionId = doc.model.getAlternativeVersionId();
        doc.dirty = false;
        groups.forEach((group) =>
        {
            if(group.openIds.indexOf(doc.id) >= 0)
            {
                renderTabs(group);
            }
        });

        if(isActiveInActiveGroup(doc.id))
        {
            updateTitle();
            hostApi.dirty(false).catch(warn);
        }

        notifyStateChanged();
    }

    ///另存为后路径变化，需要把标签从旧键迁移到新键（所有编辑组同步）
    function rekey(doc, newPath)
    {
        if(! newPath || newPath === doc.path)
        {
            return;
        }

        const oldId = doc.id;
        docs.delete(oldId);

        doc.path = newPath;
        doc.id = newPath;
        doc.name = baseName(newPath);
        docs.set(doc.id, doc);

        groups.forEach((group) =>
        {
            const index = group.openIds.indexOf(oldId);
            if(index >= 0)
            {
                group.openIds[index] = doc.id;
            }

            if(group.activeId === oldId)
            {
                group.activeId = doc.id;
            }

            if(group.viewStates.has(oldId))
            {
                group.viewStates.set(doc.id, group.viewStates.get(oldId));
                group.viewStates.delete(oldId);
            }

            if(group.cursors.has(oldId))
            {
                group.cursors.set(doc.id, group.cursors.get(oldId));
                group.cursors.delete(oldId);
            }
        });
    }

    ///------------- 激活/打开/关闭 -------------

    function activate(id, groupId)
    {
        const group = groupById(groupId) || activeGroup();
        const next = docs.get(id);
        if(! group || ! next)
        {
            return;
        }

        ///打开真实文档后重置欢迎页关闭状态，下次空组重新显示
        group.welcomeDismissed = false;
        group.welcomeActive = false;

        if(group.openIds.indexOf(id) < 0)
        {
            group.openIds.push(id);
        }

        ///已激活时直接返回；但如果该路径的文档被就地替换（如二进制「仍然打开」
        ///删除占位标签后同一 id 换成文本模型），需要继续重建视图
        if(group.activeId === id && group.editor.getModel() === (next.model || null))
        {
            setActiveGroup(group);
            group.editor.focus();
            renderTabs(group);
            updateBreadcrumb(group);
            return;
        }

        saveGroupView(group);

        ///普通激活（点标签、从树/快速打开等）同样记入本分窗导航栈，
        ///供顶部分窗的 后退/前进 使用；程序化导航期间由 suppressHistory 抑制
        if(! suppressHistory && group.activeId && group.activeId !== id && docs.has(group.activeId))
        {
            const position = group.editor.getPosition();
            group.backStack.push({
                id: group.activeId,
                line: position ? position.lineNumber : 1,
                column: position ? position.column : 1,
            });
            group.forwardStack.length = 0;
            updateHistoryButtons(group);
        }

        group.activeId = id;
        showImage(group, next);
        showBinary(group, next);
        group.editor.setModel(next.model || null);

        const viewState = group.viewStates.get(id);
        if(viewState)
        {
            group.editor.restoreViewState(viewState);
        }

        ///恢复工作区时记录的定位：模型就绪后再跳到目标行列
        if(next.restorePosition)
        {
            const position = next.restorePosition;
            next.restorePosition = null;
            group.editor.setPosition({ lineNumber: position.line, column: position.column });
            group.editor.revealLineInCenter(position.line);
        }

        setActiveGroup(group);
        group.editor.focus();
        renderTabs(group);
        updateTitle();
        syncHost(next);
        updateBreadcrumb(group);
        notifyActiveDocChanged();
        notifyStateChanged();
    }

    ///打开或激活一个文档；同一路径只会存在一个文档，可同时出现在多个编辑组
    function openFile(file, groupId)
    {
        if(! file)
        {
            return null;
        }

        const group = groupById(groupId) || activeGroup();
        const path = file.path || '';

        if(path && docs.has(path))
        {
            const existing = docs.get(path);
            activate(existing.id, group ? group.id : undefined);
            ///重新激活也算一次使用，用于刷新“最近打开”顺序
            if(onDocOpened)
            {
                onDocOpened(existing);
            }

            return existing;
        }

        const doc = file.image
            ? createImageDoc(file)
            : (file.binary
                ? createBinaryDoc(path, file.message || '二进制文件不支持预览')
                : createDoc(file));
        activate(doc.id, group ? group.id : undefined);

        if(onDocOpened)
        {
            onDocOpened(doc);
        }

        return doc;
    }

    ///二进制「仍然打开」：忽略二进制限制，强制解码后替换当前标签
    async function openBinaryAnyway(doc, group)
    {
        if(! doc || doc.kind !== 'binary' || ! doc.path || binaryOpening)
        {
            return;
        }

        binaryOpening = true;

        const targetGroup = group || groupOf(doc.id) || activeGroup();

        try
        {
            const file = await hostApi.readForce(doc.path);

            ///宿主接到 didOpen 后按路径读盘，这里标记强制解码以保持一致
            if(file)
            {
                file.force = true;
            }

            ///占位标签的 id 可能来自相对路径或绝对路径，统一按路径清掉所有占位，
            ///否则 openFile 的“同路径已存在”分支会复用占位文档，界面停在提示层
            const removeIds = [];
            docs.forEach((other, key) =>
            {
                if(other === doc || (file.path && other.path === file.path))
                {
                    removeIds.push(key);
                }
            });

            removeIds.forEach((id) => docs.delete(id));

            groups.forEach((item) =>
            {
                const before = item.openIds.length;
                item.openIds = item.openIds.filter((id) => removeIds.indexOf(id) < 0);

                if(removeIds.indexOf(item.activeId) >= 0)
                {
                    item.activeId = null;
                    item.editor.setModel(null);
                    showImage(item, null);
                    showBinary(item, null);
                }

                if(before !== item.openIds.length)
                {
                    renderTabs(item);
                }
            });

            openFile(file, targetGroup ? targetGroup.id : undefined);
        }
        catch(error)
        {
            if(targetGroup)
            {
                targetGroup.binaryDetail.textContent = error && error.message
                    ? error.message
                    : '无法以文本方式打开该文件';
            }
        }
        finally
        {
            binaryOpening = false;
        }
    }

    ///菜单/快捷键“打开”：由宿主弹系统文件对话框
    async function open(groupId)
    {
        const result = await hostApi.openDialog();
        if(! result || result.cancel)
        {
            return null;
        }

        return openFile(result, groupId);
    }

    ///最近文件：按绝对路径打开，可跨工程
    async function openPath(absPath, groupId)
    {
        const result = await hostApi.openPath(absPath);
        return openFile(result, groupId);
    }

    ///工程文件树点击：按相对路径向宿主请求文件内容（图片走预览接口）
    async function openByRelPath(relPath, groupId)
    {
        if(imageMime(relPath))
        {
            const result = await hostApi.readImage(relPath);
            return openFile(Object.assign({}, result, { image: true }), groupId);
        }

        try
        {
            const result = await hostApi.read(relPath);
            return openFile(result, groupId);
        }
        catch(error)
        {
            ///二进制文件后端会拒绝读取：仍然建一个标签，只显示提示信息
            const message = String(error && error.message ? error.message : error);
            if(message.indexOf('二进制') >= 0 || /binary/i.test(message))
            {
                return openFile({ path: relPath, binary: true, message }, groupId);
            }

            throw error;
        }
    }

    async function save(groupId)
    {
        const doc = activeDoc(groupId);
        if(! doc || ! doc.model)
        {
            return null;
        }

        ///未命名文档保存等同另存为
        if(! doc.path)
        {
            return saveAs(groupId);
        }

        ///保存前先把最新内容同步给语言服务，避免 didSave 早于 didChange
        flushLspChange(doc);

        const result = await hostApi.save({
            path: doc.path,
            content: doc.model.getValue(),
            encoding: doc.encoding,
            eol: doc.eol,
        });

        rekey(doc, result.path || doc.path);
        doc.mtime = Number(result.mtime) || doc.mtime;
        markSaved(doc);

        if(lsp)
        {
            lsp.saveDocument(doc.model);
        }

        return result;
    }

    async function saveAs(groupId)
    {
        const doc = activeDoc(groupId);
        if(! doc || ! doc.model)
        {
            return null;
        }

        flushLspChange(doc);

        const result = await hostApi.saveAs({
            suggestedName: doc.path ? baseName(doc.path) : defaultFileName(doc.model.getLanguageId()),
            content: doc.model.getValue(),
            encoding: doc.encoding,
            eol: doc.eol,
        });

        if(! result || result.cancel)
        {
            return null;
        }

        rekey(doc, result.path);
        doc.mtime = Number(result.mtime) || doc.mtime;
        markSaved(doc);

        if(lsp)
        {
            lsp.saveDocument(doc.model);
        }

        return result;
    }

    function isOpenElsewhere(docId, exceptGroupId)
    {
        return groups.some((group) => group.id !== exceptGroupId && group.openIds.indexOf(docId) >= 0);
    }

    ///从单个编辑组移除标签；若移走的是活动标签，按邻近规则切换
    ///collapse=false 时组被关空也不解散：批量关闭由调用方在结束后统一收拢分窗
    function removeFromGroup(group, id, collapse = true)
    {
        const index = group.openIds.indexOf(id);
        if(index < 0)
        {
            return;
        }

        group.openIds.splice(index, 1);

        if(group.activeId === id)
        {
            group.activeId = null;
            group.editor.setModel(null);
            showImage(group, null);
            showBinary(group, null);

            const nextId = group.openIds[index] || group.openIds[index - 1];
            if(nextId)
            {
                activate(nextId, group.id);
            }
            else if(collapse)
            {
                handleEmptyGroup(group);
            }
            else
            {
                renderTabs(group);
            }
        }
        else
        {
            renderTabs(group);
        }
    }

    ///解散一个编辑组：分屏时销毁该组，标签并到相邻的编辑组
    function collapseGroup(group)
    {
        if(groups.length < 2)
        {
            return false;
        }

        const target = neighborGroup(group);
        if(! target || target === group)
        {
            return false;
        }

        ///标签并入相邻组后销毁当前组，布局树随之折叠
        group.openIds.forEach((id) =>
        {
            if(target.openIds.indexOf(id) < 0)
            {
                target.openIds.push(id);
            }
        });

        if(group.activeId && docs.has(group.activeId))
        {
            target.activeId = group.activeId;
        }

        if(! target.activeId)
        {
            target.activeId = target.openIds[0] || null;
        }

        target.welcomeDismissed = false;
        removeGroup(group);

        if(target.activeId)
        {
            activate(target.activeId, target.id);
        }
        else
        {
            renderTabs(target);
            updateBreadcrumb(target);
            updateTitle();
            notifyActiveDocChanged();
            notifyStateChanged();
        }

        return true;
    }

    ///组内最后一个标签被关掉：分屏时解散该组，只剩一个组时回到欢迎页
    function handleEmptyGroup(group)
    {
        if(collapseGroup(group))
        {
            return;
        }

        group.activeId = null;
        group.editor.setModel(null);
        showImage(group, null);
        showBinary(group, null);
        ///回到空态时重新显示欢迎标签
        group.welcomeDismissed = false;
        group.welcomeActive = false;
        renderTabs(group);
        updateBreadcrumb(group);
        updateTitle();
        notifyActiveDocChanged();
        notifyStateChanged();
    }

    ///关闭标签：脏文档先确认，关掉最后一个时自动补一个空白标签
    ///同一文档在多个组打开时，只在最后一个组关闭时销毁模型
    ///返回是否真的执行了关闭：标签不存在或用户取消确认时为 false
    async function close(id, groupId, options = {})
    {
        const collapse = options.collapse !== false;
        ///显式指定了编辑组时不再回退到活动组：组可能已在关闭过程中被合并掉
        const group = groupId ? groupById(groupId) : activeGroup();
        const doc = docs.get(id);
        if(! group || ! doc)
        {
            return false;
        }

        const lastOccurrence = ! isOpenElsewhere(id, group.id);

        if(doc.dirty && lastOccurrence)
        {
            const confirmed = await confirmAction({
                title: '未保存',
                message: `“${doc.name}”尚未保存，确定关闭？`,
            });

            if(! confirmed)
            {
                return false;
            }
        }

        removeFromGroup(group, id, collapse);

        ///源文件关闭时连带关闭它在所有编辑组里的预览标签
        if(lastOccurrence)
        {
            const previewId = `preview:${id}`;
            if(docs.has(previewId))
            {
                const preview = docs.get(previewId);
                groups.slice().forEach((item) =>
                {
                    if(item.openIds.indexOf(previewId) >= 0)
                    {
                        removeFromGroup(item, previewId, collapse);
                    }
                });
                docs.delete(previewId);
                if(preview.subscription)
                {
                    preview.subscription.dispose();
                }
            }

            if(doc.lspTimer)
            {
                clearTimeout(doc.lspTimer);
                doc.lspTimer = null;
            }

            if(lsp && doc.model)
            {
                lsp.closeDocument(doc.model);
            }

            if(doc.subscription)
            {
                doc.subscription.dispose();
            }

            if(doc.model)
            {
                doc.model.dispose();
            }

            docs.delete(id);
        }

        renderTabs(group);
        notifyActiveDocChanged();
        notifyStateChanged();
        return true;
    }

    ///关闭除指定标签外的其它标签
    async function closeOthers(id, groupId)
    {
        const group = groupById(groupId) || activeGroup();
        if(! group)
        {
            return;
        }

        for(const docId of group.openIds.slice())
        {
            ///目标组可能在关闭过程中被合并掉，避免误关到其它组的同名标签
            if(groups.indexOf(group) < 0)
            {
                return;
            }

            if(docId !== id)
            {
                await close(docId, group.id);
            }
        }
    }

    ///批量关闭结束：收拢空分窗，必要时把剩余标签并回相邻组
    function finishBatchClose()
    {
        ///恢复工作区期间不收拢，避免与恢复过程互相干扰
        if(restoring)
        {
            return;
        }

        let collapsed = true;
        while(collapsed && groups.length > 1)
        {
            collapsed = false;

            for(const group of groups.slice())
            {
                if(group.openIds.length === 0)
                {
                    handleEmptyGroup(group);
                    collapsed = true;
                    break;
                }
            }
        }

        const main = groups[0];
        if(main && main.openIds.length === 0)
        {
            handleEmptyGroup(main);
        }
    }

    ///关闭全部标签：指定分组时只关该组；未指定（如关闭目录）时关闭所有分窗
    async function closeAll(groupId)
    {
        if(groupId)
        {
            const group = groupById(groupId);
            if(! group)
            {
                return;
            }

            for(const docId of group.openIds.slice())
            {
                if(groups.indexOf(group) < 0)
                {
                    return;
                }

                if(docs.has(docId))
                {
                    await close(docId, group.id);
                }
            }

            return;
        }

        ///按文档 id 收集目标：同一文档可能同时打开在多个分窗
        const ids = new Set();
        groups.forEach((group) =>
        {
            group.openIds.forEach((id) => ids.add(id));
        });

        for(const id of ids)
        {
            ///关到所有分窗都不再持有该文档为止：批量期间禁用分组合并，
            ///每次成功关闭都会真实减少一处持有，不会被合并回来的标签干扰
            while(groups.some((group) => group.openIds.indexOf(id) >= 0))
            {
                const holder = groups.find((group) => group.openIds.indexOf(id) >= 0);
                const closed = await close(id, holder.id, { collapse: false });

                ///用户取消了脏文档确认：跳过该文档，继续关闭其余文档
                if(! closed)
                {
                    break;
                }
            }
        }

        ///全部关完后统一收拢空分窗并回到欢迎页
        finishBatchClose();
    }

    ///文件被重命名后同步标签：旧路径标签切换到新路径
    function renamePath(oldPath, newPath)
    {
        const doc = oldPath ? docs.get(oldPath) : null;
        if(! doc || ! newPath)
        {
            return;
        }

        const wasActive = isActiveInActiveGroup(doc.id);
        rekey(doc, newPath);
        renderAllTabs();
        updateTitle();

        if(wasActive)
        {
            syncHost(doc);
        }

        notifyStateChanged();
    }

    ///在所有编辑组中关闭指定路径的干净标签
    async function closeByPath(path)
    {
        const doc = path ? docs.get(path) : null;
        if(! doc || doc.dirty)
        {
            return;
        }

        for(const group of groups.slice())
        {
            if(group.openIds.indexOf(doc.id) >= 0)
            {
                await close(doc.id, group.id);
            }
        }
    }

    ///外部修改已打开文件：干净文档静默重载，脏文档先确认；mtime 为 0 表示文件已不存在
    async function handleExternalChange(event)
    {
        const path = event && event.path;
        if(! path)
        {
            return;
        }

        const doc = docs.get(path);
        if(! doc)
        {
            return;
        }

        const mtime = Number(event.mtime) || 0;

        if(mtime === 0)
        {
            await closeByPath(path);
            return;
        }

        ///图片标签没有 Model，外部变更不在这里重载
        if(! doc.model)
        {
            return;
        }

        if(mtime === doc.mtime)
        {
            return;
        }

        if(doc.dirty)
        {
            const reload = await confirmAction({
                title: '文件已被外部修改',
                message: `“${doc.name}”在磁盘上已更新，是否重新加载？未保存的修改将丢失。`,
            });

            ///用户选择保留当前内容，记录新 mtime 以免反复提示
            if(! reload)
            {
                doc.mtime = mtime;
                return;
            }
        }

        const file = await hostApi.readPath(path);

        doc.applying = true;
        doc.model.setValue(file.content || '');
        doc.applying = false;

        ///setValue 被 applying 拦下的变更在这里补发
        if(lsp)
        {
            lsp.changeDocument(doc.model);
        }

        doc.savedVersionId = doc.model.getAlternativeVersionId();
        doc.dirty = false;
        doc.mtime = Number(file.mtime) || mtime;
        doc.encoding = file.encoding || doc.encoding;
        doc.eol = file.eol || doc.eol;

        groups.forEach((group) =>
        {
            if(group.openIds.indexOf(doc.id) >= 0)
            {
                renderTabs(group);
            }
        });
        notifyContentChanged();

        if(isActiveInActiveGroup(doc.id))
        {
            updateTitle();
            hostApi.dirty(false).catch(warn);
            syncHost(doc);
        }
    }

    ///替换前把已打开文档的内容快照交给宿主：宿主只对这些文件回传替换结果，不写盘
    function openFileContents()
    {
        const files = [];
        docs.forEach((doc) =>
        {
            if(doc.path && doc.model)
            {
                files.push({ path: doc.path, content: doc.model.getValue() });
            }
        });
        return files;
    }

    ///把宿主回传的替换结果写回编辑器缓冲区，保持未保存状态（用户 Ctrl+S 才落盘）
    function applyReplaceFiles(files)
    {
        let changed = 0;

        (files || []).forEach((file) =>
        {
            const doc = file && file.path ? docs.get(file.path) : null;
            if(! doc || ! doc.model || typeof file.content !== 'string')
            {
                return;
            }

            if(doc.model.getValue() === file.content)
            {
                return;
            }

            ///整篇替换为一次可撤销编辑；内容变更由 handleContentChanged 计算 dirty
            doc.model.pushEditOperations([], [{
                range: doc.model.getFullModelRange(),
                text: file.content,
            }], () => null);
            ++changed;
        });

        return changed;
    }

    ///------------- 拆分 / 合并 / 标签跨组移动 -------------

    ///创建一个副编辑组（DOM + 编辑器 + 标签栏 + 面包屑）
    function createSecondaryGroup()
    {
        const element = document.createElement('div');
        element.className = 'editor-group';
        element.innerHTML = '<div class="tab-bar-row">'
            + `<button class="tab-list-btn group-back" type="button" aria-label="后退" data-tip="后退 (Alt+←)">${ICON_BACK}</button>`
            + `<button class="tab-list-btn group-forward" type="button" aria-label="前进" data-tip="前进 (Alt+→)">${ICON_FORWARD}</button>`
            + '<div class="tab-bar"></div>'
            + `<button class="tab-list-btn run-btn" type="button" aria-label="运行当前文件 (F5)" data-tip="运行当前文件 (F5)">▶</button>`
            + `<button class="tab-list-btn group-tabs" type="button" aria-label="显示所有编辑器" data-tip="显示所有编辑器">${ICON_ALL_EDITORS}</button>`
            + `<button class="tab-list-btn group-unsplit" type="button" aria-label="关闭分窗" data-tip="关闭分窗">${ICON_CLOSE_SPLIT}</button>`
            + '</div>'
            + '<div class="breadcrumb"></div>'
            + '<div class="editor-body"><div class="editor-main">'
            + '<div class="editor-host"></div>'
            + '<div class="markdown-preview" hidden></div>'
            + '</div></div>';

        const group = setupGroup(element, {
            tabBarEl: element.querySelector('.tab-bar'),
            breadcrumbEl: element.querySelector('.breadcrumb'),
            hostEl: element.querySelector('.editor-host'),
            previewEl: element.querySelector('.markdown-preview'),
        });

        return group;
    }

    ///销毁一个编辑组：不销毁共享的 Monaco Model
    function removeGroup(group)
    {
        const index = groups.indexOf(group);
        if(index < 0)
        {
            return;
        }

        ///先算出消失后应接管的相邻组，再真正移除
        const wasActive = activeGroupId === group.id;
        const fallback = wasActive ? neighborGroup(group) : null;

        groups.splice(index, 1);
        group.disposables.forEach((disposable) => disposable.dispose());
        group.editor.dispose();
        group.element.remove();

        ///布局树同步移除该叶子，孤立的拆分节点自动折叠
        layoutRoot = removeLeaf(layoutRoot, group.id);

        if(wasActive)
        {
            activeGroupId = fallback && groupById(fallback.id)
                ? fallback.id
                : (groups[0] ? groups[0].id : null);
            updateGroupActiveClass();
            const doc = activeDoc();
            if(doc)
            {
                updateTitle();
                syncHost(doc);
            }
        }

        applyLayout();
        notifyActiveDocChanged();
        notifyStateChanged();
    }

    ///拆分编辑器：以当前组为基准新建副组，已拆分时形成嵌套布局
    function splitEditor(direction, docId, sourceGroupId)
    {
        const dir = SPLIT_DIRECTIONS.indexOf(direction) >= 0 ? direction : 'right';
        const source = groupById(sourceGroupId) || activeGroup();
        if(! source)
        {
            return;
        }

        const sourceNode = findLeaf(layoutRoot, source.id);
        if(! sourceNode)
        {
            return;
        }

        const targetId = docId || source.activeId || null;
        const secondary = createSecondaryGroup();
        groups.push(secondary);

        ///方向决定新组在视觉上的位置：left/up 放在源组之前
        const horizontal = dir === 'left' || dir === 'right';
        const before = dir === 'left' || dir === 'up';
        const node = {
            type: 'split',
            direction: horizontal ? 'row' : 'column',
            ratio: 0.5,
            children: before
                ? [leafNode(secondary.id), sourceNode]
                : [sourceNode, leafNode(secondary.id)],
        };
        layoutRoot = replaceLeaf(layoutRoot, sourceNode, node);

        applyLayout();
        updateGroupActiveClass();

        ///拆分时把当前文件复制到新组（两个组显示同一文档，模型共享）
        if(targetId && docs.has(targetId))
        {
            activate(targetId, secondary.id);
        }
        else
        {
            ///没有可复制的文档时副组保持空态并显示欢迎页，并接管焦点
            renderTabs(secondary);
            setActiveGroup(secondary);
        }

        layoutAll();
        notifyStateChanged();
    }

    ///关闭分窗：指定组时只关该组（标签并入相邻组）；未指定时全部并回主组
    function unsplit(groupId)
    {
        if(groups.length < 2)
        {
            return;
        }

        const group = groupById(groupId);
        if(group && group !== primaryGroup())
        {
            collapseGroup(group);
            return;
        }

        const main = primaryGroup();
        groups.filter((item) => item !== main).forEach((secondary) =>
        {
            const secondaryActive = secondary.activeId;

            secondary.openIds.forEach((id) =>
            {
                if(main.openIds.indexOf(id) < 0)
                {
                    main.openIds.push(id);
                }
            });

            if(! main.activeId && secondaryActive)
            {
                main.activeId = secondaryActive;
            }

            removeGroup(secondary);
        });

        const targetId = main.activeId || main.openIds[0];
        if(targetId && docs.has(targetId))
        {
            activate(targetId, main.id);
        }
        else if(main.openIds.length === 0)
        {
            ///合并后主组为空：重置欢迎页状态，避免沿用旧组已关闭的欢迎标签
            handleEmptyGroup(main);
            return;
        }

        renderTabs(main);
        notifyStateChanged();
    }

    ///把标签移动到另一个编辑组（拖拽标签栏时使用）
    ///标签拖拽：同组内按落点重排；跨组则移动，目标已有同一文档时关闭源标签并激活目标标签
    function moveDocToGroup(docId, targetGroupId, beforeId, sourceGroupId)
    {
        const target = groupById(targetGroupId);
        if(! target || ! docs.has(docId))
        {
            return;
        }

        const source = groupById(sourceGroupId) || groupOf(docId);
        if(! source)
        {
            return;
        }

        ///落点换算成插入下标：无效落点追加到末尾
        const indexFor = () =>
        {
            if(! beforeId)
            {
                return target.openIds.length;
            }

            const index = target.openIds.indexOf(beforeId);
            return index >= 0 ? index : target.openIds.length;
        };

        ///同组拖拽：只调整顺序，不切换激活文档
        if(source === target)
        {
            const from = source.openIds.indexOf(docId);
            if(from < 0)
            {
                return;
            }

            let to = indexFor();

            ///从前往后插时下标要减掉自身占位
            if(to > from)
            {
                to -= 1;
            }

            if(to === from)
            {
                return;
            }

            source.openIds.splice(from, 1);
            source.openIds.splice(to, 0, docId);
            renderTabs(source);
            notifyStateChanged();
            return;
        }

        removeFromGroup(source, docId);

        if(target.openIds.indexOf(docId) < 0)
        {
            target.openIds.splice(indexFor(), 0, docId);
        }

        activate(docId, target.id);
        notifyStateChanged();
    }

    function isSplit()
    {
        return groups.length > 1;
    }

    ///------------- 工作区状态 -------------

    ///把布局树转成可持久化的紧凑结构（叶子用编辑组下标代替运行时 id）
    function snapshotLayout(node)
    {
        if(! node)
        {
            return null;
        }

        if(node.type === 'leaf')
        {
            const index = groups.findIndex((group) => group.id === node.groupId);
            return index >= 0 ? { type: 'leaf', index } : null;
        }

        const children = node.children.map((child) => snapshotLayout(child)).filter(Boolean);
        if(children.length === 0)
        {
            return null;
        }

        if(children.length === 1)
        {
            return children[0];
        }

        return {
            type: 'split',
            direction: node.direction === 'column' ? 'column' : 'row',
            ratio: node.ratio,
            children,
        };
    }

    ///旧版宿主只认单方向字段：按根节点方向给个近似值
    function legacySplitDirection()
    {
        if(groups.length < 2 || ! layoutRoot || layoutRoot.type !== 'split')
        {
            return null;
        }

        return layoutRoot.direction === 'column' ? 'down' : 'right';
    }

    ///导出各组标签与光标快照，供工作区记忆保存
    function getState()
    {
        const focused = activeGroup();

        const groupStates = groups.map((group) =>
        {
            const tabs = [];
            let activePath = '';

            group.openIds.forEach((id) =>
            {
                const doc = docs.get(id);
                ///图片标签不参与工作区恢复
                if(! doc || ! doc.path || ! doc.model)
                {
                    return;
                }

                let position = group.cursors.get(id) || null;
                if(group === focused && group.activeId === id)
                {
                    position = group.editor.getPosition() || position;
                }

                tabs.push({
                    path: doc.path,
                    line: position ? position.lineNumber : 1,
                    column: position ? position.column : 1,
                });

                if(group.activeId === id)
                {
                    activePath = doc.path;
                }
            });

            return { tabs, active: activePath };
        });

        const focusedIndex = Math.max(0, groups.indexOf(focused));
        const focusedState = groupStates[focusedIndex] || { tabs: [], active: '' };

        return {
            ///顶层字段沿用旧协议，取活动组，兼容未升级的宿主
            tabs: focusedState.tabs,
            active: focusedState.active,
            groups: groupStates,
            layoutTree: groups.length > 1 ? snapshotLayout(layoutRoot) : null,
            layout: legacySplitDirection(),
            activeGroup: focusedIndex,
        };
    }

    ///恢复单个编辑组的标签
    async function restoreGroup(group, groupState)
    {
        const tabs = (groupState && groupState.tabs) || [];
        const targetRel = (groupState && groupState.active) || '';
        let targetId = null;

        for(const tab of tabs)
        {
            if(! tab || ! tab.relPath)
            {
                continue;
            }

            try
            {
                const file = await hostApi.read(tab.relPath);
                const doc = openFile(file, group.id);
                const line = Number(tab.line) || 1;
                const column = Number(tab.column) || 1;

                if(line > 1 || column > 1)
                {
                    doc.restorePosition = { line, column };
                }

                if(tab.relPath === targetRel)
                {
                    targetId = doc.id;
                }
            }
            catch(error)
            {
                ///单个文件恢复失败不影响其余标签
                warn(error);
            }
        }

        if(targetId)
        {
            activate(targetId, group.id);
        }
    }

    ///恢复完成后清理没有恢复出任何标签的副组
    function pruneRestore()
    {
        groups.slice().forEach((group) =>
        {
            if(group !== primaryGroup() && group.openIds.length === 0)
            {
                removeGroup(group);
            }
        });
    }

    ///把持久化的布局树叶子下标映射成新编辑组 id；无效叶子丢弃
    function remapLayoutTree(node, groupByIdx)
    {
        if(! node)
        {
            return null;
        }

        if(node.type === 'leaf')
        {
            const group = groupByIdx[Number(node.index)];
            return group ? leafNode(group.id) : null;
        }

        const children = (node.children || [])
            .map((child) => remapLayoutTree(child, groupByIdx))
            .filter(Boolean);

        if(children.length === 0)
        {
            return null;
        }

        if(children.length === 1)
        {
            return children[0];
        }

        const ratio = Number(node.ratio);
        return {
            type: 'split',
            direction: node.direction === 'column' ? 'column' : 'row',
            ratio: Number.isFinite(ratio) ? Math.min(0.9, Math.max(0.1, ratio)) : 0.5,
            children,
        };
    }

    ///按布局树创建编辑组并恢复各组的标签，返回下标到编辑组的映射
    async function restoreGroupsFromTree(groupStates, tree)
    {
        const groupByIdx = [primaryGroup()];

        for(let i = 1; i < groupStates.length; ++i)
        {
            const group = createSecondaryGroup();
            groups.push(group);
            groupByIdx.push(group);
        }

        layoutRoot = remapLayoutTree(tree, groupByIdx) || leafNode(groupByIdx[0].id);
        applyLayout();

        for(let i = 0; i < groupStates.length; ++i)
        {
            await restoreGroup(groupByIdx[i], groupStates[i]);
        }

        return groupByIdx;
    }

    ///恢复前回到单组空视图：再次打开同一工程/切换工程时避免分窗与标签叠加
    ///文档模型保留在 docs 中，恢复时同路径会复用，不会丢失未保存内容
    function resetForRestore()
    {
        groups.slice().forEach((group) =>
        {
            if(group !== primaryGroup())
            {
                removeGroup(group);
            }
        });

        const main = primaryGroup();
        if(! main)
        {
            return;
        }

        main.openIds = [];
        main.activeId = null;
        main.editor.setModel(null);
        main.viewStates.clear();
        main.cursors.clear();
        main.backStack.length = 0;
        main.forwardStack.length = 0;
        main.welcomeDismissed = false;
        main.welcomeActive = false;
        showImage(main, null);
        showBinary(main, null);

        layoutRoot = leafNode(main.id);
        activeGroupId = main.id;
        applyLayout();
        updateGroupActiveClass();
        renderTabs(main);
        updateBreadcrumb(main);
        updateTitle();
        notifyActiveDocChanged();
    }

    ///按工作区记忆恢复标签；优先使用布局树，旧数据退回单方向拆分
    async function restoreState(state)
    {
        const groupStates = Array.isArray(state && state.groups) && state.groups.length > 0
            ? state.groups
            : [{ tabs: (state && state.tabs) || [], active: (state && state.active) || '' }];

        const hasTabs = groupStates.some((item) => item && Array.isArray(item.tabs) && item.tabs.length > 0);
        if(!hasTabs)
        {
            return;
        }

        restoring = true;

        try
        {
            ///先清空现有分窗视图，保证恢复结果只由工作区记忆决定
            resetForRestore();

            const tree = state && state.layoutTree && typeof state.layoutTree === 'object'
                ? state.layoutTree
                : null;

            let restoreGroups = groups;

            if(tree && groupStates.length > 1)
            {
                restoreGroups = await restoreGroupsFromTree(groupStates, tree);
            }
            else
            {
                if(groupStates.length > 1 && groups.length < 2)
                {
                    splitEditor(state.layout || 'right', null, primaryGroup().id);
                }

                for(let i = 0; i < groupStates.length && i < groups.length; ++i)
                {
                    await restoreGroup(groups[i], groupStates[i]);
                }
            }

            const index = Math.max(0, Math.min(Number(state.activeGroup) || 0, restoreGroups.length - 1));
            const focus = restoreGroups[index];
            if(focus && focus.activeId)
            {
                activate(focus.activeId, focus.id);
            }

            await pruneRestore();
        }
        finally
        {
            restoring = false;
        }

        notifyStateChanged();
    }

    ///搜索结果跳转：打开文档并定位到指定行列
    function reveal(doc, line, column, keyword, groupId)
    {
        if(! doc)
        {
            return;
        }

        const group = groupById(groupId) || activeGroup();
        if(! group)
        {
            return;
        }

        activate(doc.id, group.id);

        ///图片没有行列可定位
        if(! doc.model || doc.model.isDisposed())
        {
            return;
        }

        const targetLine = Math.max(1, Number(line) || 1);
        const targetColumn = Math.max(1, Number(column) || 1);

        group.editor.setPosition({ lineNumber: targetLine, column: targetColumn });
        group.editor.revealLineInCenter(targetLine);
        group.editor.focus();

        ///命中高亮：标出文件内所有匹配（不只当前跳转的这一处），与 VS Code 行为一致
        if(doc.matchDecorations)
        {
            doc.matchDecorations.clear();
            doc.matchDecorations = null;
        }

        const word = String(keyword || '');
        if(word)
        {
            ///不区分大小写、非正则，和工程搜索的口径一致；限制数量避免超大文件卡顿
            const matches = doc.model.findMatches(word, false, false, false, null, false, 2000);
            if(matches.length > 0)
            {
                doc.matchDecorations = group.editor.createDecorationsCollection(
                    matches.map((match) => ({
                        range: match.range,
                        options: { inlineClassName: 'search-match-mark' },
                    })),
                );
            }
        }
    }

    ///注册状态变化监听（工作区记忆用）
    function onStateChanged(listener)
    {
        stateListener = listener;
    }

    ///注册内容变化监听（Markdown 预览 / 符号面板可同时注册）
    function onDidChangeContent(listener)
    {
        contentListeners.add(listener);
    }

    ///注册活动文件变化监听（Markdown 预览 / 符号面板可同时注册）
    function onDidChangeActiveDoc(listener)
    {
        activeDocListeners.add(listener);
    }

    ///------------- 光标与定义跳转 -------------

    ///光标移动做少量合并，避免高频请求
    const cursorTimers = new Map();

    function handleCursor(group, event)
    {
        const doc = docs.get(group.activeId);
        if(doc)
        {
            group.cursors.set(doc.id, event.position);
        }

        const previous = cursorTimers.get(group.id);
        if(previous)
        {
            clearTimeout(previous);
        }

        cursorTimers.set(group.id, setTimeout(() =>
        {
            cursorTimers.delete(group.id);

            ///图片标签没有 Model，跳过光标同步
            if(! group.editor.getModel())
            {
                return;
            }

            if(group.id === activeGroupId)
            {
                hostApi.cursor(event.position.lineNumber, event.position.column).catch(() =>
                {
                    ///光标同步失败不影响编辑
                });
            }

            notifyStateChanged();
        }, 40));
    }

    ///F12 / Ctrl+点击：向 LSP 请求定义，目标文件未打开时由宿主读取后打开
    async function goToDefinition(groupId)
    {
        const group = groupById(groupId) || activeGroup();
        const doc = activeDoc(group && group.id);
        const position = group ? group.editor.getPosition() : null;
        if(! group || ! doc || ! doc.model || ! lsp || ! position)
        {
            return;
        }

        flushLspChange(doc);

        const location = await lsp.definition(doc.model, position);
        if(! location || ! location.uri)
        {
            console.info('[lua] 当前位置没有可跳转的定义');
            return;
        }

        const uri = monaco.Uri.parse(location.uri);
        const targetUri = uri.toString();

        let target = null;
        docs.forEach((other) =>
        {
            if(! target && other.model && ! other.model.isDisposed()
                && other.model.uri.toString() === targetUri)
            {
                target = other;
            }
        });

        if(! target)
        {
            const path = uri.scheme === 'file' ? uri.fsPath : '';
            if(! path)
            {
                warn(`无法打开定义所在位置：${location.uri}`);
                return;
            }

            try
            {
                target = openFile(await hostApi.readPath(path), group.id);
            }
            catch(error)
            {
                warn(error);
                return;
            }
        }

        const start = (location.range && location.range.start) || {};
        const targetLine = (Number(start.line) || 0) + 1;
        const targetColumn = (Number(start.character) || 0) + 1;

        ///跳转前先记录来源位置，供本窗 Alt+← 返回；新跳转会清空本窗前进栈
        if(doc.id !== target.id || position.lineNumber !== targetLine || position.column !== targetColumn)
        {
            group.backStack.push({ id: doc.id, line: position.lineNumber, column: position.column });
            group.forwardStack.length = 0;
            updateHistoryButtons(group);
        }

        ///跳转本身已显式入栈，抑制 reveal 激活时的自动记录
        suppressHistory = true;
        try
        {
            reveal(target, targetLine, targetColumn, undefined, group.id);
        }
        finally
        {
            suppressHistory = false;
        }
    }

    ///------------- 导航历史：每个分窗独立一栈，Alt+←/→ 在本窗跳转记录间移动 -------------

    ///程序化导航（跳转/后退/前进）期间抑制 activate 自动入栈，避免重复记录
    let suppressHistory = false;

    ///按本分窗的导航栈刷新标签行后退/前进按钮的可用状态
    function updateHistoryButtons(group)
    {
        const backBtn = group.element.querySelector('.group-back');
        const forwardBtn = group.element.querySelector('.group-forward');
        if(backBtn)
        {
            backBtn.disabled = group.backStack.length === 0;
        }
        if(forwardBtn)
        {
            forwardBtn.disabled = group.forwardStack.length === 0;
        }
    }

    function canGoBack(groupId)
    {
        const group = groupById(groupId) || activeGroup();
        return !! group && group.backStack.length > 0;
    }

    function canGoForward(groupId)
    {
        const group = groupById(groupId) || activeGroup();
        return !! group && group.forwardStack.length > 0;
    }

    function currentLocation(groupId)
    {
        const group = groupById(groupId) || activeGroup();
        const doc = activeDoc(group && group.id);
        const position = group ? group.editor.getPosition() : null;
        if(! group || ! doc || ! doc.model || ! position)
        {
            return null;
        }

        return { id: doc.id, line: position.lineNumber, column: position.column };
    }

    ///后退：在本分窗的导航栈里回到上一次跳转前的位置
    function goBack(groupId)
    {
        const group = groupById(groupId) || activeGroup();
        if(! group)
        {
            return;
        }

        while(group.backStack.length > 0)
        {
            const entry = group.backStack.pop();

            ///目标标签已被关闭时丢弃该记录，继续往前找
            if(! docs.has(entry.id))
            {
                continue;
            }

            const current = currentLocation(group.id);
            if(current)
            {
                group.forwardStack.push(current);
            }

            updateHistoryButtons(group);
            notifyStateChanged();

            ///后退/前进自身不再触发 activate 入栈
            suppressHistory = true;
            try
            {
                reveal(docs.get(entry.id), entry.line, entry.column, undefined, group.id);
            }
            finally
            {
                suppressHistory = false;
            }
            return;
        }
    }

    ///前进：回到本分窗后退前的位置
    function goForward(groupId)
    {
        const group = groupById(groupId) || activeGroup();
        if(! group)
        {
            return;
        }

        while(group.forwardStack.length > 0)
        {
            const entry = group.forwardStack.pop();

            if(! docs.has(entry.id))
            {
                continue;
            }

            const current = currentLocation(group.id);
            if(current)
            {
                group.backStack.push(current);
            }

            updateHistoryButtons(group);
            notifyStateChanged();

            ///后退/前进自身不再触发 activate 入栈
            suppressHistory = true;
            try
            {
                reveal(docs.get(entry.id), entry.line, entry.column, undefined, group.id);
            }
            finally
            {
                suppressHistory = false;
            }
            return;
        }
    }

    ///Shift+Alt+F：请求 LSP 格式化并直接应用到当前模型
    async function formatDocument(groupId)
    {
        const group = groupById(groupId) || activeGroup();
        const doc = activeDoc(group && group.id);
        if(! group || ! doc || ! doc.model || ! lsp || doc.model.isDisposed())
        {
            return;
        }

        flushLspChange(doc);

        const options = doc.model.getOptions();
        const edits = await lsp.formatting(doc.model, {
            tabSize: options.tabSize,
            insertSpaces: options.insertSpaces,
        });

        if(! Array.isArray(edits) || edits.length === 0)
        {
            console.info('[lua] 格式化没有产生修改');
            return;
        }

        group.editor.pushUndoStop();
        group.editor.executeEdits('lua.format', edits.map((edit) => ({
            range: lsp.toMonacoRange(edit.range),
            text: edit.newText || '',
        })));
        group.editor.pushUndoStop();
    }

    ///F2：调用 Monaco 原生重命名；Lua 的编辑范围由 LSP 计算，可跨文件替换
    async function renameSymbol(groupId)
    {
        const group = groupById(groupId) || activeGroup();
        if(! group)
        {
            return;
        }

        const action = group.editor.getAction('editor.action.rename');
        if(! action)
        {
            warn('当前文件不支持重命名');
            return;
        }

        await action.run();
    }

    ///------------- 编辑器动作 -------------

    ///编辑器动作集中在一张表里，便于查看与扩展；每个编辑组都注册一份
    const actions = [
        {
            id: 'editor.open',
            label: '打开',
            keybindings: [monaco.KeyMod.CtrlCmd | monaco.KeyCode.KeyO],
            run: (group) => open(group ? group.id : undefined),
        },
        {
            id: 'editor.save',
            label: '保存',
            keybindings: [monaco.KeyMod.CtrlCmd | monaco.KeyCode.KeyS],
            run: (group) => save(group ? group.id : undefined),
        },
        {
            id: 'editor.saveAs',
            label: '另存为',
            keybindings: [monaco.KeyMod.CtrlCmd | monaco.KeyMod.Shift | monaco.KeyCode.KeyS],
            run: (group) => saveAs(group ? group.id : undefined),
        },
        {
            id: 'editor.close',
            label: '关闭标签',
            keybindings: [monaco.KeyMod.CtrlCmd | monaco.KeyCode.KeyW],
            run: (group) => close(group ? group.activeId : null, group ? group.id : undefined),
        },
        {
            id: 'editor.goToDefinition',
            label: '转到定义',
            keybindings: [monaco.KeyCode.F12],
            run: (group) => goToDefinition(group ? group.id : undefined),
        },
        {
            id: 'editor.renameSymbol',
            label: '重命名符号',
            keybindings: [monaco.KeyCode.F2],
            run: (group) => renameSymbol(group ? group.id : undefined),
        },
        {
            id: 'lua.reloadApi',
            label: '重载 Lua API 存根',
            run: () => request('lsp.reloadApi'),
        },
        {
            id: 'editor.goBack',
            label: '后退',
            keybindings: [monaco.KeyMod.Alt | monaco.KeyCode.LeftArrow],
            run: (group) => goBack(group ? group.id : undefined),
        },
        {
            id: 'editor.goForward',
            label: '前进',
            keybindings: [monaco.KeyMod.Alt | monaco.KeyCode.RightArrow],
            run: (group) => goForward(group ? group.id : undefined),
        },
        {
            id: 'editor.formatDocument',
            label: '格式化文档',
            keybindings: [monaco.KeyMod.Shift | monaco.KeyMod.Alt | monaco.KeyCode.KeyF],
            run: (group) => formatDocument(group ? group.id : undefined),
        },
        {
            id: 'editor.splitLeft',
            label: '在左侧拆分编辑器',
            contextMenuGroupId: '9_split',
            contextMenuOrder: 1,
            run: (group) => splitEditor('left', group ? group.activeId : null, group ? group.id : undefined),
        },
        {
            id: 'editor.splitRight',
            label: '在右侧拆分编辑器',
            contextMenuGroupId: '9_split',
            contextMenuOrder: 2,
            run: (group) => splitEditor('right', group ? group.activeId : null, group ? group.id : undefined),
        },
        {
            id: 'editor.splitUp',
            label: '在上方拆分编辑器',
            contextMenuGroupId: '9_split',
            contextMenuOrder: 3,
            run: (group) => splitEditor('up', group ? group.activeId : null, group ? group.id : undefined),
        },
        {
            id: 'editor.splitDown',
            label: '在下方拆分编辑器',
            contextMenuGroupId: '9_split',
            contextMenuOrder: 4,
            run: (group) => splitEditor('down', group ? group.activeId : null, group ? group.id : undefined),
        },
    ];

    function registerActions(group)
    {
        actions.forEach(({ id, label, keybindings, contextMenuGroupId, contextMenuOrder, run }) =>
        {
            group.disposables.push(group.editor.addAction({
                id,
                label,
                keybindings,
                contextMenuGroupId,
                contextMenuOrder,
                run: () =>
                {
                    try
                    {
                        const result = run(group);
                        if(result && typeof result.catch === 'function')
                        {
                            result.catch(warn);
                        }
                    }
                    catch(error)
                    {
                        warn(error);
                    }
                },
            }));
        });
    }

    ///Ctrl+点击跳转定义：按下只记录位置，等松开再跳转
    ///如果在 mousedown 时就切模型，鼠标还没松开，后续抬起会被当成拖拽选中一大段文本
    function wireCtrlClick(group)
    {
        let ctrlClick = null;

        group.disposables.push(group.editor.onMouseDown((event) =>
        {
            if(! (event.event.ctrlKey || event.event.metaKey) || ! event.target.position)
            {
                ctrlClick = null;
                return;
            }

            ctrlClick = event.target.position;
            event.event.preventDefault();
        }));

        group.disposables.push(group.editor.onMouseUp((event) =>
        {
            const pending = ctrlClick;
            ctrlClick = null;

            ///拖动过（松开位置和按下位置不同）视为普通选择，不跳转
            const position = event.target.position;
            if(! pending || ! position
                || position.lineNumber !== pending.lineNumber
                || position.column !== pending.column)
            {
                return;
            }

            group.editor.setPosition(position);
            goToDefinition(group.id).catch(warn);
        }));
    }

    ///------------- 编辑组装配 -------------

    ///创建一个编辑组记录：独立编辑器 + 独立标签栏/面包屑/预览层
    function setupGroup(element, refs)
    {
        const group = {
            id: `group-${++groupSeq}`,
            element,
            hostEl: refs.hostEl,
            previewEl: refs.previewEl || null,
            openIds: [],
            activeId: null,
            ///欢迎标签是否被手动关闭（关闭后空组不再显示欢迎页）
            welcomeDismissed: false,
            ///欢迎页是否以覆盖层显示在有标签的组上（帮助菜单入口）
            welcomeActive: false,
            viewStates: new Map(),
            cursors: new Map(),
            disposables: [],
            ///导航历史：每个分窗独立维护，Alt+←/→ 只在本窗内移动
            backStack: [],
            forwardStack: [],
        };

        element.classList.add('editor-group');
        element.dataset.groupId = group.id;
        group.editor = createMonacoEditor(monaco, refs.hostEl);
        attachViews(group);

        ///组内任意位置按下即成为活动组：空组只有欢迎页、没有编辑器焦点，
        ///否则先把焦点放到右侧分屏后点击工程树文件，仍会打开在之前的组
        element.addEventListener('mousedown', () => setActiveGroup(group));

        ///跨分窗拖放：把标签拖到本组编辑区（标签栏之外）即移动到本组
        ///用捕获阶段拦截，避免 Monaco 把拖拽数据当文本插入编辑器
        element.addEventListener('dragover', (event) =>
        {
            ///外部文件拖入：整组高亮，drop 时在本组打开
            if(isExternalFileDrag(event))
            {
                event.preventDefault();
                event.stopPropagation();
                if(event.dataTransfer)
                {
                    event.dataTransfer.dropEffect = 'copy';
                }

                clearExternalDropHighlight();
                element.classList.add('drop-target');
                return;
            }

            const source = getTabDragSource();
            if(! source || (event.target.closest && event.target.closest('.tab-bar')))
            {
                ///外部拖入或落在标签栏：交给原处理逻辑，并收起编辑区高亮
                element.classList.remove('drop-target');
                return;
            }

            event.preventDefault();
            event.stopPropagation();
            if(event.dataTransfer)
            {
                event.dataTransfer.dropEffect = 'move';
            }

            ///拖回本组编辑区无变化，不给落点提示
            if(source.groupId === group.id)
            {
                element.classList.remove('drop-target');
                return;
            }

            ///按悬浮位置高亮整组编辑区
            element.classList.add('drop-target');
        }, true);

        ///离开本组编辑区（移到别组或窗口外）时收起高亮
        element.addEventListener('dragleave', (event) =>
        {
            if(! element.contains(event.relatedTarget))
            {
                element.classList.remove('drop-target');
            }
        }, true);

        element.addEventListener('drop', (event) =>
        {
            ///外部文件拖入编辑区：在本组逐个打开
            if(isExternalFileDrag(event))
            {
                event.preventDefault();
                event.stopPropagation();

                const paths = getExternalDragPaths();
                resetExternalDrag();

                if(paths.length > 0)
                {
                    paths.reduce(
                        (pending, path) => pending.then(() => openPath(path, group.id).catch(warn)),
                        Promise.resolve());
                }
                return;
            }

            const source = getTabDragSource();
            if(! source || (event.target.closest && event.target.closest('.tab-bar')))
            {
                return;
            }

            event.preventDefault();
            event.stopPropagation();
            element.classList.remove('drop-target');

            ///拖回本组编辑区不做处理，避免标签被甩到末尾
            if(source.groupId === group.id)
            {
                return;
            }

            moveDocToGroup(source.docId, group.id, '', source.groupId);
        }, true);

        group.tabBar = createTabBar(refs.tabBarEl, {
            groupId: group.id,
            resolvePath: resolveTabPath,
            onActivate: (id) =>
            {
                if(id === WELCOME_TAB_ID)
                {
                    focusWelcome(group);
                    return;
                }

                activate(id, group.id);
            },
            onClose: (id) =>
            {
                if(id === WELCOME_TAB_ID)
                {
                    dismissWelcome(group);
                    return;
                }

                close(id, group.id).catch(warn);
            },
            onCloseOthers: (id) => closeOthers(id, group.id).catch(warn),
            onCloseAll: () => closeAll(group.id).catch(warn),
            onSplit: (direction, id) => splitEditor(direction, id, group.id),
            onMoveTab: (id, targetGroupId, beforeId, sourceGroupId) =>
                moveDocToGroup(id, targetGroupId, beforeId, sourceGroupId),
        });

        group.breadcrumb = createBreadcrumb(refs.breadcrumbEl, {
            onOpenFile: (relPath) => openByRelPath(relPath, group.id).catch(warn),
        });
        group.breadcrumb.setProject(projectRoot);

        ///每个分窗都有自己的标签行按钮：后退/前进作用于本组
        const backBtn = element.querySelector('.group-back');
        if(backBtn)
        {
            backBtn.addEventListener('click', () => goBack(group.id));
        }

        const forwardBtn = element.querySelector('.group-forward');
        if(forwardBtn)
        {
            forwardBtn.addEventListener('click', () => goForward(group.id));
        }

        ///初始无历史记录：两个按钮均置灰
        updateHistoryButtons(group);

        ///显示所有编辑器：列出本组已打开的标签，选中后在本组激活
        const tabsBtn = element.querySelector('.group-tabs');
        if(tabsBtn)
        {
            const picker = createEditorsPicker(tabsBtn, {
                getState: () => listTabs(group.id),
                onSelect: (id) => activate(id, group.id),
            });
            group.disposables.push({ dispose: picker.destroy });
        }

        ///关闭分窗：每个组只关闭自己所在的分窗
        const unsplitBtn = element.querySelector('.group-unsplit');
        if(unsplitBtn)
        {
            unsplitBtn.addEventListener('click', () => unsplit(group.id));
        }

        ///编辑器获得焦点即视为该组成为活动组
        group.disposables.push(group.editor.onDidFocusEditorText(() =>
        {
            const previous = activeGroupId;
            setActiveGroup(group);

            if(previous !== group.id)
            {
                const doc = docs.get(group.activeId);
                if(doc)
                {
                    updateTitle();
                    syncHost(doc);
                }
                updateBreadcrumb(group);
            }
        }));

        group.disposables.push(group.editor.onDidChangeCursorPosition((event) => handleCursor(group, event)));

        registerActions(group);
        wireCtrlClick(group);

        return group;
    }

    ///------------- 对外接口 -------------

    ///导出当前活动文档快照（供 Markdown 预览等旁路视图使用）
    function getActiveDocument(groupId)
    {
        const group = groupById(groupId) || activeGroup();
        const doc = group ? docs.get(group.activeId) : null;
        if(! doc)
        {
            return null;
        }

        ///预览标签本身没有模型，内容取自被预览的源文档
        if(doc.kind === 'preview')
        {
            const source = docs.get(doc.sourceId);
            if(! source || ! source.model || source.model.isDisposed())
            {
                return null;
            }

            return {
                id: doc.id,
                name: doc.name,
                path: doc.path,
                kind: 'preview',
                content: source.model.getValue(),
            };
        }

        if(! doc.model || doc.model.isDisposed())
        {
            return null;
        }

        return {
            id: doc.id,
            name: doc.name,
            path: doc.path,
            kind: doc.kind,
            content: doc.model.getValue(),
        };
    }

    ///Markdown 预览标签：与源文件各自独立标签，不创建模型
    function createPreviewDoc(source)
    {
        const doc = {
            id: `preview:${source.id}`,
            path: source.path,
            name: `${baseName(source.path)} (预览)`,
            kind: 'preview',
            sourceId: source.id,
            encoding: source.encoding,
            eol: source.eol,
            mtime: source.mtime,
            model: null,
            savedVersionId: 0,
            dirty: false,
            applying: false,
            subscription: null,
        };

        docs.set(doc.id, doc);
        return doc;
    }

    ///打开（或切回）当前 Markdown 文件的预览标签；非 Markdown 返回 false
    function openPreview(groupId)
    {
        const group = groupById(groupId) || activeGroup();
        const doc = activeDoc(group && group.id);
        if(! group || ! doc)
        {
            return false;
        }

        ///已在预览标签上：切回源文件，形成开关
        if(doc.kind === 'preview')
        {
            if(docs.has(doc.sourceId))
            {
                activate(doc.sourceId, group.id);
            }
            return true;
        }

        if(doc.kind !== 'text' || ! /\.(md|markdown)$/i.test(doc.path || doc.name))
        {
            return false;
        }

        const id = `preview:${doc.id}`;
        if(! docs.has(id))
        {
            createPreviewDoc(doc);
        }

        activate(id, group.id);
        return true;
    }

    ///标签展示信息（含图片/二进制提示标签），供编辑器切换器使用
    ///始终列出所有已打开的文档；传入 groupId 时 active 取该组，选中后在该组激活
    function listTabs(groupId)
    {
        const tabs = [];
        docs.forEach((doc) =>
        {
            tabs.push({
                id: doc.id,
                name: doc.name,
                path: doc.path,
                dirty: doc.dirty,
            });
        });

        const group = groupId ? groupById(groupId) : null;
        if(group)
        {
            return { tabs, active: group.activeId };
        }

        const current = activeGroup();
        return { tabs, active: current ? current.activeId : null };
    }

    ///上一个/下一个编辑器：在活动组的标签顺序里循环切换
    function stepTab(step)
    {
        const group = activeGroup();
        const ids = group ? group.openIds.slice() : [];
        if(ids.length < 2)
        {
            return;
        }

        const index = ids.indexOf(group.activeId);
        const next = ids[(index + step + ids.length) % ids.length];
        activate(next, group.id);
    }

    ///把工程根同步给所有编辑组的面包屑
    function setProject(root)
    {
        projectRoot = root || '';
        groups.forEach((group) =>
        {
            group.breadcrumb.setProject(projectRoot);
            updateBreadcrumb(group);
        });
    }

    ///供 Markdown 预览遍历各编辑组的预览容器
    function listGroups()
    {
        return groups.map((group) => ({
            id: group.id,
            isActive: group.id === activeGroupId,
            previewEl: group.previewEl,
        }));
    }

    function layout()
    {
        layoutAll();
    }

    function focusActive()
    {
        const group = activeGroup();
        if(group)
        {
            group.editor.focus();
        }
    }

    ///启动时建立主编辑组，空工作区显示欢迎页
    if(primaryRefs)
    {
        const primary = setupGroup(primaryRefs.element, {
            tabBarEl: primaryRefs.tabBarEl,
            breadcrumbEl: primaryRefs.breadcrumbEl,
            hostEl: primaryRefs.hostEl,
            previewEl: primaryRefs.previewEl,
        });
        groups.push(primary);
        activeGroupId = primary.id;
        updateGroupActiveClass();
        applyLayout();
        renderTabs(primary);
        updateTitle();
    }

    return {
        ///兼容旧调用：活动组的 Monaco 编辑器
        get editor()
        {
            const group = activeGroup();
            return group ? group.editor : null;
        },
        setLsp,
        setProject,
        open,
        openByRelPath,
        openPath,
        openPreview,
        save,
        saveAs,
        applyFile: openFile,
        activate,
        close,
        closeOthers,
        closeAll,
        renamePath,
        closeByPath,
        handleExternalChange,
        openFileContents,
        applyReplaceFiles,
        getState,
        getActiveDocument,
        listTabs,
        goBack,
        goForward,
        canGoBack,
        canGoForward,
        prevTab: () => stepTab(-1),
        nextTab: () => stepTab(1),
        restoreState,
        reveal,
        onStateChanged,
        onDidChangeContent,
        onDidChangeActiveDoc,
        splitEditor,
        unsplit,
        moveDocToGroup,
        isSplit,
        listGroups,
        layout,
        focus: focusActive,
        getActiveEditor: () => (activeGroup() ? activeGroup().editor : null),
        getSupportedActions: () => (activeGroup() ? activeGroup().editor.getSupportedActions() : []),
        showWelcome,
    };
}
