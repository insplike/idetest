///VS Code 风格快速选择：顶部居中的搜索框 + 候选列表
export function createQuickPick()
{
    let backdrop = null;
    let input = null;
    let list = null;
    let allItems = [];
    let visible = [];
    let selected = 0;
    let onPick = null;

    function close()
    {
        if(backdrop)
        {
            backdrop.remove();
            backdrop = null;
            input = null;
            list = null;
            onPick = null;
            allItems = [];
            visible = [];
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
        visible = allItems.filter((item) =>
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

    function open({ placeholder = '', items = [] }, callback)
    {
        close();
        onPick = callback;
        allItems = items;
        selected = 0;

        backdrop = document.createElement('div');
        backdrop.className = 'quickpick-backdrop';

        const panel = document.createElement('div');
        panel.className = 'quickpick';

        input = document.createElement('input');
        input.className = 'quickpick-input';
        input.type = 'text';
        input.placeholder = placeholder;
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

        render();
        input.focus();
    }

    return { open, close };
}
