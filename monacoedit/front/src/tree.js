///文件树：懒加载 dir.list，支持右键菜单（新建/重命名/删除/定位）、刷新与目录变更增量更新
import { request } from './host.js';
import { alertMessage, confirmDelete, confirmReplace, promptText } from './modal.js';
import { clearExternalDropHighlight, getExternalDragPaths, isExternalFileDrag, resetExternalDrag } from './externaldrag.js';
import { setiGlyphHtml } from './seti.js';
import { detectLanguage } from './language.js';

function parentOf(relPath)
{
    const index = relPath.lastIndexOf('/');
    return index < 0 ? '' : relPath.slice(0, index);
}

function reportError(error)
{
    console.error(error && error.message ? error.message : error);
}

///目录展开箭头 / 文件夹图标；文件图标使用 Seti-UI 映射（见 seti.js）
const TREE_CHEVRON_SVG = '<svg viewBox="0 0 16 16" width="14" height="14" fill="none"'
    + ' stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round">'
    + '<path d="M6 3.5L10.5 8L6 12.5"/></svg>';

export const TREE_FOLDER_SVG = '<svg viewBox="0 0 16 16" width="16" height="16" fill="currentColor">'
    + '<path d="M1.5 3.4c0-.5.4-.9.9-.9h3.4l1.4 1.6h6.4c.5 0 .9.4.9.9v7.6c0 .5-.4.9-.9.9H2.4c-.5 0-.9-.4-.9-.9z"/></svg>';

