///右侧符号面板：常驻展示当前编辑器的 Lua 符号，点击跳转；可在视图菜单开关

const STORAGE_KEY = 'monacoedit.symbols';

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

    const list = document.createElement('div');
    list.className = 'symbol-list';

    container.append(header, list);

    let timer = null;
    let requestId = 0;
    let visible = false;

    function renderMessage(text)
    {
        list.replaceChildren();
        const empty = document.createElement('div');
        empty.className = 'symbol-empty';
        empty.textContent = text;
        list.append(empty);
    }

    function makeRow(symbol, depth)
    {
        const row = document.createElement('button');
        row.type = 'button';
        row.className = 'symbol-row';
        row.style.paddingLeft = `${8 + depth * 12}px`;
        row.title = symbol.detail ? `${symbol.name}  ${symbol.detail}` : symbol.name;

        const kind = document.createElement('span');
        kind.className = `symbol-kind ${kindClass(symbol.kind)}`;
        kind.textContent = kindText(symbol.kind);

        const name = document.createElement('span');
        name.className = 'symbol-name';
        name.textContent = symbol.name || '';

        row.append(kind, name);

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

        return row;
    }

    function render(symbols)
    {
        list.replaceChildren();
        count.textContent = '';

        let total = 0;
        const visit = (items, depth) =>
        {
            for(const symbol of items)
            {
                total += 1;
                list.append(makeRow(symbol, depth));
                if(Array.isArray(symbol.children) && symbol.children.length > 0)
                {
                    visit(symbol.children, depth + 1);
                }
            }
        };

        visit(symbols, 0);

        if(total > 0)
        {
            count.textContent = String(total);
        }
        else
        {
            renderMessage('当前文件没有符号');
        }
    }

    function scheduleRefresh()
    {
        if(timer !== null)
        {
            clearTimeout(timer);
        }

        timer = setTimeout(() =>
        {
            timer = null;
            refresh();
        }, 500);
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
            render(Array.isArray(symbols) ? symbols : []);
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
        options.onDidChangeModel(() => refresh());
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
