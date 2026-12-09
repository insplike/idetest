///前端菜单栏：文件（含最近目录）/ 视图
///原生菜单栏已在宿主侧隐藏，这里自绘下拉，动作通过 host 请求转给 C++
import { request } from './host.js';

///创建顶部菜单栏
///handlers: { onOpenFile, onOpenFolder, onSave, onSaveAs, onToggleConsole, onToggleMarkdown,
///            onToggleSymbols, isSymbolsVisible, onSplitEditor, onUnsplit, isSplit,
///            onRun, onStop, isRunning, onShowWelcome, onAbout }
export function createMenuBar(container, handlers)
{
    const menus = [
        { label: '文件', build: buildFileMenu },
        { label: '运行', build: buildRunMenu },
        { label: '视图', build: buildViewMenu },
        { label: '帮助', build: buildHelpMenu },
    ];

    let popup = null;
    let subPopup = null;
    let openButton = null;

    container.innerHTML = '';

    menus.forEach((def) =>
    {
        const button = document.createElement('button');
        button.type = 'button';
        button.className = 'menu-btn';
        button.textContent = def.label;

        button.addEventListener('mousedown', (event) =>
        {
            event.preventDefault();

            if(openButton === button)
            {
                closeMenu();
                return;
            }

            showMenu(button, def.build());
        });

        ///已有菜单展开时，悬停即切换（与 VS Code 一致）
        button.addEventListener('mouseenter', () =>
        {
            if(openButton && openButton !== button)
            {
                showMenu(button, def.build());
            }
        });

        container.appendChild(button);
    });

    function showMenu(button, items)
    {
        closeMenu();
        openButton = button;
        button.classList.add('open');

        popup = renderPopup(items, 'menu-popup');
        document.body.appendChild(popup);

        ///用 fixed 定位挂在按钮下方
        const rect = button.getBoundingClientRect();
        popup.style.left = `${Math.round(rect.left)}px`;
        popup.style.top = `${Math.round(rect.bottom)}px`;
    }

    function closeMenu()
    {
        hideSubPopup();

        if(popup)
        {
            popup.remove();
            popup = null;
        }

        if(openButton)
        {
            openButton.classList.remove('open');
            openButton = null;
        }
    }

    function hideSubPopup()
    {
        if(subPopup)
        {
            subPopup.remove();
            subPopup = null;
        }
    }

    ///渲染一级菜单；item 支持 label/shortcut/title/disabled/run/separator/submenu
    function renderPopup(items, className)
    {
        const panel = document.createElement('div');
        panel.className = className;

        items.forEach((item) =>
        {
            if(item.separator)
            {
                const line = document.createElement('div');
                line.className = 'menu-separator';
                panel.appendChild(line);
                return;
            }

            const row = document.createElement('button');
            row.type = 'button';
            row.className = 'menu-item';
            row.disabled = Boolean(item.disabled);
            row.title = item.title || '';

            const label = document.createElement('span');
            label.className = 'menu-item-label';
            label.textContent = item.label;
            row.appendChild(label);

            if(item.submenu)
            {
                const arrow = document.createElement('span');
                arrow.className = 'menu-item-arrow';
                arrow.textContent = '›';
                row.appendChild(arrow);
                bindSubmenu(row, item.submenu);
            }
            else if(item.shortcut)
            {
                const shortcut = document.createElement('span');
                shortcut.className = 'menu-item-shortcut';
                shortcut.textContent = item.shortcut;
                row.appendChild(shortcut);
            }

            if(item.run)
            {
                row.addEventListener('click', (event) =>
                {
                    event.preventDefault();
                    closeMenu();
                    item.run();
                });
            }

            panel.appendChild(row);
        });

        return panel;
    }

    ///二级菜单：hover 时异步加载条目，显示在行右侧
    function bindSubmenu(row, loader)
    {
        let token = 0;

        row.addEventListener('mouseenter', async () =>
        {
            hideSubPopup();
            const current = ++token;

            let items = [];
            try
            {
                items = await loader();
            }
            catch(error)
            {
                console.error('加载子菜单失败', error);
                return;
            }

            ///鼠标已移开或菜单已关闭时放弃渲染
            if(current !== token || ! row.isConnected)
            {
                return;
            }

            subPopup = renderPopup(items, 'menu-popup menu-subpopup');
            document.body.appendChild(subPopup);

            const rect = row.getBoundingClientRect();
            subPopup.style.left = `${Math.round(rect.right - 2)}px`;
            subPopup.style.top = `${Math.round(rect.top)}px`;

            ///鼠标离开子菜单（且不是移回父行）就收起
            subPopup.addEventListener('mouseleave', (event) =>
            {
                if(event.relatedTarget instanceof Node && subPopup && subPopup.contains(event.relatedTarget))
                {
                    return;
                }
                hideSubPopup();
            });
        });

        row.addEventListener('mouseleave', (event) =>
        {
            token++;

            ///移到子菜单上则保留
            if(subPopup && event.relatedTarget instanceof Node && subPopup.contains(event.relatedTarget))
            {
                return;
            }

            hideSubPopup();
        });
    }

    function buildFileMenu()
    {
        return [
            { label: '打开文件…', shortcut: 'Ctrl+O', run: () => handlers.onOpenFile() },
            { label: '打开文件夹…', shortcut: 'Ctrl+K Ctrl+O', run: () => handlers.onOpenFolder() },
            { separator: true },
            { label: '最近目录', submenu: loadRecentItems },
            { label: '最近文件', submenu: loadRecentFileItems },
            {
                label: '关闭目录',
                disabled: ! (typeof handlers.isProjectOpen === 'function' && handlers.isProjectOpen()),
                run: () => handlers.onCloseProject(),
            },
            { separator: true },
            { label: '保存', shortcut: 'Ctrl+S', run: () => handlers.onSave() },
            { label: '另存为…', shortcut: 'Ctrl+Shift+S', run: () => handlers.onSaveAs() },
        ];
    }

    function buildRunMenu()
    {
        const running = typeof handlers.isRunning === 'function' && handlers.isRunning();

        return [
            { label: '运行当前文件', shortcut: 'F5', run: () => handlers.onRun() },
            { label: '停止运行', shortcut: 'Shift+F5', disabled: ! running, run: () => handlers.onStop() },
            { separator: true },
            { label: '打开启动配置', run: () => handlers.onOpenLaunchConfig() },
            { separator: true },
            { label: '输出面板', run: () => handlers.onToggleConsole() },
        ];
    }

    function buildViewMenu()
    {
        const symbolsVisible = typeof handlers.isSymbolsVisible === 'function'
            && handlers.isSymbolsVisible();
        const split = typeof handlers.isSplit === 'function' && handlers.isSplit();

        return [
            { label: symbolsVisible ? '✓ 符号列表' : '符号列表', run: () => handlers.onToggleSymbols() },
            { separator: true },
            { label: '拆分编辑器', shortcut: 'Ctrl+\\', run: () => handlers.onSplitEditor() },
            { label: '取消拆分', disabled: ! split, run: () => handlers.onUnsplit() },
            { separator: true },
            { label: 'Markdown 预览', run: () => handlers.onToggleMarkdown() },
            { separator: true },
            { label: '输出面板', run: () => handlers.onToggleConsole() },
        ];
    }

    function buildHelpMenu()
    {
        return [
            { label: '欢迎页', run: () => handlers.onShowWelcome() },
            { separator: true },
            { label: '关于 monacoedit', run: () => handlers.onAbout() },
        ];
    }

    ///最近目录条目由宿主读取 ini 后返回
    async function loadRecentItems()
    {
        const result = await request('project.recentList');
        const entries = result.items || [];

        if(entries.length === 0)
        {
            return [{ label: '(无记录)', disabled: true }];
        }

        const items = entries.map((entry) => ({
            label: entry.exists ? entry.name : `${entry.name}（目录不存在）`,
            title: entry.path,
            disabled: ! entry.exists,
            run: () =>
            {
                request('project.recentOpen', { path: entry.path })
                    .catch((error) => console.error('打开最近目录失败', error));
            },
        }));

        items.push({ separator: true });
        items.push({
            label: '清除记录',
            run: () =>
            {
                request('project.recentClear').catch((error) => console.error('清除记录失败', error));
            },
        });

        return items;
    }

    ///最近文件：前端 localStorage 记录（绝对路径，工程内外都保留）
    function loadRecentFileItems()
    {
        const entries = typeof handlers.getRecentFileItems === 'function' ? handlers.getRecentFileItems() : [];

        if(entries.length === 0)
        {
            return [{ label: '(无记录)', disabled: true }];
        }

        const items = entries.map((entry) => ({
            label: entry.path,
            title: entry.path,
            run: () => handlers.onOpenRecentFile(entry.path),
        }));

        items.push({ separator: true });
        items.push({
            label: '清除最近文件',
            run: () => handlers.onClearRecentFiles(),
        });

        return items;
    }

    ///点击菜单外部关闭；Esc 关闭
    document.addEventListener('mousedown', (event) =>
    {
        if(! popup)
        {
            return;
        }

        const target = event.target;
        if(container.contains(target)
            || popup.contains(target)
            || (subPopup && subPopup.contains(target)))
        {
            return;
        }

        closeMenu();
    });

    document.addEventListener('keydown', (event) =>
    {
        if(event.key === 'Escape' && popup)
        {
            event.preventDefault();
            closeMenu();
        }
    }, true);

    return { close: closeMenu };
}
