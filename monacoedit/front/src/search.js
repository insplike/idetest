///全局搜索面板：按文件名或文件内容检索，结果点击后跳转到对应行列
import { request } from './host.js';
import { setiGlyphHtml } from './seti.js';
import { detectLanguage } from './language.js';

function reportError(error)
{
    console.error(error && error.message ? error.message : error);
}

export function createSearchPanel(container, { onOpenResult })
{
    container.classList.add('search-panel');

    const header = document.createElement('div');
    header.className = 'search-head';
    header.innerHTML = '<input class="search-input" type="search" placeholder="搜索文件名或内容">'
        + '<div class="search-modes">'
        + '<button class="search-mode active" type="button" data-mode="content">内容</button>'
        + '<button class="search-mode" type="button" data-mode="name">名称</button>'
        + '</div>';
    container.appendChild(header);

    const status = document.createElement('div');
    status.className = 'search-status';
    container.appendChild(status);

    const list = document.createElement('div');
    list.className = 'search-results';
    container.appendChild(list);

    const input = header.querySelector('.search-input');
    let mode = 'content';
    let seq = 0;
    let timer = null;

    header.querySelectorAll('.search-mode').forEach((button) =>
    {
        button.addEventListener('click', () =>
        {
            mode = button.dataset.mode;
            header.querySelectorAll('.search-mode').forEach((item) =>
            {
                item.classList.toggle('active', item === button);
            });
            run().catch(reportError);
        });
    });

    input.addEventListener('input', () =>
    {
        if(timer !== null)
        {
            clearTimeout(timer);
        }

        timer = setTimeout(() =>
        {
            timer = null;
            run().catch(reportError);
        }, 320);
    });

    input.addEventListener('keydown', (event) =>
    {
        if(event.key === 'Enter')
        {
            if(timer !== null)
            {
                clearTimeout(timer);
                timer = null;
            }

            run().catch(reportError);
        }
    });

    async function run()
    {
        const query = input.value.trim();
        const current = ++seq;

        if(query.length === 0)
        {
            list.innerHTML = '';
            status.textContent = '';
            return;
        }

        status.textContent = '搜索中…';

        try
        {
            const result = await request('project.search', { query, mode });

            ///输入变化后旧请求的应答直接丢弃
            if(current !== seq)
            {
                return;
            }

            render(result);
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

    ///被折叠的文件；同一关键字下重复渲染时保持折叠状态
    const collapsedFiles = new Set();
    let lastQueryKey = '';

    function render(result)
    {
        const results = (result && result.results) || [];
        const truncated = Boolean(result && result.truncated);
        const queryKey = `${mode}:${input.value.trim()}`;
        ///关键字本身，用于在编辑器内高亮所有命中
        const keyword = input.value.trim();

        ///换关键字或模式时重置折叠状态
        if(queryKey !== lastQueryKey)
        {
            lastQueryKey = queryKey;
            collapsedFiles.clear();
        }

        list.innerHTML = '';

        status.textContent = results.length === 0
            ? '没有匹配结果'
            : `${results.length} 个结果${truncated ? '（已截断）' : ''}`;

        ///文件名搜索每个文件只有一条命中，平铺即可
        if(mode === 'name')
        {
            results.forEach((item) =>
            {
                list.appendChild(createResultRow(item.name, item.relPath, item, item.name));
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

            const head = document.createElement('button');
            head.type = 'button';
            head.className = 'search-group-head';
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

            head.append(chevron, iconEl, nameEl, dirEl, countEl);
            group.appendChild(head);

            const body = document.createElement('div');
            body.className = 'search-group-body';
            body.classList.toggle('hidden', ! open);

            items.forEach((item) =>
            {
                body.appendChild(createResultRow(item.text || '(空行)', `行 ${item.line}`, item, undefined, keyword));
            });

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

            list.appendChild(group);
        });
    }

    function createResultRow(titleText, subText, item, fileName, keyword)
    {
        const row = document.createElement('button');
        row.type = 'button';
        row.className = 'search-result';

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
        titleLabel.textContent = titleText;
        title.appendChild(titleLabel);

        const sub = document.createElement('div');
        sub.className = 'search-result-sub';
        sub.textContent = subText;

        row.appendChild(title);
        row.appendChild(sub);

        ///阻止冒泡，避免被文档级 mousedown 处理
        row.addEventListener('mousedown', (event) => event.stopPropagation());
        row.addEventListener('click', () =>
        {
            Promise.resolve(onOpenResult(item.relPath, item.line || 1, item.column || 1, keyword || ''))
                .catch(reportError);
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
