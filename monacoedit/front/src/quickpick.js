///VS Code 风格快速输入：顶部居中的常驻输入框 + 候选列表
///输入框 DOM 只创建一次，多次打开复用（列表每次重绘），关闭只隐藏
export function createQuickPick()
{
    let backdrop = null;
    let panel = null;
    let input = null;
    let list = null;
    let allItems = [];
    let itemProvider = null;
    let visible = [];
    let selected = 0;
    let onPick = null;
    let onClose = null;

    function close()
    {
        if(! backdrop)
        {
            return;
        }

        const closeCallback = onClose;

        backdrop.hidden = true;
        onPick = null;
        onClose = null;
        allItems = [];
        itemProvider = null;
        visible = [];

        if(list)
        {
            list.innerHTML = '';
        }

        if(closeCallback)
        {
            closeCallback();
        }
    }

    function pick(item)
    {
        const callback = onPick;
        close();

        if(callback && item)
        {
            callback(item);
        }
    }

    function render()
    {
        const query = input.value.trim().toLowerCase();
        ///getItems 可按输入动态给候选（如空输入显示最近文件），再统一按关键字过滤
        const source = itemProvider ? itemProvider(query) : allItems;
        visible = source.filter((item) =>
            ! query
            || item.label.toLowerCase().indexOf(query) >= 0
            || (item.description || '').toLowerCase().indexOf(query) >= 0);

        if(selected >= visible.length)
        {
            selected = Math.max(0, visible.length - 1);
        }

        list.innerHTML = '';

        if(visible.length === 0)
        {
            const empty = document.createElement('div');
            empty.className = 'quickpick-empty';
            empty.textContent = '无匹配项';
            list.appendChild(empty);
            return;
        }

        visible.forEach((item, i) =>
        {
            const row = document.createElement('button');
            row.type = 'button';
            row.className = 'quickpick-item';
            row.classList.toggle('selected', i === selected);

            ///可选色块：主题列表用它在名称前展示配色
            if(item.swatch)
            {
                const swatch = document.createElement('span');
                swatch.className = 'quickpick-item-swatch';
                swatch.style.background = item.swatch;
                row.appendChild(swatch);
            }

            const label = document.createElement('span');
            label.className = 'quickpick-item-label';
            label.textContent = item.label;
            row.appendChild(label);

            if(item.description)
            {
                const desc = document.createElement('span');
                desc.className = 'quickpick-item-desc';
                desc.textContent = item.description;
                row.appendChild(desc);
            }

            ///当前生效项打钩（主题列表使用）
            if(item.current)
            {
                const check = document.createElement('span');
                check.className = 'quickpick-item-check';
                check.textContent = '✓';
                row.appendChild(check);
            }

            ///用 mousedown 抢在输入框失焦前处理选择
            row.addEventListener('mousedown', (event) =>
            {
                event.preventDefault();
                pick(item);
            });

            list.appendChild(row);
        });
    }

    function move(step)
    {
        if(visible.length === 0)
        {
            return;
        }

        selected = (selected + step + visible.length) % visible.length;
        render();
    }

    ///首次打开时创建常驻 DOM，之后只切换显隐
    function ensureDom()
    {
        if(backdrop)
        {
            return;
        }

        backdrop = document.createElement('div');
        backdrop.className = 'quickpick-backdrop';
        backdrop.hidden = true;

        panel = document.createElement('div');
        panel.className = 'quickpick';

        input = document.createElement('input');
        input.className = 'quickpick-input';
        input.type = 'text';
        input.spellcheck = false;

        list = document.createElement('div');
        list.className = 'quickpick-list';

        panel.append(input, list);
        backdrop.appendChild(panel);
        document.body.appendChild(backdrop);

        backdrop.addEventListener('mousedown', (event) =>
        {
            if(event.target === backdrop)
            {
                close();
            }
        });

        input.addEventListener('input', () =>
        {
            selected = 0;
            render();
        });

        input.addEventListener('keydown', (event) =>
        {
            if(event.key === 'ArrowDown')
            {
                event.preventDefault();
                move(1);
            }
            else if(event.key === 'ArrowUp')
            {
                event.preventDefault();
                move(-1);
            }
            else if(event.key === 'Enter')
            {
                event.preventDefault();
                pick(visible[selected]);
            }
            else if(event.key === 'Escape')
            {
                event.preventDefault();
                close();
            }
        });
    }

    ///rect 存在时把面板固定到该屏幕矩形（用于覆盖常驻输入框）；否则沿用默认顶部居中定位
    function applyRect(rect)
    {
        if(rect)
        {
            panel.style.position = 'fixed';
            panel.style.left = `${rect.left}px`;
            panel.style.top = `${rect.top}px`;
            panel.style.width = `${rect.width}px`;
            panel.style.maxWidth = 'none';
            panel.style.transform = 'none';
            return;
        }

        panel.style.position = '';
        panel.style.left = '';
        panel.style.top = '';
        panel.style.width = '';
        panel.style.maxWidth = '';
        panel.style.transform = '';
    }

    function open({ placeholder = '', items = [], getItems = null, rect = null, onClose: closeCallback = null }, callback)
    {
        ensureDom();

        onPick = callback;
        onClose = closeCallback;
        allItems = items;
        itemProvider = getItems;
        selected = 0;

        ///存在当前生效项时默认选中它（如主题列表）
        for(let i = 0; i < items.length; i++)
        {
            if(items[i].current)
            {
                selected = i;
                break;
            }
        }

        input.value = '';
        input.placeholder = placeholder;

        applyRect(rect);
        backdrop.hidden = false;

        render();
        input.focus();
    }

    return { open, close };
}
