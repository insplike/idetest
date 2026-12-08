///标签栏：只负责渲染与交互，文档状态全部由 editor.js 维护
export function createTabBar(container, { onActivate, onClose, onCloseOthers, onCloseAll, resolvePath })
{
    container.classList.add('tab-bar');

    ///滚轮横滑标签：竖直滚轮转成横向滚动，标签放不下时可滚动查看
    container.addEventListener('wheel', (event) =>
    {
        if(container.scrollWidth <= container.clientWidth)
        {
            return;
        }

        const delta = Math.abs(event.deltaX) > Math.abs(event.deltaY) ? event.deltaX : event.deltaY;
        if(delta === 0)
        {
            return;
        }

        container.scrollLeft += delta;
        hideTip();
        event.preventDefault();
    }, { passive: false });

    let activeId = '';
    let contextMenu = null;

    ///悬浮路径提示：OSR 下原生 title 不弹出，且标签栏 overflow 会裁剪 ::after，
    ///所以用挂在 body 上的 fixed 浮层显示完整路径
    let tipEl = null;

    function ensureTip()
    {
        if(! tipEl)
        {
            tipEl = document.createElement('div');
            tipEl.className = 'tab-tooltip';
            tipEl.hidden = true;
            document.body.appendChild(tipEl);
        }
        return tipEl;
    }

    function showTip(target, text)
    {
        if(! text)
        {
            return;
        }

        const tip = ensureTip();
        tip.textContent = text;
        tip.hidden = false;

        ///贴在标签下方；右侧越界时向左收，避免超出窗口
        const rect = target.getBoundingClientRect();
        const width = tip.offsetWidth;
        const maxLeft = window.innerWidth - width - 4;
        const left = rect.left > maxLeft ? Math.max(4, maxLeft) : rect.left;
        tip.style.left = `${left}px`;
        tip.style.top = `${rect.bottom + 6}px`;
    }

    function hideTip()
    {
        if(tipEl)
        {
            tipEl.hidden = true;
        }
    }

    function closeContextMenu()
    {
        if(contextMenu)
        {
            contextMenu.remove();
            contextMenu = null;
        }
    }

    ///CEF 下 navigator.clipboard 不可靠，用隐藏 textarea + execCommand 复制
    function copyText(text)
    {
        const textarea = document.createElement('textarea');
        textarea.value = text;
        textarea.style.position = 'fixed';
        textarea.style.opacity = '0';
        document.body.appendChild(textarea);
        textarea.select();
        document.execCommand('copy');
        textarea.remove();
    }

    ///标签右键菜单：关闭 / 关闭其他 / 关闭全部 / 复制路径
    function showContextMenu(x, y, item)
    {
        closeContextMenu();

        const items = [
            { label: '关闭', run: () => onClose(item.id) },
            { label: '关闭其他', run: () => onCloseOthers(item.id) },
            { label: '关闭全部', run: () => onCloseAll() },
            { label: '复制路径', run: () => copyText(item.path || item.name) },
        ];

        const menu = document.createElement('div');
        menu.className = 'context-menu';
        contextMenu = menu;

        ///CEF 下 click 不可靠：松开(mouseup)时执行，click 作为兜底
        let activated = false;

        function activate(event)
        {
            const button = event.target.closest ? event.target.closest('.context-item') : null;
            if(! button || activated)
            {
                return;
            }

            event.preventDefault();
            event.stopPropagation();
            activated = true;

            const action = items[Number(button.dataset.index)];
            closeContextMenu();

            if(action)
            {
                action.run();
            }
        }

        ///按下阶段阻止冒泡，避免文档级监听在 mouseup 之前把菜单关掉
        menu.addEventListener('mousedown', (event) => event.stopPropagation());
        menu.addEventListener('mouseup', activate);
        menu.addEventListener('click', activate);

        items.forEach((item, index) =>
        {
            const button = document.createElement('button');
            button.type = 'button';
            button.className = 'context-item';
            button.textContent = item.label;
            button.dataset.index = String(index);
            menu.appendChild(button);
        });

        document.body.appendChild(menu);

        ///贴边修正，避免菜单超出窗口
        const rect = menu.getBoundingClientRect();
        menu.style.left = `${Math.max(4, Math.min(x, window.innerWidth - rect.width - 4))}px`;
        menu.style.top = `${Math.max(4, Math.min(y, window.innerHeight - rect.height - 4))}px`;
    }

    document.addEventListener('mousedown', (event) =>
    {
        if(contextMenu && ! contextMenu.contains(event.target))
        {
            closeContextMenu();
        }
    });

    ///菜单内按下、在外松开时也要关闭
    document.addEventListener('mouseup', (event) =>
    {
        if(contextMenu && ! contextMenu.contains(event.target))
        {
            closeContextMenu();
        }
    });

    function render(items, active)
    {
        activeId = active;
        hideTip();
        container.innerHTML = '';
        container.classList.toggle('is-empty', items.length === 0);

        items.forEach((item) =>
        {
            const tab = document.createElement('div');
            tab.className = 'tab';
            tab.dataset.id = item.id;
            ///悬浮显示绝对路径（工程内文件由外部拼上工程根）
            const tipText = item.path ? (resolvePath ? resolvePath(item.path) : item.path) : item.name;
            tab.classList.toggle('active', item.id === active);

            const dot = document.createElement('span');
            dot.className = 'tab-dirty';
            dot.textContent = item.dirty ? '●' : '';
            tab.appendChild(dot);

            const label = document.createElement('span');
            label.className = 'tab-label';
            label.textContent = item.name;
            tab.appendChild(label);

            const close = document.createElement('button');
            close.className = 'tab-close';
            close.type = 'button';
            close.title = '关闭';
            close.textContent = '×';
            close.addEventListener('click', (event) =>
            {
                event.stopPropagation();
                onClose(item.id);
            });
            tab.appendChild(close);

            ///悬浮显示完整路径；离开标签时收起
            tab.addEventListener('mouseenter', () => showTip(tab, tipText));
            tab.addEventListener('mouseleave', hideTip);

            tab.addEventListener('mousedown', (event) =>
            {
                hideTip();
                ///中键关闭，左键切换
                if(event.button === 1)
                {
                    event.preventDefault();
                    onClose(item.id);
                    return;
                }

                if(event.button === 0 && item.id !== activeId)
                {
                    onActivate(item.id);
                }
            });

            tab.addEventListener('contextmenu', (event) =>
            {
                event.preventDefault();
                event.stopPropagation();
                hideTip();
                showContextMenu(event.clientX, event.clientY, item);
            });

            container.appendChild(tab);
        });

        ///切换后让当前标签保持在可见区域
        const activeTab = container.querySelector('.tab.active');
        if(activeTab)
        {
            activeTab.scrollIntoView({ block: 'nearest', inline: 'nearest' });
        }
    }

    return { render };
}
