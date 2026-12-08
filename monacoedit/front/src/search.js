///全局搜索面板：匹配选项、文件过滤、替换与历史记录，结果点击后跳转到对应行列
import { request } from './host.js';
import { setiGlyphHtml } from './seti.js';
import { detectLanguage } from './language.js';

///面板选项与搜索历史存放在 localStorage，重启后保留
const OPTIONS_KEY = 'monacoedit.searchOptions';
const HISTORY_KEY = 'monacoedit.searchHistory';
const MAX_HISTORY = 10;

function reportError(error)
{
    console.error(error && error.message ? error.message : error);
}

function loadJson(key, fallback)
{
    try
    {
        const raw = localStorage.getItem(key);
        return raw ? JSON.parse(raw) : fallback;
    }
    catch
    {
        return fallback;
    }
}

function saveJson(key, value)
{
    try
    {
        localStorage.setItem(key, JSON.stringify(value));
    }
    catch
    {
        ///隐私模式等场景下 localStorage 不可写，忽略即可
    }
}

///JS 正则的元字符转义
function escapeRegExp(text)
{
    return text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

///与后端保持一致的匹配正则：仅用于结果文本高亮
function buildMatcher(keyword, options)
{
    const source = options.regex ? keyword : escapeRegExp(keyword);
    const pattern = options.wholeWord ? `\\b(?:${source})\\b` : source;

    try
    {
        return new RegExp(pattern, options.caseSensitive ? 'g' : 'gi');
    }
    catch
    {
        return null;
    }
}

///把 text 拆成普通文本 + <mark> 命中片段，使用 DOM 构造避免 innerHTML 注入
function appendHighlighted(parent, text, matcher)
{
    if(! matcher)
    {
        parent.appendChild(document.createTextNode(text));
        return;
    }

    matcher.lastIndex = 0;
    let last = 0;
    let match = null;

    while((match = matcher.exec(text)) !== null)
    {
        ///零长度命中直接跳过，避免死循环
        if(match[0].length === 0)
        {
            matcher.lastIndex += 1;
            continue;
        }

        if(match.index > last)
        {
            parent.appendChild(document.createTextNode(text.slice(last, match.index)));
        }

        const mark = document.createElement('mark');
        mark.className = 'search-hit';
        mark.textContent = match[0];
        parent.appendChild(mark);

        last = match.index + match[0].length;
    }

    if(last < text.length)
    {
        parent.appendChild(document.createTextNode(text.slice(last)));
    }
}

export function createSearchPanel(container, { onOpenResult, openFiles, applyReplaceFiles })
{
    container.classList.add('search-panel');

    ///打开中的文档内容快照与回写：替换时这些文件不落盘，只更新未保存的缓冲区
    const getOpenFiles = typeof openFiles === 'function' ? openFiles : () => [];
    const applyFiles = typeof applyReplaceFiles === 'function' ? applyReplaceFiles : null;

    ///把宿主回传的未落盘替换结果写回编辑器；返回 true 表示存在内存中的修改
    function applyDeferred(result)
    {
        const files = ((result && result.files) || [])
            .filter((file) => typeof file.content === 'string');

        if(files.length === 0)
        {
            return false;
        }

        if(applyFiles)
        {
            applyFiles(files);
        }

        return true;
    }

    const saved = loadJson(OPTIONS_KEY, {});
    const options = {
        caseSensitive: Boolean(saved.caseSensitive),
        wholeWord: Boolean(saved.wholeWord),
        regex: Boolean(saved.regex),
        include: typeof saved.include === 'string' ? saved.include : '',
        exclude: typeof saved.exclude === 'string' ? saved.exclude : '',
    };
    let mode = saved.mode === 'name' ? 'name' : 'content';
    let replaceOpen = Boolean(saved.replaceOpen);
    let history = loadJson(HISTORY_KEY, []);

    if(! Array.isArray(history))
    {
        history = [];
    }

    history = history.filter((item) => typeof item === 'string').slice(0, MAX_HISTORY);

    const header = document.createElement('div');
    header.className = 'search-head';
    header.innerHTML = '<div class="search-input-row">'
        + '<input class="search-input" type="search" placeholder="搜索文件名或内容">'
        + '<button class="search-tool" type="button" data-tool="case" title="区分大小写">Aa</button>'
        + '<button class="search-tool" type="button" data-tool="word" title="全字匹配">ab|</button>'
        + '<button class="search-tool" type="button" data-tool="regex" title="使用正则表达式">.*</button>'
        + '</div>'
        + '<div class="search-modes">'
        + '<button class="search-mode" type="button" data-mode="content">内容</button>'
        + '<button class="search-mode" type="button" data-mode="name">名称</button>'
        + '<button class="search-link" type="button" data-toggle="filters">包含/排除</button>'
        + '<button class="search-link" type="button" data-toggle="replace">替换</button>'
        + '</div>'
        + '<div class="search-filters hidden">'
        + '<input class="search-filter" type="text" data-filter="include" placeholder="包含文件，如 *.lua, *.c">'
        + '<input class="search-filter" type="text" data-filter="exclude" placeholder="排除文件，如 test/*, *.min.js">'
        + '</div>'
        + '<div class="search-replace-row hidden">'
        + '<input class="search-replace-input" type="text" placeholder="替换为">'
        + '<button class="search-replace-all" type="button">全部替换</button>'
        + '</div>';
    container.appendChild(header);

    const status = document.createElement('div');
    status.className = 'search-status';
    container.appendChild(status);

    const list = document.createElement('div');
    list.className = 'search-results';
    container.appendChild(list);

    ///搜索历史用 datalist 实现，Chromium 原生支持上下键选择
    const historyList = document.createElement('datalist');
    historyList.id = 'search-history-list';
    container.appendChild(historyList);

    const input = header.querySelector('.search-input');
    const filters = header.querySelector('.search-filters');
    const replaceRow = header.querySelector('.search-replace-row');
    const replaceInput = header.querySelector('.search-replace-input');
    const replaceAllButton = header.querySelector('.search-replace-all');
    const includeInput = header.querySelector('[data-filter="include"]');
    const excludeInput = header.querySelector('[data-filter="exclude"]');
    const filtersToggle = header.querySelector('[data-toggle="filters"]');
    const replaceToggle = header.querySelector('[data-toggle="replace"]');

    input.setAttribute('list', historyList.id);
    includeInput.value = options.include;
    excludeInput.value = options.exclude;
    replaceRow.classList.toggle('hidden', ! replaceOpen);
    replaceToggle.classList.toggle('active', replaceOpen);

    let seq = 0;
    let timer = null;

    header.querySelectorAll('.search-mode').forEach((button) =>
    {
        button.classList.toggle('active', button.dataset.mode === mode);
        button.addEventListener('click', () =>
        {
            mode = button.dataset.mode;
            header.querySelectorAll('.search-mode').forEach((item) =>
            {
                item.classList.toggle('active', item === button);
            });
            saveOptions();
            run().catch(reportError);
        });
    });

    ///匹配开关：大小写 / 全词 / 正则
    header.querySelectorAll('.search-tool').forEach((button) =>
    {
        button.addEventListener('click', () =>
        {
            const key = { case: 'caseSensitive', word: 'wholeWord', regex: 'regex' }[button.dataset.tool];
            options[key] = ! options[key];
            syncTools();
            saveOptions();
            run().catch(reportError);
        });
    });

    filtersToggle.addEventListener('click', () =>
    {
        const hidden = filters.classList.toggle('hidden');
        filtersToggle.classList.toggle('active', ! hidden);

        if(! hidden)
        {
            includeInput.focus();
        }
    });

    replaceToggle.addEventListener('click', () =>
    {
        replaceOpen = ! replaceOpen;
        replaceRow.classList.toggle('hidden', ! replaceOpen);
        replaceToggle.classList.toggle('active', replaceOpen);
        saveOptions();

        if(replaceOpen)
        {
            replaceInput.focus();
        }

        ///重绘结果，展开/收起时同步结果行上的单处替换按钮
        run().catch(reportError);
    });

    includeInput.addEventListener('input', () =>
    {
        options.include = includeInput.value.trim();
        saveOptions();
        schedule();
    });

    excludeInput.addEventListener('input', () =>
    {
        options.exclude = excludeInput.value.trim();
        saveOptions();
        schedule();
    });

    input.addEventListener('input', schedule);

    input.addEventListener('keydown', (event) =>
    {
        if(event.key === 'Enter')
        {
            cancelPending();
            rememberQuery(input.value.trim());
            run().catch(reportError);
        }
    });

    replaceAllButton.addEventListener('click', () =>
    {
        replaceAll().catch(reportError);
    });

    syncTools();
    renderHistory();

    function syncTools()
    {
        header.querySelectorAll('.search-tool').forEach((button) =>
        {
            const key = { case: 'caseSensitive', word: 'wholeWord', regex: 'regex' }[button.dataset.tool];
            button.classList.toggle('active', Boolean(options[key]));
        });
    }

    function saveOptions()
    {
        saveJson(OPTIONS_KEY, { ...options, mode, replaceOpen });
    }

    function collectOptions()
    {
        return {
            caseSensitive: options.caseSensitive,
            wholeWord: options.wholeWord,
            regex: options.regex,
            include: options.include,
            exclude: options.exclude,
        };
    }

    function rememberQuery(query)
    {
        if(query.length === 0)
        {
            return;
        }

        history = [query, ...history.filter((item) => item !== query)].slice(0, MAX_HISTORY);
        saveJson(HISTORY_KEY, history);
        renderHistory();
    }

    function renderHistory()
    {
        historyList.innerHTML = '';
        history.forEach((item) =>
        {
            const option = document.createElement('option');
            option.value = item;
            historyList.appendChild(option);
        });
    }

    function cancelPending()
    {
        if(timer !== null)
        {
            clearTimeout(timer);
            timer = null;
        }
    }

    function schedule()
    {
        cancelPending();
        timer = setTimeout(() =>
        {
            timer = null;
            run().catch(reportError);
        }, 320);
    }

    async function run(notice)
    {
        const query = input.value.trim();
        const current = ++seq;

        if(query.length === 0)
        {
            list.innerHTML = '';
            status.textContent = '';
            lastQueryKey = '';
            return;
        }

        status.textContent = notice || '搜索中…';

        try
        {
            const result = await request('project.search', {
                query,
                mode,
                options: collectOptions(),
            });

            ///输入变化后旧请求的应答直接丢弃
            if(current !== seq)
            {
                return;
            }

            render(result, notice);
        }
        catch(error)
        {
            if(current !== seq)
            {
                return;
            }

            list.innerHTML = '';
            status.textContent = error.message || String(error);
        }
    }

    async function replaceAll()
    {
        const query = input.value.trim();
        if(query.length === 0)
        {
            return;
        }

        if(mode !== 'content')
        {
            status.textContent = '仅内容搜索支持替换';
            return;
        }

        rememberQuery(query);

        ///勾选了部分结果时只替换选中的；全部勾选则仍走整工程替换
        const contentItems = lastItems.filter((item) => item.line);
        const selected = contentItems.filter((item) => ! deselected.has(resultKey(item)));
        const partial = selected.length !== contentItems.length;

        if(partial && selected.length === 0)
        {
            status.textContent = '请先勾选要替换的结果';
            return;
        }

        status.textContent = '替换中…';

        try
        {
            const result = partial
                ? await replaceEach(selected)
                : await request('project.replace', {
                    query,
                    replacement: replaceInput.value,
                    options: collectOptions(),
                    openFiles: getOpenFiles(),
                });

            ///已打开文档只在内存中更新，磁盘仍是旧内容，不能再从磁盘重搜
            const deferred = partial ? Boolean(result.deferred) : applyDeferred(result);
            const notice = replaceNotice(result);

            if(deferred)
            {
                status.textContent = `${notice}（打开中的文档未保存）`;
            }
            else
            {
                run(notice).catch(reportError);
            }
        }
        catch(error)
        {
            status.textContent = error.message || String(error);
        }
    }

    ///逐个替换选中的结果：同一文件按行列从后往前，避免前一处替换改变后面命中的位置
    async function replaceEach(items)
    {
        const sorted = [...items].sort((a, b) =>
        {
            if(a.relPath !== b.relPath)
            {
                return String(a.relPath).localeCompare(String(b.relPath));
            }

            return (b.line - a.line) || (b.column - a.column);
        });

        let replacements = 0;
        let deferred = false;
        const files = new Set();

        for(const item of sorted)
        {
            const result = await request('project.replace', {
                query: input.value.trim(),
                replacement: replaceInput.value,
                options: collectOptions(),
                relPath: item.relPath,
                line: item.line,
                column: item.column,
                openFiles: getOpenFiles(),
            });

            ///逐条替换后立即写回缓冲区，下一次请求才能拿到最新内容作为基准
            deferred = applyDeferred(result) || deferred;
            replacements += Number(result && result.replacements) || 0;

            if(result && result.filesChanged)
            {
                files.add(item.relPath);
            }
        }

        return { replacements, filesChanged: files.size, deferred };
    }

    async function replaceOne(item)
    {
        try
        {
            const result = await request('project.replace', {
                query: input.value.trim(),
                replacement: replaceInput.value,
                options: collectOptions(),
                relPath: item.relPath,
                line: item.line,
                column: item.column,
                openFiles: getOpenFiles(),
            });

            const notice = replaceNotice(result);
            if(applyDeferred(result))
            {
                status.textContent = `${notice}（打开中的文档未保存）`;
            }
            else
            {
                run(notice).catch(reportError);
            }
        }
        catch(error)
        {
            status.textContent = error.message || String(error);
        }
    }

    function replaceNotice(result)
    {
        const count = Number(result && result.replacements) || 0;
        return count > 0 ? `已替换 ${count} 处` : '没有可替换的匹配';
    }

    ///被折叠的文件；同一关键字下重复渲染时保持折叠状态
    const collapsedFiles = new Set();
    let lastQueryKey = '';

    ///未被勾选的结果（默认全选），key 由 文件+行+列 组成
    const deselected = new Set();
    let lastItems = [];

    function resultKey(item)
    {
        return `${item.relPath}#${item.line || 0}#${item.column || 0}`;
    }

    ///勾选了部分结果时把按钮文案改成「替换选中」，避免误以为是整工程替换
    function syncReplaceAllLabel()
    {
        const partial = lastItems.some((item) => item.line && deselected.has(resultKey(item)))
            && lastItems.some((item) => item.line && ! deselected.has(resultKey(item)));
        replaceAllButton.textContent = partial ? '替换选中' : '全部替换';
    }

    function render(result, notice)
    {
        const results = (result && result.results) || [];
        const truncated = Boolean(result && result.truncated);
        const elapsed = Number(result && result.elapsedMs) || 0;
        const keyword = input.value.trim();
        const matcher = buildMatcher(keyword, options);
        const queryKey = `${mode}:${keyword}:${JSON.stringify(collectOptions())}`;

        ///换关键字、模式或匹配选项时重置折叠与勾选状态
        if(queryKey !== lastQueryKey)
        {
            lastQueryKey = queryKey;
            collapsedFiles.clear();
            deselected.clear();
        }

        lastItems = results;
        syncReplaceAllLabel();

        list.innerHTML = '';

        const summary = results.length === 0 ? '没有匹配结果' : `${results.length} 个结果`;
        const meta = `${notice ? `${notice} · ` : ''}${summary}`
            + `${elapsed > 0 ? ` · ${elapsed}ms` : ''}`
            + `${truncated ? '（已截断）' : ''}`;
        status.textContent = meta;

        ///文件名搜索每个文件只有一条命中，平铺即可
        if(mode === 'name')
        {
            results.forEach((item) =>
            {
                list.appendChild(createResultRow(item.name, item.relPath, item, item.name, matcher));
            });
            return;
        }

        ///内容搜索按文件聚合，文件分组可折叠
        const groups = new Map();
        results.forEach((item) =>
        {
            if(! groups.has(item.relPath))
            {
                groups.set(item.relPath, []);
            }

            groups.get(item.relPath).push(item);
        });

        groups.forEach((items, relPath) =>
        {
            const group = document.createElement('div');
            group.className = 'search-group';

            const open = ! collapsedFiles.has(relPath);

            const head = document.createElement('div');
            head.className = 'search-group-head';
            head.setAttribute('role', 'button');
            head.tabIndex = 0;
            head.classList.toggle('collapsed', ! open);

            const chevron = document.createElement('span');
            chevron.className = 'search-group-chevron';
            chevron.textContent = open ? '▾' : '▸';

            const slash = relPath.lastIndexOf('/');
            const fileName = slash < 0 ? relPath : relPath.slice(slash + 1);

            ///文件图标与文件树保持一致，走 Seti-UI 映射
            const iconEl = document.createElement('span');
            iconEl.className = 'tree-item-icon';
            iconEl.innerHTML = setiGlyphHtml(fileName, detectLanguage(fileName));

            const nameEl = document.createElement('span');
            nameEl.className = 'search-group-name';
            nameEl.textContent = fileName;

            const dirEl = document.createElement('span');
            dirEl.className = 'search-group-dir';
            dirEl.textContent = slash < 0 ? '' : relPath.slice(0, slash);

            const countEl = document.createElement('span');
            countEl.className = 'search-group-count';
            countEl.textContent = String(items.length);

            const body = document.createElement('div');
            body.className = 'search-group-body';
            body.classList.toggle('hidden', ! open);

            ///文件级勾选框与子项勾选框的表单联动
            const rowChecks = new Map();
            let groupCheck = null;

            function syncGroupCheck()
            {
                if(! groupCheck)
                {
                    return;
                }

                const checked = items.filter((item) => ! deselected.has(resultKey(item))).length;
                groupCheck.checked = checked === items.length;
                groupCheck.indeterminate = checked > 0 && checked < items.length;
                syncReplaceAllLabel();
            }

            items.forEach((item) =>
            {
                const row = createResultRow(item.text || '(空行)', `行 ${item.line}`, item,
                                            undefined, matcher, replaceOpen, syncGroupCheck);

                if(row.check)
                {
                    rowChecks.set(resultKey(item), row.check);
                }

                body.appendChild(row);
            });

            ///替换模式下分组头提供文件级勾选框，一次性勾选/取消该文件的所有命中
            if(replaceOpen)
            {
                groupCheck = document.createElement('input');
                groupCheck.type = 'checkbox';
                groupCheck.className = 'search-select search-group-select';
                groupCheck.title = '勾选/取消该文件的所有结果';
                groupCheck.addEventListener('mousedown', (event) => event.stopPropagation());
                groupCheck.addEventListener('click', (event) => event.stopPropagation());
                groupCheck.addEventListener('keydown', (event) => event.stopPropagation());
                groupCheck.addEventListener('change', () =>
                {
                    items.forEach((item) =>
                    {
                        const key = resultKey(item);

                        if(groupCheck.checked)
                        {
                            deselected.delete(key);
                        }
                        else
                        {
                            deselected.add(key);
                        }
                    });

                    rowChecks.forEach((check) => { check.checked = groupCheck.checked; });
                    groupCheck.indeterminate = false;
                    syncReplaceAllLabel();
                });

                syncGroupCheck();
            }

            if(groupCheck)
            {
                head.appendChild(groupCheck);
            }

            head.append(chevron, iconEl, nameEl, dirEl, countEl);
            group.appendChild(head);
            group.appendChild(body);

            head.addEventListener('mousedown', (event) => event.stopPropagation());
            head.addEventListener('click', () =>
            {
                const nextOpen = collapsedFiles.has(relPath);

                if(nextOpen)
                {
                    collapsedFiles.delete(relPath);
                }
                else
                {
                    collapsedFiles.add(relPath);
                }

                chevron.textContent = nextOpen ? '▾' : '▸';
                head.classList.toggle('collapsed', ! nextOpen);
                body.classList.toggle('hidden', ! nextOpen);
            });

            head.addEventListener('keydown', (event) =>
            {
                if(event.key === 'Enter' || event.key === ' ')
                {
                    event.preventDefault();
                    head.click();
                }
            });

            list.appendChild(group);
        });
    }

    function createResultRow(titleText, subText, item, fileName, matcher, selectable, onToggle)
    {
        const row = document.createElement('div');
        row.className = 'search-result';
        row.setAttribute('role', 'button');
        row.tabIndex = 0;

        ///替换模式下每条命中前提供勾选框，决定批量替换的范围
        if(selectable)
        {
            row.classList.add('selectable');

            const check = document.createElement('input');
            check.type = 'checkbox';
            check.className = 'search-select';
            check.title = '勾选后参与批量替换';
            check.checked = ! deselected.has(resultKey(item));
            check.addEventListener('mousedown', (event) => event.stopPropagation());
            check.addEventListener('click', (event) => event.stopPropagation());
            check.addEventListener('keydown', (event) => event.stopPropagation());
            check.addEventListener('change', () =>
            {
                const key = resultKey(item);

                if(check.checked)
                {
                    deselected.delete(key);
                }
                else
                {
                    deselected.add(key);
                }

                syncReplaceAllLabel();

                if(onToggle)
                {
                    onToggle();
                }
            });

            row.check = check;
            row.appendChild(check);
        }

        const title = document.createElement('div');
        title.className = 'search-result-title';

        ///名称搜索结果是一行一个文件，需要显示对应文件图标
        if(fileName)
        {
            const iconEl = document.createElement('span');
            iconEl.className = 'tree-item-icon';
            iconEl.innerHTML = setiGlyphHtml(fileName, detectLanguage(fileName));
            title.appendChild(iconEl);
        }

        const titleLabel = document.createElement('span');
        titleLabel.className = 'search-result-text';
        appendHighlighted(titleLabel, titleText, matcher);
        title.appendChild(titleLabel);

        const sub = document.createElement('div');
        sub.className = 'search-result-sub';
        sub.textContent = subText;

        row.appendChild(title);
        row.appendChild(sub);

        ///替换输入框展开后，每条内容命中旁提供单处替换
        if(replaceOpen && mode === 'content' && item.line)
        {
            const replaceButton = document.createElement('button');
            replaceButton.type = 'button';
            replaceButton.className = 'search-result-replace';
            replaceButton.title = '替换此处';
            replaceButton.textContent = '替换';
            replaceButton.addEventListener('mousedown', (event) => event.stopPropagation());
            replaceButton.addEventListener('click', (event) =>
            {
                event.stopPropagation();
                replaceOne(item).catch(reportError);
            });
            row.appendChild(replaceButton);
        }

        ///阻止冒泡，避免被文档级 mousedown 处理
        row.addEventListener('mousedown', (event) => event.stopPropagation());

        const open = () =>
        {
            Promise.resolve(onOpenResult(item.relPath, item.line || 1, item.column || 1, input.value.trim()))
                .catch(reportError);
        };

        row.addEventListener('click', open);
        row.addEventListener('keydown', (event) =>
        {
            if(event.key === 'Enter' || event.key === ' ')
            {
                event.preventDefault();
                open();
            }
        });

        return row;
    }

    function clear()
    {
        seq += 1;
        input.value = '';
        list.innerHTML = '';
        status.textContent = '';
        collapsedFiles.clear();
        lastQueryKey = '';
    }

    return { clear, focus: () => input.focus() };
}