export function createFileTree(container, { onOpenFile, onRenamed, onDeleted, onForget })
{
    container.classList.add('file-tree');

    const header = document.createElement('div');
    header.className = 'tree-header';
    header.innerHTML = '<span class="tree-title">未打开工程</span>'
        + '<span class="tree-actions">'
        + '<button class="tree-refresh" type="button" title="刷新">⟳</button>'
        + '<button class="tree-open" type="button">打开文件夹</button>'
        + '<button class="tree-close" type="button" title="关闭目录" hidden>✕</button>'
        + '</span>';
    container.appendChild(header);

    const body = document.createElement('div');
    body.className = 'tree-body';
    container.appendChild(body);

    ///已渲染目录：relPath -> { host, depth, expanded }，用于刷新与增量更新
    const dirNodes = new Map();

    ///已展开目录集合：刷新重建 DOM 后据此恢复展开状态
    const expandedDirs = new Set();

    ///同一目录的并发加载：只允许最后一次结果落地，避免旧响应覆盖新 DOM
    const loadTokens = new Map();

    ///当前高亮的行：同一时间只保留一个选中行
    let selectedRow = null;

    ///当前工程根：外部文件拖入复制时需要判断工程是否已打开
    let projectRoot = '';

    ///外部文件拖入时高亮的行（目录行，或 null 表示工程根）
    let dropRow = null;

    header.querySelector('.tree-open').addEventListener('click', () =>
    {
        request('project.openDialog').catch(reportError);
    });

    header.querySelector('.tree-refresh').addEventListener('click', () =>
    {
        refresh('');
    });

    ///关闭当前工程：宿主会推 project.closed，主界面据此清空工程相关状态
    header.querySelector('.tree-close').addEventListener('click', () =>
    {
        request('project.close').catch(reportError);
    });

    body.addEventListener('contextmenu', (event) =>
    {
        event.preventDefault();
        showContextMenu(event.clientX, event.clientY, null);
    });

    ///拉取一层子项并渲染到 host 下
    async function loadDir(relPath, host, depth)
    {
        const token = (loadTokens.get(relPath) || 0) + 1;
        loadTokens.set(relPath, token);

        const result = await request('dir.list', { relPath });

        if(loadTokens.get(relPath) !== token)
        {
            return;
        }

        const entries = result.entries || [];

        ///结构完全一致且该 host 已渲染过时保留现状（展开的目录不会闪一下）
        ///指纹存在 host 自身：父目录重绘会换新 host，旧指纹不会误命中空容器
        const signature = entries.map((entry) => `${entry.name}|${entry.isDir ? 'd' : 'f'}`).join(';');
        if(host.dataset.treeSignature === signature)
        {
            return;
        }

        ///该目录下的旧节点已失效，清掉引用，展开时再重新建立
        Array.from(dirNodes.keys()).forEach((key) =>
        {
            if(key === relPath || isUnder(key, relPath))
            {
                dirNodes.delete(key);
            }
        });

        host.innerHTML = '';
        dirNodes.set(relPath, { host, depth, expanded: true });
        const dirRows = renderEntries(host, result.entries || [], depth);

        ///渲染完成后写入指纹，避免渲染异常时被误判为已加载
        host.dataset.treeSignature = signature;

        ///清理已不存在目录的展开记录，并恢复仍然存在的子目录
        expandedDirs.forEach((key) =>
        {
            if(parentOf(key) === relPath && ! dirRows.has(key))
            {
                expandedDirs.delete(key);
            }
        });

        for(const [childPath, info] of dirRows)
        {
            ///恢复过程中若该目录已被更新的一次加载接管，停止操作旧 DOM
            if(loadTokens.get(relPath) !== token)
            {
                return;
            }

            if(expandedDirs.has(childPath))
            {
                ///depth 是该层子项的深度，toggleDir 内部会再 +1
                await toggleDir(childPath, info.row, depth);
            }
        }
    }

    function isUnder(relPath, ancestor)
    {
        return ancestor === '' ? relPath !== '' : relPath.startsWith(`${ancestor}/`);
    }

    function renderEntries(host, entries, depth)
    {
        const dirRows = new Map();

        if(entries.length === 0)
        {
            const empty = document.createElement('div');
            empty.className = 'tree-empty';
            empty.textContent = '(空目录)';
            host.appendChild(empty);
            return dirRows;
        }

        entries.forEach((entry) =>
        {
            const row = document.createElement('div');
            row.className = 'tree-row';
            row.style.paddingLeft = `${10 + depth * 14}px`;
            row.dataset.relPath = entry.relPath;
            row.dataset.isDir = entry.isDir ? '1' : '';

            const chevron = document.createElement('span');
            chevron.className = 'tree-chevron';
            if(entry.isDir)
            {
                chevron.innerHTML = TREE_CHEVRON_SVG;
            }
            else
            {
                ///文件没有箭头，保留占位保证图标对齐
                chevron.classList.add('empty');
            }
            row.appendChild(chevron);

            const icon = document.createElement('span');
            icon.className = 'tree-item-icon';
            if(entry.isDir)
            {
                icon.classList.add('dir');
                icon.innerHTML = TREE_FOLDER_SVG;
            }
            else
            {
                icon.innerHTML = setiGlyphHtml(entry.name, detectLanguage(entry.name));
            }
            row.appendChild(icon);

            const label = document.createElement('span');
            label.className = 'tree-label';
            label.textContent = entry.name;
            row.appendChild(label);

            host.appendChild(row);

            row.addEventListener('contextmenu', (event) =>
            {
                event.preventDefault();
                event.stopPropagation();
                showContextMenu(event.clientX, event.clientY, entry);
            });

            if(entry.isDir)
            {
                dirNodes.set(entry.relPath, { host: null, depth: depth + 1, expanded: false });
                dirRows.set(entry.relPath, { row });

                row.addEventListener('click', () =>
                {
                    toggleDir(entry.relPath, row, depth).catch(reportError);
                });
            }
            else
            {
                row.addEventListener('click', () =>
                {
                    selectRow(row);
                    onOpenFile(entry.relPath).catch(reportError);
                });
            }
        });

        return dirRows;
    }

    async function toggleDir(relPath, row, depth)
    {
        const node = dirNodes.get(relPath) || { host: null, depth: depth + 1, expanded: false };
        dirNodes.set(relPath, node);

        node.expanded = ! node.expanded;
        row.classList.toggle('expanded', node.expanded);

        if(node.expanded)
        {
            expandedDirs.add(relPath);
        }
        else
        {
            expandedDirs.delete(relPath);

            ///折叠期间内容可能变化：作废指纹，展开时重新读取
            if(node.host)
            {
                delete node.host.dataset.treeSignature;
            }
        }

        if(node.expanded)
        {
            if(! node.host)
            {
                node.host = document.createElement('div');
                node.host.className = 'tree-children';
                row.after(node.host);
            }

            ///host 可能是父目录重绘后留下的空容器：没有渲染指纹就重新加载
            if(! node.host.dataset.treeSignature && ! node.loading)
            {
                node.loading = true;

                try
                {
                    await loadDir(relPath, node.host, depth + 1);
                }
                catch(error)
                {
                    node.host.textContent = '读取失败';
                    reportError(error);
                }
                finally
                {
                    node.loading = false;
                }
            }
        }

        if(node.host)
        {
            node.host.style.display = node.expanded ? '' : 'none';
        }
    }

    ///按相对路径查找已渲染的行
    function findRow(relPath)
    {
        const escaped = typeof CSS !== 'undefined' && CSS.escape ? CSS.escape(relPath) : relPath;
        return body.querySelector(`.tree-row[data-rel-path="${escaped}"]`);
    }

    ///高亮并滚动到指定行
    function selectRow(row)
    {
        if(! row)
        {
            return;
        }

        if(selectedRow && selectedRow !== row)
        {
            selectedRow.classList.remove('selected');
        }

        selectedRow = row;
        row.classList.add('selected');
        row.scrollIntoView({ block: 'nearest' });
    }

    ///展开祖先目录并定位到指定文件（恢复工作区后定位上次激活的标签）
    async function reveal(relPath)
    {
        const target = String(relPath || '');
        if(! target)
        {
            return;
        }

        ///根层可能还在首次加载，先等它完成
        await loadDir('', body, 0);

        const parts = target.split('/');

        ///逐级展开祖先目录；任一层不存在就放弃定位
        for(let index = 1; index < parts.length; index++)
        {
            const dirPath = parts.slice(0, index).join('/');
            const node = dirNodes.get(dirPath);
            const row = findRow(dirPath);

            if(! node || ! row)
            {
                return;
            }

            if(! node.expanded)
            {
                await toggleDir(dirPath, row, node.depth - 1);
            }
        }

        selectRow(findRow(target));
    }

    ///重新加载某个已渲染目录（外部变更与增删改后调用）
    function refresh(relPath)
    {
        const key = relPath || '';
        const node = dirNodes.get(key);

        if(! node)
        {
            return Promise.resolve();
        }

        ///根目录始终刷新；子目录折叠时不预加载，只作废指纹，展开时重新读取
        if(key !== '' && ! node.expanded)
        {
            if(node.host)
            {
                delete node.host.dataset.treeSignature;
            }
            return Promise.resolve();
        }

        if(! node.host)
        {
            return Promise.resolve();
        }

        return loadDir(key, node.host, node.depth).catch(reportError);
    }

    ///------------- 外部文件拖入：复制到悬停目录 -------------

    ///根据悬停位置确定目标目录：目录行=自身，文件行=父目录，空白=工程根
    function resolveDropDir(target)
    {
        const row = target && target.closest ? target.closest('.tree-row') : null;
        if(! row)
        {
            return '';
        }

        return row.dataset.isDir === '1' ? row.dataset.relPath : parentOf(row.dataset.relPath);
    }

    ///落点提示：高亮目标目录行，落在空白处时高亮整个树区域
    function setDropHighlight(target)
    {
        const hovered = target && target.closest ? target.closest('.tree-row') : null;
        let row = null;

        if(hovered)
        {
            row = hovered.dataset.isDir === '1'
                ? hovered
                : (findRow(parentOf(hovered.dataset.relPath)) || hovered);
        }

        body.classList.toggle('drop-target-root', ! row);

        if(dropRow === row)
        {
            return;
        }

        if(dropRow)
        {
            dropRow.classList.remove('drop-target');
        }

        dropRow = row;
        if(dropRow)
        {
            dropRow.classList.add('drop-target');
        }
    }

    function clearDropHighlight()
    {
        if(dropRow)
        {
            dropRow.classList.remove('drop-target');
            dropRow = null;
        }

        body.classList.remove('drop-target-root');
    }

    container.addEventListener('dragover', (event) =>
    {
        if(! isExternalFileDrag(event))
        {
            return;
        }

        event.preventDefault();
        event.stopPropagation();
        if(event.dataTransfer)
        {
            event.dataTransfer.dropEffect = 'copy';
        }

        clearExternalDropHighlight();
        dropRow = null;
        setDropHighlight(event.target);
    });

    container.addEventListener('dragleave', (event) =>
    {
        if(isExternalFileDrag(event) && ! container.contains(event.relatedTarget))
        {
            clearDropHighlight();
        }
    });

    container.addEventListener('drop', (event) =>
    {
        if(! isExternalFileDrag(event))
        {
            return;
        }

        event.preventDefault();
        event.stopPropagation();
        clearDropHighlight();

        const dirRel = resolveDropDir(event.target);
        const paths = getExternalDragPaths();
        resetExternalDrag();

        dropExternal(dirRel, paths).catch(reportError);
    });

    ///名称冲突检测：源路径的末级名称与目标目录已有条目重名时收集（保持拖入顺序）
    async function findConflicts(dirRel, paths)
    {
        const result = await request('dir.list', { relPath: dirRel });
        const existing = new Set((result.entries || []).map((entry) => entry.name));

        const conflicts = [];
        paths.forEach((path) =>
        {
            const parts = String(path).split(/[\\/]/).filter(Boolean);
            const name = parts.length > 0 ? parts[parts.length - 1] : '';
            if(name && existing.has(name) && ! conflicts.includes(name))
            {
                conflicts.push(name);
            }
        });

        return conflicts;
    }

    ///把外部文件/文件夹复制到工程内指定目录
    async function dropExternal(dirRel, paths)
    {
        if(! projectRoot)
        {
            alertMessage({ title: '复制失败', message: '尚未打开工程' });
            return;
        }

        if(paths.length === 0)
        {
            return;
        }

        try
        {
            ///目标目录已有同名项时，询问替换还是保留两者
            let overwrite = false;
            const conflicts = await findConflicts(dirRel, paths);
            if(conflicts.length > 0)
            {
                const choice = await confirmReplace({
                    title: '文件已存在',
                    message: `目标目录已存在以下同名项目：\n${conflicts.join('\n')}\n\n`
                        + '替换会删除已存在的同名项目，保留两者将自动重命名新复制的内容。',
                });

                if(! choice)
                {
                    return;
                }

                overwrite = choice === 'replace';
            }

            const result = await request('file.copyInto', { dirRelPath: dirRel, paths, overwrite });
            const entries = result.entries || [];
            const failures = result.failures || [];

            ///目标目录折叠时先展开，保证复制结果可见
            const node = dirNodes.get(dirRel);
            const row = dirRel ? findRow(dirRel) : null;
            if(node && ! node.expanded && row)
            {
                await toggleDir(dirRel, row, node.depth - 1);
            }

            await refresh(dirRel);

            if(entries.length === 1)
            {
                selectRow(findRow(entries[0].relPath));
            }

            if(failures.length > 0)
            {
                alertMessage({
                    title: '部分文件复制失败',
                    message: failures.map((item) => `${item.path}：${item.message}`).join('\n'),
                });
            }
        }
        catch(error)
        {
            alertMessage({ title: '复制失败', message: error.message || String(error) });
        }
    }

    async function createEntry(relDir, isDir)
    {
        const name = await promptText({
            title: isDir ? '新建文件夹' : '新建文件',
            message: relDir ? `位置：${relDir}` : '位置：工程根目录',
            value: isDir ? '' : 'untitled.lua',
        });

        if(! name)
        {
            return;
        }

        const dirPath = relDir || '';

        try
        {
            await request('file.create', { relDir, name, isDir });

            ///新建在折叠的子目录下时先展开，保证新项能显示出来
            const node = dirNodes.get(dirPath);
            const row = dirPath ? findRow(dirPath) : null;

            if(node && ! node.expanded && row)
            {
                await toggleDir(dirPath, row, node.depth - 1);
            }

            await refresh(dirPath);

            const relPath = dirPath ? `${dirPath}/${name}` : name;
            selectRow(findRow(relPath));
        }
        catch(error)
        {
            alertMessage({ title: '新建失败', message: error.message || String(error) });
        }
    }

    async function renameEntry(entry)
    {
        const name = await promptText({
            title: '重命名',
            message: entry.relPath,
            value: entry.name,
        });

        if(! name || name === entry.name)
        {
            return;
        }

        try
        {
            const result = await request('file.rename', {
                relPath: entry.relPath,
                newName: name,
            });

            refresh(parentOf(entry.relPath));

            if(onRenamed)
            {
                onRenamed(result.oldPath, result.path);
            }
        }
        catch(error)
        {
            alertMessage({ title: '重命名失败', message: error.message || String(error) });
        }
    }

    async function trashEntry(entry)
    {
        const action = await confirmDelete({
            title: '删除',
            message: `请确认删除动作：“${entry.name}”`,
        });

        ///取消则不删除：标签、文档树与记忆都保持原样
        if(! action)
        {
            return;
        }

        try
        {
            const result = await request('file.trash', {
                relPath: entry.relPath,
                ///“完全删除”直接删除，不放入回收站
                permanent: action === 'delete',
            });
            refresh(parentOf(entry.relPath));

            if(onForget)
            {
                onForget(entry.relPath);
            }

            if(onDeleted)
            {
                onDeleted(result.path);
            }
        }
        catch(error)
        {
            alertMessage({ title: '删除失败', message: error.message || String(error) });
        }
    }

    function revealEntry(entry)
    {
        request('file.reveal', { relPath: entry.relPath }).catch((error) =>
        {
            alertMessage({ title: '定位失败', message: error.message || String(error) });
        });
    }

    ///右键菜单
    let contextMenu = null;

    function closeContextMenu()
    {
        if(contextMenu)
        {
            contextMenu.remove();
            contextMenu = null;
        }
    }

    function showContextMenu(x, y, entry)
    {
        closeContextMenu();

        const items = [];

        if(! entry || entry.isDir)
        {
            const relDir = entry ? entry.relPath : '';
            items.push({ label: '新建文件', run: () => createEntry(relDir, false) });
            items.push({ label: '新建文件夹', run: () => createEntry(relDir, true) });
            items.push({ label: '刷新', run: () => refresh(relDir) });
        }

        if(entry)
        {
            if(! entry.isDir)
            {
                items.push({ label: '打开', run: () => onOpenFile(entry.relPath) });
            }

            items.push({ label: '重命名', run: () => renameEntry(entry) });
            items.push({ label: '删除', run: () => trashEntry(entry) });
            items.push({ label: '在资源管理器中显示', run: () => revealEntry(entry) });
        }

        if(items.length === 0)
        {
            return;
        }

        const menu = document.createElement('div');
        menu.className = 'context-menu';
        contextMenu = menu;

        ///CEF 下 click 不可靠：按下时先保住菜单，松开(mouseup)再执行，符合菜单交互习惯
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

            const item = items[Number(button.dataset.index)];
            closeContextMenu();

            if(item)
            {
                Promise.resolve(item.run()).catch(reportError);
            }
        }

        ///按下阶段阻止冒泡，避免文档级监听在 mouseup 之前把菜单关掉
        menu.addEventListener('mousedown', (event) => event.stopPropagation());
        menu.addEventListener('mouseup', activate);
        ///click 作为兜底（与 mouseup 共用 activated 标记，不会重复执行）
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

    ///工程切换后重绘根层
    function setProject(project)
    {
        const title = header.querySelector('.tree-title');
        const closeButton = header.querySelector('.tree-close');
        dirNodes.clear();
        expandedDirs.clear();
        loadTokens.clear();
        selectedRow = null;
        projectRoot = project && project.root ? project.root : '';
        clearDropHighlight();
        body.innerHTML = '';
        delete body.dataset.treeSignature;

        ///只有打开了工程才显示关闭按钮
        closeButton.hidden = ! project || ! project.root;

        if(! project || ! project.root)
        {
            title.textContent = '未打开工程';
            return;
        }

        title.textContent = project.name || project.root;
        loadDir('', body, 0).catch(reportError);
    }

    return { setProject, refresh, reveal };
}
