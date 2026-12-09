///右侧符号面板：常驻展示当前编辑器的 Lua 符号，点击跳转；可在视图菜单开关

const STORAGE_KEY = 'monacoedit.symbols';
///面板宽度：本地记忆 + 拖拽范围
const WIDTH_KEY = 'monacoedit.symbols.width';
const MIN_WIDTH = 180;
const MAX_WIDTH = 420;
///逐步加载：每帧最多插入的行数，避免一次性建大量 DOM 阻塞界面
const BATCH_SIZE = 200;

function kindText(kind)
{
    switch(kind)
    {
    case 2:
        return 'M';
    case 5:
        return 'C';
    case 6:
        return 'm';
    case 8:
        return 'f';
    case 12:
        return 'F';
    default:
        return 'v';
    }
}

function kindClass(kind)
{
    switch(kind)
    {
    case 2:
        return 'kind-module';
    case 5:
        return 'kind-class';
    case 6:
        return 'kind-method';
    case 8:
        return 'kind-field';
    case 12:
        return 'kind-function';
    default:
        return 'kind-variable';
    }
}

export function createSymbolPanel(container, options)
{
    ///符号面板跟随活动编辑组，取编辑器时实时查询
    const getEditor = options.getEditor || (() => null);

    const header = document.createElement('div');
    header.className = 'symbol-panel-header';

    const title = document.createElement('span');
    title.className = 'symbol-panel-title';
    title.textContent = '符号';

    const count = document.createElement('span');
    count.className = 'symbol-panel-count';

    const closeButton = document.createElement('button');
    closeButton.type = 'button';
    closeButton.className = 'symbol-panel-close';
    closeButton.title = '关闭符号面板';
    closeButton.textContent = '×';
    closeButton.addEventListener('click', () =>
    {
        if(options.onClose)
        {
            options.onClose();
        }
    });

    header.append(title, count, closeButton);

    ///检索框：按名称过滤符号，Esc 清空
    const search = document.createElement('input');
    search.type = 'search';
    search.className = 'symbol-search';
    search.placeholder = '搜索符号';
    search.spellcheck = false;
    search.setAttribute('aria-label', '搜索符号');

    search.addEventListener('input', () =>
    {
        query = search.value;

        if(searchTimer)
        {
            clearTimeout(searchTimer);
        }

        searchTimer = setTimeout(() =>
        {
            searchTimer = null;
            draw();
        }, 120);
    });

    search.addEventListener('keydown', (event) =>
    {
        if(event.key !== 'Escape')
        {
            return;
        }

        event.preventDefault();
        search.value = '';
        query = '';

        if(searchTimer)
        {
            clearTimeout(searchTimer);
            searchTimer = null;
        }

        draw();
    });

    const list = document.createElement('div');
    list.className = 'symbol-list';

    container.append(header, search, list);

    ///左缘拖拽条：左右拖动调整面板宽度，宽度本地记忆
    const resizer = document.createElement('div');
    resizer.className = 'symbol-resizer';
    resizer.title = '拖动调整宽度';
    container.appendChild(resizer);

    const savedWidth = Number(localStorage.getItem(WIDTH_KEY));
    if(Number.isFinite(savedWidth) && savedWidth >= MIN_WIDTH && savedWidth <= MAX_WIDTH)
    {
        container.style.width = `${savedWidth}px`;
    }

    resizer.addEventListener('pointerdown', (event) =>
    {
        if(event.button !== 0)
        {
            return;
        }

        event.preventDefault();
        resizer.setPointerCapture(event.pointerId);
        document.body.classList.add('symbol-resizing');

        ///面板贴右边缘：以面板右边界为基准换算宽度
        const right = container.getBoundingClientRect().right;

        const onMove = (moveEvent) =>
        {
            const width = Math.min(MAX_WIDTH, Math.max(MIN_WIDTH, right - moveEvent.clientX));
            container.style.width = `${width}px`;
        };

        const onEnd = () =>
        {
            document.body.classList.remove('symbol-resizing');
            localStorage.setItem(WIDTH_KEY,
                                 String(Math.round(container.getBoundingClientRect().width)));

            resizer.removeEventListener('pointermove', onMove);
            resizer.removeEventListener('pointerup', onEnd);
            resizer.removeEventListener('pointercancel', onEnd);

            if(options.onLayout)
            {
                options.onLayout();
            }
        };

        resizer.addEventListener('pointermove', onMove);
        resizer.addEventListener('pointerup', onEnd);
        resizer.addEventListener('pointercancel', onEnd);
    });

    let timer = null;
    let requestId = 0;
    let visible = false;
    ///当前检索词、最近一次拉取到的符号与所属文件
    let query = '';
    let lastSymbols = [];
    let lastUri = '';
    let searchTimer = null;
    ///每次渲染递增；旧的逐步加载任务据此自动失效
    let renderToken = 0;
    ///折叠状态按文件记忆：uri → 已折叠节点键集合
    const collapsedByUri = new Map();
    ///当前文件的折叠集合
    let activeCollapsed = null;
    ///待建节点队列：每帧消费一批；折叠节点的子树不进入队列
    let workQueue = [];
    let workCursor = 0;
    let pumpScheduled = false;
    ///子节点容器 → 该容器的子符号列表（展开时按需建 DOM）
    const boxSymbols = new WeakMap();
    ///已入队的子容器：避免折叠/展开抖动导致同一批子节点重复创建
    const queuedBoxes = new WeakSet();

    function renderMessage(text)
    {
        renderToken += 1;
        workQueue = [];
        workCursor = 0;
        list.replaceChildren();
        const empty = document.createElement('div');
        empty.className = 'symbol-empty';
        empty.textContent = text;
        list.append(empty);
    }

    ///过滤出有效的子符号
    function childSymbols(symbol)
    {
        if(! Array.isArray(symbol.children))
        {
            return [];
        }

        return symbol.children.filter((child) => child && typeof child === 'object');
    }

    ///节点唯一键：同一文件内用名称 + 类型 + 起始位置区分，刷新后仍能记住折叠状态
    function symbolKey(symbol)
    {
        const range = symbol.range || symbol.selectionRange || {};
        const start = range.start || {};
        return [
            symbol.name || '',
            Number(symbol.kind) || 0,
            Number(start.line) || 0,
            Number(start.character) || 0,
        ].join(':');
    }

    ///创建一行符号（含子节点容器）；折叠节点的子树不在这里创建
    function createNode(symbol, collapsed)
    {
        const node = document.createElement('div');
        node.className = 'symbol-node';

        const children = childSymbols(symbol);
        const hasChildren = children.length > 0;
        const key = symbolKey(symbol);
        const isCollapsed = hasChildren && collapsed.has(key);

        const row = document.createElement('button');
        row.type = 'button';
        row.className = 'symbol-row';
        row.title = symbol.detail ? `${symbol.name}  ${symbol.detail}` : symbol.name;

        ///展开/折叠箭头：让每层缩进对齐；叶子节点保留宽度占位
        const twisty = document.createElement('span');
        twisty.className = 'symbol-twisty';
        twisty.textContent = hasChildren ? (isCollapsed ? '▸' : '▾') : '';

        if(! hasChildren)
        {
            twisty.classList.add('empty');
        }

        const kind = document.createElement('span');
        kind.className = `symbol-kind ${kindClass(symbol.kind)}`;
        kind.textContent = kindText(symbol.kind);

        const name = document.createElement('span');
        name.className = 'symbol-name';
        name.textContent = symbol.name || '';

        row.append(twisty, kind, name);

        if(symbol.detail)
        {
            const detail = document.createElement('span');
            detail.className = 'symbol-detail';
            detail.textContent = symbol.detail;
            row.append(detail);
        }

        row.addEventListener('click', () =>
        {
            const range = symbol.selectionRange || symbol.range;
            const start = (range && range.start) || {};
            const line = (Number(start.line) || 0) + 1;
            const column = (Number(start.character) || 0) + 1;

            const editor = getEditor();
            if(! editor)
            {
                return;
            }

            editor.setPosition({ lineNumber: line, column });
            editor.revealLineInCenter(line);
            editor.focus();
        });

        node.append(row);

        if(! hasChildren)
        {
            return { node, childBox: null, children };
        }

        node.classList.toggle('collapsed', isCollapsed);

        const childBox = document.createElement('div');
        childBox.className = 'symbol-children';
        node.appendChild(childBox);
        boxSymbols.set(childBox, children);

        twisty.addEventListener('click', (event) =>
        {
            event.stopPropagation();

            const nextCollapsed = ! node.classList.contains('collapsed');
            node.classList.toggle('collapsed', nextCollapsed);
            twisty.textContent = nextCollapsed ? '▸' : '▾';

            if(nextCollapsed)
            {
                collapsed.add(key);
                return;
            }

            collapsed.delete(key);

            ///首次展开：子层还没建过 DOM，加入队列逐步补齐
            if(childBox.childElementCount === 0)
            {
                enqueueChildren(childBox);
            }
        });

        return { node, childBox, children };
    }

    ///把某个容器的子符号加入待渲染队列
    function enqueueChildren(box)
    {
        const symbols = boxSymbols.get(box);
        if(! symbols || symbols.length === 0 || queuedBoxes.has(box))
        {
            return;
        }

        queuedBoxes.add(box);

        for(const symbol of symbols)
        {
            workQueue.push({ symbol, parent: box });
        }

        schedulePump();
    }

    function schedulePump()
    {
        if(pumpScheduled)
        {
            return;
        }

        pumpScheduled = true;
        requestAnimationFrame(pump);
    }

    ///逐步渲染：每帧最多创建 BATCH_SIZE 个节点，界面保持可交互
    function pump()
    {
        pumpScheduled = false;

        if(! visible || ! activeCollapsed)
        {
            return;
        }

        let made = 0;

        while(workCursor < workQueue.length && made < BATCH_SIZE)
        {
            const item = workQueue[workCursor];
            workCursor += 1;

            ///容器已随旧渲染移除：跳过该节点及其子树
            if(! item.parent.isConnected)
            {
                continue;
            }

            const created = createNode(item.symbol, activeCollapsed);
            item.parent.appendChild(created.node);
            made += 1;

            ///只有展开状态才继续排队子节点，折叠子树完全不建 DOM
            if(created.childBox && created.children.length > 0
               && ! activeCollapsed.has(symbolKey(item.symbol)))
            {
                queuedBoxes.add(created.childBox);

                for(const child of created.children)
                {
                    workQueue.push({ symbol: child, parent: created.childBox });
                }
            }
        }

        if(workCursor >= workQueue.length)
        {
            workQueue = [];
            workCursor = 0;
            return;
        }

        schedulePump();
    }

    function countNodes(symbols)
    {
        let total = 0;

        for(const symbol of symbols)
        {
            if(! symbol || typeof symbol !== 'object')
            {
                continue;
            }

            total += 1 + countNodes(childSymbols(symbol));
        }

        return total;
    }

    ///按名称过滤：保留命中节点及其祖先；检索时忽略折叠，保证命中项可见
    function filterSymbols(symbols, needle)
    {
        const result = [];

        for(const symbol of symbols)
        {
            if(! symbol || typeof symbol !== 'object')
            {
                continue;
            }

            const children = filterSymbols(childSymbols(symbol), needle);
            const name = String(symbol.name || '').toLowerCase();

            if(children.length > 0 || name.includes(needle))
            {
                result.push({ ...symbol, children });
            }
        }

        return result;
    }

    ///取某个文件的折叠集合（没有则创建）
    function collapsedSetFor(uri)
    {
        let collapsed = collapsedByUri.get(uri);
        if(! collapsed)
        {
            collapsed = new Set();
            collapsedByUri.set(uri, collapsed);
        }

        return collapsed;
    }

    ///记录最新符号后重绘（编辑防抖、切换文件都会走到这里，检索词保持生效）
    function render(symbols, uri)
    {
        lastSymbols = Array.isArray(symbols) ? symbols : [];
        lastUri = uri || '';
        draw();
    }

    ///按当前检索词重绘符号树：逐步加载，每帧插入一批，界面保持可交互
    function draw()
    {
        ++renderToken;

        list.replaceChildren();
        count.textContent = '';

        const needle = query.trim().toLowerCase();
        const data = needle ? filterSymbols(lastSymbols, needle) : lastSymbols;
        const total = countNodes(data);

        if(total === 0)
        {
            renderMessage(needle ? '没有匹配的符号' : '当前文件没有符号');
            return;
        }

        ///检索时不应用折叠状态，命中路径全部展开
        activeCollapsed = needle ? new Set() : collapsedSetFor(lastUri);
        workQueue = [];
        workCursor = 0;

        for(const symbol of data)
        {
            if(symbol && typeof symbol === 'object')
            {
                workQueue.push({ symbol, parent: list });
            }
        }

        count.textContent = String(total);
        schedulePump();
    }

    function scheduleRefresh(delay)
    {
        if(timer !== null)
        {
            clearTimeout(timer);
        }

        timer = setTimeout(() =>
        {
            timer = null;
            refresh();
        }, typeof delay === 'number' ? delay : 500);
    }

    async function refresh()
    {
        if(! visible)
        {
            return;
        }

        const editor = getEditor();
        const model = editor ? editor.getModel() : null;
        const id = ++requestId;

        if(! model || model.getLanguageId() !== 'lua')
        {
            count.textContent = '';
            renderMessage('当前文件没有符号');
            return;
        }

        try
        {
            const symbols = await options.fetchSymbols(model);
            if(id !== requestId)
            {
                return;
            }
            render(Array.isArray(symbols) ? symbols : [],
                   model.uri ? model.uri.toString() : '');
        }
        catch(error)
        {
            if(id === requestId)
            {
                count.textContent = '';
                renderMessage('符号加载失败');
                console.warn('[lua] 加载符号失败', error);
            }
        }
    }

    function setVisible(next, persist)
    {
        visible = Boolean(next);
        container.hidden = ! visible;

        if(persist !== false)
        {
            localStorage.setItem(STORAGE_KEY, visible ? '1' : '0');
        }

        options.onLayout();

        if(visible)
        {
            refresh();
        }
        else
        {
            requestId += 1;
        }
    }

    if(options.onDidChangeModel)
    {
        ///切换文件后稍等片刻再请求：避免连续切换时每次都发符号请求，也让切模型先完成绘制
        options.onDidChangeModel(() => scheduleRefresh(120));
    }

    if(options.onDidChangeContent)
    {
        options.onDidChangeContent(() => scheduleRefresh());
    }

    ///默认常驻，用户关掉后记住选择
    setVisible(localStorage.getItem(STORAGE_KEY) !== '0', false);

    return {
        refresh,
        setVisible,
        isVisible: () => visible,
        toggle()
        {
            setVisible(! visible);
        },
    };
}
