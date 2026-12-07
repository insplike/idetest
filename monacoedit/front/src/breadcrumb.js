///路径面包屑：显示「工程名 › 目录 › 文件名」
///Monaco 原生面包屑只有文件名，这里补上目录层级；左键在段下方弹出目录内容，可切换同级文件
import { request } from './host.js';
import { setiGlyphHtml } from './seti.js';
import { detectLanguage } from './language.js';
import { TREE_FOLDER_SVG } from './tree.js';

export function createBreadcrumb(container, { onOpenFile } = {})
{
    container.classList.add('breadcrumb');

    let root = '';
    let path = '';
    let menu = null;

    ///异步拉取目录与快速点击时，用令牌丢弃过期结果
    let menuToken = 0;

    function normalize(value)
    {
        return String(value || '').replace(/\\/g, '/').replace(/\/+$/, '');
    }

    ///绝对路径转工程内相对路径；不在工程内返回空串
    function relativeOf(absolute)
    {
        const rootPath = normalize(root);
        const value = normalize(absolute);
        if(! rootPath || ! value.toLowerCase().startsWith(`${rootPath.toLowerCase()}/`))
        {
            return '';
        }
        return value.slice(rootPath.length + 1);
    }

    ///把当前文件路径拆成面包屑段：工程名、各级目录、文件名
    function buildSegments()
    {
        const absolute = normalize(path);
        if(! absolute)
        {
            return [];
        }

        const segments = [];
        const rootPath = normalize(root);

        if(rootPath && absolute.toLowerCase().startsWith(`${rootPath.toLowerCase()}/`))
        {
            segments.push({
                name: rootPath.split('/').pop(),
                absolute: rootPath,
                isDir: true,
                relPath: '',
            });

            const parts = absolute.slice(rootPath.length + 1).split('/').filter(Boolean);
            let current = rootPath;
            parts.forEach((name, index) =>
            {
                current = `${current}/${name}`;
                segments.push({
                    name,
                    absolute: current,
                    isDir: index !== parts.length - 1,
                    relPath: current.slice(rootPath.length + 1),
                });
            });
        }
        else
        {
            ///工程外或未打开工程：只显示文件名
            segments.push({
                name: absolute.split('/').pop(),
                absolute,
                isDir: false,
                relPath: '',
            });
        }

        return segments;
    }

    function closeMenu()
    {
        menuToken += 1;

        if(menu)
        {
            menu.remove();
            menu = null;
        }
    }

    function makeOption(name, isDir, active, onActivate)
    {
        const row = document.createElement('button');
        row.type = 'button';
        row.className = 'breadcrumb-option';
        row.classList.toggle('active', Boolean(active));

        const icon = document.createElement('span');
        icon.className = 'tree-item-icon';
        if(isDir)
        {
            icon.classList.add('dir');
            icon.innerHTML = TREE_FOLDER_SVG;
        }
        else
        {
            icon.innerHTML = setiGlyphHtml(name, detectLanguage(name));
        }
        row.appendChild(icon);

        const label = document.createElement('span');
        label.className = 'breadcrumb-option-label';
        label.textContent = name;
        row.appendChild(label);

        row.addEventListener('click', (event) =>
        {
            event.preventDefault();
            event.stopPropagation();
            onActivate();
        });

        return row;
    }

    ///在指定面包屑段下方列出目录内容：文件夹继续下钻，文件点击打开
    async function openMenu(anchor, dirRel)
    {
        closeMenu();

        const token = ++menuToken;
        let entries = [];

        try
        {
            const result = await request('dir.list', { relPath: dirRel });
            entries = result.entries || [];
        }
        catch(error)
        {
            return;
        }

        if(token !== menuToken)
        {
            return;
        }

        const body = document.createElement('div');
        body.className = 'breadcrumb-options';

        ///非工程根目录时提供返回上一级
        if(dirRel)
        {
            const parentRel = dirRel.includes('/') ? dirRel.slice(0, dirRel.lastIndexOf('/')) : '';
            const up = makeOption('..', true, false, () => openMenu(anchor, parentRel));
            up.classList.add('parent');
            body.appendChild(up);
        }

        const currentRel = relativeOf(path);
        entries.forEach((entry) =>
        {
            body.appendChild(makeOption(entry.name, entry.isDir,
                ! entry.isDir && entry.relPath === currentRel,
                () =>
                {
                    if(entry.isDir)
                    {
                        openMenu(anchor, entry.relPath);
                        return;
                    }

                    closeMenu();
                    if(onOpenFile)
                    {
                        Promise.resolve(onOpenFile(entry.relPath)).catch(() => {});
                    }
                }));
        });

        menu = document.createElement('div');
        menu.className = 'breadcrumb-menu';
        menu.appendChild(body);
        document.body.appendChild(menu);

        const rect = anchor.getBoundingClientRect();
        menu.style.left = `${Math.max(4, Math.min(rect.left, window.innerWidth - 288))}px`;
        menu.style.top = `${rect.bottom + 2}px`;
    }

    ///菜单内按下时阻止冒泡，避免文档级监听抢先关闭
    document.addEventListener('mousedown', (event) =>
    {
        if(menu && ! menu.contains(event.target))
        {
            closeMenu();
        }
    });

    document.addEventListener('keydown', (event) =>
    {
        if(event.key === 'Escape')
        {
            closeMenu();
        }
    });

    function render()
    {
        closeMenu();
        container.innerHTML = '';

        const segments = buildSegments();
        if(segments.length === 0)
        {
            container.classList.add('is-empty');
            return;
        }
        container.classList.remove('is-empty');

        segments.forEach((segment, index) =>
        {
            const item = document.createElement('span');
            item.className = 'breadcrumb-item';
            item.title = segment.absolute;

            if(index === segments.length - 1)
            {
                item.classList.add('current');
            }

            ///非目录（文件）前面显示 Seti 图标
            if(! segment.isDir)
            {
                const icon = document.createElement('span');
                icon.className = 'breadcrumb-icon';
                icon.innerHTML = setiGlyphHtml(segment.name, detectLanguage(segment.name));
                item.appendChild(icon);
            }

            item.appendChild(document.createTextNode(segment.name));

            ///点目录看其内容，点文件看同级文件；工程外的单文件名不弹菜单
            const isExternalFile = ! segment.isDir && ! segment.relPath && segments.length === 1;
            if(! isExternalFile)
            {
                const dirRel = segment.isDir
                    ? segment.relPath
                    : segments[segments.length - 2].relPath;

                item.addEventListener('mousedown', (event) =>
                {
                    if(event.button !== 0)
                    {
                        return;
                    }

                    event.preventDefault();
                    event.stopPropagation();
                    openMenu(item, dirRel);
                });
            }

            container.appendChild(item);
        });

        ///路径过长时默认滚到末尾，保证文件名始终可见
        container.scrollLeft = container.scrollWidth;
    }

    function setProject(value)
    {
        root = value || '';
        render();
    }

    function setPath(value)
    {
        path = value || '';
        render();
    }

    return { setProject, setPath };
}
