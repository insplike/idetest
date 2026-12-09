///顶部常驻命令中心：菜单栏中央常驻一个只读输入框，点击后在相同位置弹出可输入的快速面板
///面板与常驻输入框重叠（盖住它），Ctrl+P 搜文件、F1 / Ctrl+Shift+P 执行命令
import { request } from './host.js';
import { createQuickPick } from './quickpick.js';

function logError(error)
{
    console.error(error && error.message ? error.message : error);
}

///后退/前进按钮图标（与编辑器标签行保持一致）
const ICON_BACK = '<svg viewBox="0 0 16 16" width="12" height="12" fill="currentColor">'
    + '<path d="M10.5 3.5 5 8l5.5 4.5V3.5z"/></svg>';
const ICON_FORWARD = '<svg viewBox="0 0 16 16" width="12" height="12" fill="currentColor">'
    + '<path d="M5.5 3.5 11 8l-5.5 4.5V3.5z"/></svg>';

export function createCommandCenter({ host, onOpenFile, getCommands, focusEditor, resolvePath = null, getRecentFiles = null, onGoBack = null, onGoForward = null, canGoBack = null, canGoForward = null })
{
    const wrap = document.createElement('div');
    wrap.className = 'command-center';

    ///常驻输入框只作为入口：只读，点击后交给弹出面板输入
    const input = document.createElement('input');
    input.className = 'command-input';
    input.type = 'text';
    input.spellcheck = false;
    input.readOnly = true;
    input.placeholder = '搜索文件或命令（Ctrl+P / F1）';

    ///后退/前进放在输入框左侧，沿用活动分窗的导航栈逻辑
    function createHistoryButton(label, tip, icon, action)
    {
        const button = document.createElement('button');
        button.type = 'button';
        button.className = 'command-history-btn';
        button.setAttribute('aria-label', label);
        button.title = tip;
        button.innerHTML = icon;
        button.addEventListener('click', () =>
        {
            if(action)
            {
                action();
            }
        });
        return button;
    }

    const backButton = createHistoryButton('后退', '后退 (Alt+←)', ICON_BACK, onGoBack);
    const forwardButton = createHistoryButton('前进', '前进 (Alt+→)', ICON_FORWARD, onGoForward);
    wrap.appendChild(backButton);
    wrap.appendChild(forwardButton);
    wrap.appendChild(input);
    host.appendChild(wrap);

    ///按当前活动分窗的导航栈刷新按钮可用状态：不能后退/前进时置灰
    function refreshHistory()
    {
        backButton.disabled = ! (canGoBack && canGoBack());
        forwardButton.disabled = ! (canGoForward && canGoForward());
    }

    refreshHistory();

    ///弹出面板：自带输入框与候选列表，定位到常驻输入框上覆盖它
    const quickPick = createQuickPick();

    let files = null;
    let loading = null;

    function invalidate()
    {
        files = null;
    }

    function loadFiles()
    {
        if(files)
        {
            return Promise.resolve(files);
        }

        if(! loading)
        {
            loading = request('project.files', { maxCount: 20000 })
                .then((result) =>
                {
                    files = (result.files || []).map((file) => ({
                        label: file.name,
                        description: file.relPath,
                        relPath: file.relPath,
                        ///绝对路径用于和最近文件记录对齐
                        abs: resolvePath ? resolvePath(file.relPath) : '',
                    }));
                    return files;
                })
                .finally(() =>
                {
                    loading = null;
                });
        }

        return loading;
    }

    ///取常驻输入框的屏幕矩形，面板按它定位以完全覆盖常驻 input
    function anchorRect()
    {
        const rect = input.getBoundingClientRect();
        return { left: rect.left, top: rect.top, width: rect.width };
    }

    ///面板关闭后把焦点还给编辑器
    function restoreFocus()
    {
        if(focusEditor)
        {
            focusEditor();
        }
    }

    async function openFiles()
    {
        let loaded = [];

        try
        {
            loaded = await loadFiles();
        }
        catch(error)
        {
            logError(error);
        }

        ///最近文件按绝对路径与当前工程文件对齐，保持最近打开的先后顺序
        const recentPaths = (getRecentFiles && getRecentFiles()) || [];
        const recentFiles = [];

        if(recentPaths.length > 0)
        {
            const byAbs = new Map();
            loaded.forEach((file) =>
            {
                if(file.abs)
                {
                    byAbs.set(file.abs, file);
                }
            });

            recentPaths.forEach((path) =>
            {
                const file = byAbs.get(path);
                if(file && recentFiles.indexOf(file) < 0)
                {
                    recentFiles.push(file);
                }
            });
        }

        quickPick.open(
            {
                placeholder: '输入文件名搜索工程内文件（空输入显示最近打开，Esc 关闭）',
                items: loaded,
                ///空输入优先列出最近打开过的文件，有输入时照常搜索全部工程文件
                getItems: (query) => (query || recentFiles.length === 0 ? loaded : recentFiles),
                rect: anchorRect(),
                onClose: restoreFocus,
            },
            (item) =>
            {
                if(item.relPath)
                {
                    onOpenFile(item.relPath).catch(logError);
                }
            });
    }

    ///命令列表每次现取：包含内置动作与 addAction 注册的应用命令
    function commandItems()
    {
        const seen = new Set();
        const result = [];

        (getCommands() || []).forEach((command) =>
        {
            const label = String(command.label || command.id || '').trim();
            if(! label || ! command.id || seen.has(command.id))
            {
                return;
            }

            seen.add(command.id);
            result.push({
                label,
                description: command.id,
                run: () => command.run(),
            });
        });

        result.sort((left, right) => left.label.localeCompare(right.label, 'zh-Hans-CN'));
        return result;
    }

    function openCommands()
    {
        quickPick.open(
            {
                placeholder: '输入命令名（Esc 关闭）',
                items: commandItems(),
                rect: anchorRect(),
                onClose: restoreFocus,
            },
            (item) =>
            {
                if(item.run)
                {
                    Promise.resolve()
                        .then(() => item.run())
                        .catch(logError);
                }
            });
    }

    ///点击常驻输入框：默认进入命令模式（等价 Ctrl+Shift+P）
    ///mousedown 与 click 都可能到达，用一个时间窗去重，避免重复弹出
    let lastTrigger = 0;

    function triggerCommands()
    {
        const now = Date.now();
        if(now - lastTrigger < 200)
        {
            return;
        }

        lastTrigger = now;
        openCommands();
    }

    input.addEventListener('mousedown', (event) =>
    {
        ///阻止常驻输入框自己获得焦点，输入交给弹出面板
        event.preventDefault();
        triggerCommands();
    });

    input.addEventListener('click', triggerCommands);

    return { openFiles, openCommands, invalidate, refreshHistory };
}
