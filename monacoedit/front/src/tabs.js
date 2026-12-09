///标签栏：只负责渲染与交互，文档状态全部由 editor.js 维护
import { setiIconForFile } from './seti.js';

///取路径最后一段（兼容 / 与 \），用于按真实文件名匹配图标
function baseName(path)
{
    const text = String(path || '');
    const index = Math.max(text.lastIndexOf('/'), text.lastIndexOf('\\'));
    return index >= 0 ? text.slice(index + 1) : text;
}

///跨标签栏拖拽时记录被拖动的标签 id：同一页面内多个标签栏共享
let draggingId = '';

export function createTabBar(container, options)
{
    const {
        groupId = '',
        onActivate,
        onClose,
        onCloseOthers,
        onCloseAll,
        onSplit,
        onMoveTab,
        resolvePath,
    } = options || {};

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

    ///把标签拖进本标签栏：切换到对应的编辑组
    container.addEventListener('dragover', (event) =>
    {
        if(! draggingId)
        {
            return;
        }

        event.preventDefault();
        if(event.dataTransfer)
        {
            event.dataTransfer.dropEffect = 'move';
        }
        container.classList.add('drag-over');
    });

    container.addEventListener('dragleave', (event) =>
    {
        if(! container.contains(event.relatedTarget))
        {
            container.classList.remove('drag-over');
        }
    });

    container.addEventListener('drop', (event) =>
    {
        const id = draggingId || (event.dataTransfer ? event.dataTransfer.getData('text/plain') : '');
        draggingId = '';
        container.classList.remove('drag-over');

        if(! id || ! onMoveTab)
        {
            return;
        }

        event.preventDefault();
        onMoveTab(id, groupId);
    });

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

    ///标签右键菜单：关闭 / 关闭其他 / 关闭全部 / 复制路径 / 拆分编辑器（二级菜单选方向）
    function showContextMenu(x, y, item)
    {
        closeContextMenu();

        const menu = document.createElement('div');
        menu.className = 'context-menu';
        contextMenu = menu;

        ///按钮 -> 动作；CEF 下 click 不可靠，松开(mouseup)时执行，click 作为兜底
        const actions = new Map();
        let activated = false;
        let submenu = null;

        function closeSubmenu()
        {
            if(submenu)
            {
                submenu.remove();
                submenu = null;
            }
        }

        function addItem(parent, label, run)
        {
            const button = document.createElement('button');
            button.type = 'button';
            button.className = 'context-item';
            button.textContent = label;

            if(run)
            {
                actions.set(button, run);
            }

            ///鼠标移到其他项时收起二级菜单
            if(parent === menu)
            {
                button.addEventListener('mouseenter', () =>
                {
                    if(button !== splitButton)
                    {
                        closeSubmenu();
                    }
                });
            }

            parent.appendChild(button);
            return button;
        }

        function activate(event)
        {
            const button = event.target.closest ? event.target.closest('.context-item') : null;
            if(! button || activated || button.classList.contains('has-submenu'))
            {
                return;
            }

            const run = actions.get(button);
            if(! run)
            {
                return;
            }

            event.preventDefault();
            event.stopPropagation();
            activated = true;

            closeContextMenu();
            run();
        }

        ///按下阶段阻止冒泡，避免文档级监听在 mouseup 之前把菜单关掉
        menu.addEventListener('mousedown', (event) => event.stopPropagation());
        menu.addEventListener('mouseup', activate);
        menu.addEventListener('click', activate);

        addItem(menu, '关闭', () => onClose(item.id));
        addItem(menu, '关闭其他', () => onCloseOthers(item.id));
        addItem(menu, '关闭全部', () => onCloseAll());
        addItem(menu, '复制路径', () => copyText(item.path || item.name));

        const splitButton = addItem(menu, '拆分编辑器', null);
        splitButton.classList.add('has-submenu');

        const arrow = document.createElement('span');
        arrow.className = 'context-arrow';
        arrow.textContent = '▸';
        splitButton.appendChild(arrow);

        const directions = [
            { label: '在左侧拆分', direction: 'left' },
            { label: '在右侧拆分', direction: 'right' },
            { label: '在上方拆分', direction: 'up' },
            { label: '在下方拆分', direction: 'down' },
        ];

        function openSubmenu()
        {
            if(submenu)
            {
                return;
            }

            submenu = document.createElement('div');
            submenu.className = 'context-menu context-submenu';

            directions.forEach(({ label, direction }) =>
            {
                addItem(submenu, label, () => onSplit && onSplit(direction, item.id));
            });

            menu.appendChild(submenu);

            ///默认贴右侧展开；窗口右侧空间不足时翻到左侧
            submenu.style.top = `${splitButton.offsetTop}px`;
            const rect = submenu.getBoundingClientRect();
            if(rect.right > window.innerWidth - 4)
            {
                submenu.style.left = 'auto';
                submenu.style.right = 'calc(100% + 2px)';
            }
        }

        splitButton.addEventListener('mouseenter', openSubmenu);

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

            ///文件类型图标：优先按路径文件名匹配，预览等标签名带后缀时也能命中
            const iconEl = document.createElement('span');
            iconEl.className = 'tab-icon';
            if(item.virtual)
            {
                ///虚拟标签（欢迎页）使用固定字形，不走 Seti 文件图标
                iconEl.textContent = '⌂';
                iconEl.style.color = '#3794ff';
            }
            else
            {
                const icon = setiIconForFile(baseName(item.path) || item.name, item.languageId);
                iconEl.classList.add('seti-glyph');
                iconEl.style.color = icon.color;
                iconEl.textContent = String.fromCharCode(icon.char);
            }
            tab.appendChild(iconEl);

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

            ///悬浮显示完整路径；离开标签时收起（虚拟标签不显示路径提示）
            if(! item.virtual)
            {
                tab.addEventListener('mouseenter', () => showTip(tab, tipText));
                tab.addEventListener('mouseleave', hideTip);
            }

            ///拖拽到另一个编辑组的标签栏即可移动标签（虚拟标签不可拖拽）
            tab.draggable = ! item.virtual;
            if(! item.virtual)
            {
                tab.addEventListener('dragstart', (event) =>
                {
                    draggingId = item.id;
                    if(event.dataTransfer)
                    {
                        event.dataTransfer.effectAllowed = 'move';
                        try
                        {
                            event.dataTransfer.setData('text/plain', item.id);
                        }
                        catch(error)
                        {
                            ///部分环境不允许自定义数据，模块内变量兜底
                        }
                    }
                });
                tab.addEventListener('dragend', () =>
                {
                    draggingId = '';
                    container.classList.remove('drag-over');
                });
            }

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

            ///虚拟标签（欢迎页）不提供右键菜单
            if(! item.virtual)
            {
                tab.addEventListener('contextmenu', (event) =>
                {
                    event.preventDefault();
                    event.stopPropagation();
                    hideTip();
                    showContextMenu(event.clientX, event.clientY, item);
                });
            }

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
