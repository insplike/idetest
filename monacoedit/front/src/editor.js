///编辑器会话：多标签文档（每个文件独立 Monaco Model）+ 脏状态与光标同步
import { request } from './host.js';
import { confirmAction } from './modal.js';
import { createQuickPick } from './quickpick.js';
import { detectLanguage, defaultFileName, imageMime } from './language.js';

///宿主接口集中定义：方法名和参数结构只在这里出现一次，便于查看与修改
const hostApi = {
    openDialog: () => request('file.openDialog'),
    ///按绝对路径打开任意文件（最近文件使用，不受工程范围限制）
    openPath: (path) => request('file.openPath', { path }),
    read: (relPath) => request('file.read', { relPath }),
    ///图片预览：按工程内相对路径读取 base64
    readImage: (relPath) => request('file.readImage', { relPath }),
    ///外部变更重载：按绝对路径读取（宿主仍会校验是否在工程内）
    readPath: (path) => request('file.read', { path }),
    ///二进制「仍然打开」：无视二进制判定，按文本强制解码
    readForce: (path) => request('file.read', /^[A-Za-z]:[\\/]/.test(path)
        ? { path, force: true }
        : { relPath: path, force: true }),
    save: (payload) => request('file.save', payload),
    saveAs: (payload) => request('file.saveAs', payload),
    activate: (payload) => request('editor.activate', payload),
    dirty: (dirty) => request('editor.dirty', { dirty }),
    cursor: (line, column) => request('editor.cursor', { line, column }),
};

function baseName(path)
{
    const index = Math.max(path.lastIndexOf('/'), path.lastIndexOf('\\'));
    return index >= 0 ? path.slice(index + 1) : path;
}

function warn(error)
{
    console.warn(error && error.message ? error.message : error);
}

export function createEditorSession(monaco, container, tabBar, { onDocOpened = null } = {})
{
    const editor = monaco.editor.create(container, {
        value: '',
        language: 'plaintext',
        theme: 'vs-dark',
        automaticLayout: true,
        fontSize: 14,
        tabSize: 4,
        insertSpaces: true,
        detectIndentation: false,
        minimap: { enabled: true },
        ///目录层级由自定义面包屑（breadcrumb.js）提供，关闭原生仅含文件名的版本
        breadcrumbs: { enabled: false },
        scrollBeyondLastLine: false,
        renderWhitespace: 'selection',
        smoothScrolling: true,
        cursorBlinking: 'smooth',
        fontFamily: "'Cascadia Mono', Consolas, 'Courier New', monospace",
        largeFileOptimizations: true,
        wordBasedSuggestions: true,
    });

    ///初始空 Model 由第一个标签接管，直接丢弃以免泄漏
    const initialModel = editor.getModel();
    editor.setModel(null);
    if(initialModel)
    {
        initialModel.dispose();
    }

    ///图片预览层：盖在编辑器上，图片标签激活时显示
    const imageView = document.createElement('div');
    imageView.className = 'image-preview hidden';
    const imageEl = document.createElement('img');
    imageEl.alt = '';
    imageView.appendChild(imageEl);
    container.appendChild(imageView);

    ///二进制等不可编辑文件：不开编辑器模型，只盖一层提示
    const binaryView = document.createElement('div');
    binaryView.className = 'binary-preview hidden';
    const binaryTitle = document.createElement('div');
    binaryTitle.className = 'binary-preview-title';
    binaryTitle.textContent = '无法在编辑器中显示该文件';
    const binaryDetail = document.createElement('div');
    binaryDetail.className = 'binary-preview-detail';
    const binaryPath = document.createElement('div');
    binaryPath.className = 'binary-preview-path';
    const binaryOpen = document.createElement('button');
    binaryOpen.type = 'button';
    binaryOpen.className = 'binary-preview-open';
    binaryOpen.textContent = '仍然打开';
    binaryView.append(binaryTitle, binaryDetail, binaryPath, binaryOpen);
    container.appendChild(binaryView);

    let binaryDoc = null;

    const quickPick = createQuickPick();

    binaryOpen.addEventListener('click', () =>
    {
        if(! binaryDoc)
        {
            return;
        }

        ///像 VS Code 的「打开方式」：顶部弹出可搜索的编辑器列表
        quickPick.open(
            {
                placeholder: '选择打开方式…',
                items: [
                    {
                        id: 'text',
                        label: '文本编辑器',
                        description: '忽略二进制判定，按文本强制解码',
                    },
                ],
            },
            (item) =>
            {
                if(item.id === 'text')
                {
                    openBinaryAnyway(binaryDoc);
                }
            });
    });

    ///提示层「仍然打开」：忽略二进制限制，强制解码后替换当前标签
    let binaryOpening = false;

    async function openBinaryAnyway(doc)
    {
        if(! doc || doc.kind !== 'binary' || ! doc.path || binaryOpening)
        {
            return;
        }

        binaryOpening = true;

        try
        {
            const file = await hostApi.readForce(doc.path);

            ///占位标签的 id 可能来自相对路径或绝对路径，统一按路径清掉所有占位，
            ///否则 openFile 的“同路径已存在”分支会复用占位文档，界面停在提示层
            docs.forEach((other, key) =>
            {
                if(other === doc || (file.path && other.path === file.path))
                {
                    docs.delete(key);
                }
            });

            ///强制下一次 activate 走完整分支（重建模型/隐藏提示层）
            if(! docs.has(activeId))
            {
                activeId = null;
            }

            openFile(file);
        }
        catch(error)
        {
            binaryDetail.textContent = error && error.message
                ? error.message
                : '无法以文本方式打开该文件';
        }
        finally
        {
            binaryOpening = false;
        }
    }

    function showBinary(doc)
    {
        binaryDoc = doc && doc.kind === 'binary' ? doc : null;

        if(binaryDoc)
        {
            binaryDetail.textContent = doc.message || '二进制文件不支持预览';
            binaryPath.textContent = doc.path || '';
            binaryView.classList.remove('hidden');
        }
        else
        {
            binaryView.classList.add('hidden');
        }
    }

    function showImage(doc)
    {
        if(doc && doc.kind === 'image')
        {
            imageEl.src = doc.dataUrl;
            imageEl.alt = doc.name;
            imageView.classList.remove('hidden');
        }
        else
        {
            imageEl.removeAttribute('src');
            imageView.classList.add('hidden');
        }
    }

    const docs = new Map();
    let activeId = null;
    let untitledSeq = 0;
    let stateListener = null;
    let restoring = false;
    ///Lua 语言服务桥（由 main.js 注入）
    let lsp = null;

    function isLuaModel(model)
    {
        return !! (model && ! model.isDisposed() && model.getLanguageId() === 'lua');
    }

    ///立即把最新内容同步给 LSP（保存前 / 关闭前调用）
    function flushLspChange(doc)
    {
        if(! doc || ! lsp)
        {
            return;
        }

        if(doc.lspTimer)
        {
            clearTimeout(doc.lspTimer);
            doc.lspTimer = null;
        }

        lsp.changeDocument(doc.model);
    }

    ///编辑防抖：300ms 内只发一次全量 didChange
    function scheduleLspChange(doc)
    {
        if(! lsp || ! isLuaModel(doc.model))
        {
            return;
        }

        if(doc.lspTimer)
        {
            clearTimeout(doc.lspTimer);
        }

        doc.lspTimer = setTimeout(() =>
        {
            doc.lspTimer = null;

            if(lsp)
            {
                lsp.changeDocument(doc.model);
            }
        }, 300);
    }

    ///接入语言服务：把已经打开的 Lua 文档补发 didOpen
    function setLsp(bridge)
    {
        lsp = bridge;

        if(! lsp)
        {
            return;
        }

        docs.forEach((doc) =>
        {
            if(doc.model)
            {
                lsp.openDocument(doc.model);
            }
        });
    }

    ///标签/光标变化时通知外部（工作区记忆据此做防抖保存）
    function notifyStateChanged()
    {
        ///恢复过程中标签尚未齐全，先不触发保存
        if(! stateListener || restoring)
        {
            return;
        }

        try
        {
            stateListener();
        }
        catch(error)
        {
            warn(error);
        }
    }

    function activeDoc()
    {
        return docs.get(activeId) || null;
    }

    function renderTabs()
    {
        tabBar.render(
            Array.from(docs.values()).map((doc) => ({
                id: doc.id,
                name: doc.name,
                path: doc.path,
                dirty: doc.dirty,
            })),
            activeId,
        );
    }

    function updateTitle()
    {
        const doc = activeDoc();
        const name = doc ? doc.name : '未命名';
        const pending = doc && doc.dirty ? '* ' : '';
        document.title = `${pending}${name} - Monaco Lua Editor`;
    }

    ///把当前活动文档的路径/编码/换行/脏状态同步给宿主，驱动标题栏与状态栏
    function syncHost(doc)
    {
        hostApi.activate({
            path: doc.path,
            encoding: doc.encoding,
            eol: doc.eol,
            dirty: doc.dirty,
        }).catch(warn);
    }

    function handleContentChanged(doc)
    {
        if(doc.applying)
        {
            return;
        }

        scheduleLspChange(doc);

        const dirty = doc.model.getAlternativeVersionId() !== doc.savedVersionId;
        if(dirty === doc.dirty)
        {
            return;
        }

        doc.dirty = dirty;
        renderTabs();

        if(doc.id === activeId)
        {
            updateTitle();
            hostApi.dirty(dirty).catch(warn);
        }
    }

    function createDoc(file)
    {
        const path = file.path || '';
        const id = path || `untitled:${++untitledSeq}`;
        const uri = path
            ? monaco.Uri.file(path)
            : monaco.Uri.parse(`inmemory://model/${untitledSeq}`);

        ///同一文件被并发打开（如快速双击/连点“仍然打开”）时模型可能已存在，
        ///直接复用并覆盖内容，避免 ModelService 报重复 URI
        let model = monaco.editor.getModel(uri);
        if(model)
        {
            model.setValue(file.content || '');
        }
        else
        {
            model = monaco.editor.createModel(file.content || '', detectLanguage(path), uri);
        }
        const doc = {
            id,
            path,
            name: path ? baseName(path) : '未命名',
            kind: 'text',
            encoding: file.encoding || 'utf-8',
            eol: file.eol || 'lf',
            mtime: Number(file.mtime) || 0,
            model,
            viewState: null,
            savedVersionId: model.getAlternativeVersionId(),
            dirty: false,
            applying: false,
            lspTimer: null,
        };

        ///注意：ITextModel 的事件是 onDidChangeContent，onDidChangeModelContent 属于 editor
        doc.subscription = model.onDidChangeContent(() => handleContentChanged(doc));
        docs.set(id, doc);

        if(lsp)
        {
            lsp.openDocument(model);
        }

        return doc;
    }

    ///图片文档：只读预览，不创建 Monaco Model
    function createImageDoc(file)
    {
        const path = file.path || '';
        const id = path || `image:${++untitledSeq}`;
        const doc = {
            id,
            path,
            name: path ? baseName(path) : '图片',
            kind: 'image',
            mime: file.mime || '',
            dataUrl: `data:${file.mime || 'image/png'};base64,${file.data || ''}`,
            encoding: '',
            eol: '',
            mtime: Number(file.mtime) || 0,
            model: null,
            viewState: null,
            savedVersionId: 0,
            dirty: false,
            applying: false,
            subscription: null,
        };

        docs.set(id, doc);
        return doc;
    }

    ///二进制等无法解析的文件：只保留标签与提示信息，不创建编辑器模型
    function createBinaryDoc(relPath, message)
    {
        const doc = {
            id: relPath,
            path: relPath,
            name: baseName(relPath),
            kind: 'binary',
            message,
            encoding: '',
            eol: '',
            mtime: 0,
            model: null,
            viewState: null,
            savedVersionId: 0,
            dirty: false,
            applying: false,
            subscription: null,
        };

        docs.set(doc.id, doc);
        return doc;
    }

    function markSaved(doc)
    {
        doc.savedVersionId = doc.model.getAlternativeVersionId();
        doc.dirty = false;
        renderTabs();

        if(doc.id === activeId)
        {
            updateTitle();
            hostApi.dirty(false).catch(warn);
        }

        notifyStateChanged();
    }

    ///另存为后路径变化，需要把标签从旧键迁移到新键
    function rekey(doc, newPath)
    {
        if(! newPath || newPath === doc.path)
        {
            return;
        }

        const wasActive = activeId === doc.id;
        docs.delete(doc.id);

        doc.path = newPath;
        doc.id = newPath;
        doc.name = baseName(newPath);
        docs.set(doc.id, doc);

        if(wasActive)
        {
            activeId = doc.id;
        }
    }

    function activate(id)
    {
        const next = docs.get(id);
        if(! next)
        {
            return;
        }

        ///已激活时直接返回；但如果该路径的文档被就地替换（如二进制「仍然打开」
        ///删除占位标签后同一 id 换成文本模型），需要继续重建视图
        if(id === activeId && editor.getModel() === (next.model || null))
        {
            return;
        }

        const current = activeDoc();
        if(current && current.model)
        {
            current.viewState = editor.saveViewState();
            current.cursor = editor.getPosition();
        }

        activeId = id;
        showImage(next);
        showBinary(next);
        editor.setModel(next.model || null);

        if(next.viewState)
        {
            editor.restoreViewState(next.viewState);
        }

        ///恢复工作区时记录的定位：模型就绪后再跳到目标行列
        if(next.restorePosition)
        {
            const position = next.restorePosition;
            next.restorePosition = null;
            editor.setPosition({ lineNumber: position.line, column: position.column });
            editor.revealLineInCenter(position.line);
        }

        editor.focus();
        renderTabs();
        updateTitle();
        syncHost(next);
        notifyStateChanged();
    }

    ///打开或激活一个文档；同一路径只会存在一个标签
    function openFile(file)
    {
        const path = file.path || '';
        if(path && docs.has(path))
        {
            activate(path);
            ///重新激活也算一次使用，用于刷新“最近打开”顺序
            if(onDocOpened)
            {
                onDocOpened(docs.get(path));
            }

            return docs.get(path);
        }

        const doc = file.image
            ? createImageDoc(file)
            : (file.binary
                ? createBinaryDoc(path, file.message || '二进制文件不支持预览')
                : createDoc(file));
        activate(doc.id);

        if(onDocOpened)
        {
            onDocOpened(doc);
        }

        return doc;
    }

    ///菜单/快捷键“打开”：由宿主弹系统文件对话框
    async function open()
    {
        const result = await hostApi.openDialog();
        if(! result || result.cancel)
        {
            return null;
        }

        return openFile(result);
    }

    ///最近文件：按绝对路径打开，可跨工程
    async function openPath(absPath)
    {
        const result = await hostApi.openPath(absPath);
        return openFile(result);
    }

    ///工程文件树点击：按相对路径向宿主请求文件内容（图片走预览接口）
    async function openByRelPath(relPath)
    {
        if(imageMime(relPath))
        {
            const result = await hostApi.readImage(relPath);
            return openFile(Object.assign({}, result, { image: true }));
        }

        try
        {
            const result = await hostApi.read(relPath);
            return openFile(result);
        }
        catch(error)
        {
            ///二进制文件后端会拒绝读取：仍然建一个标签，只显示提示信息
            const message = String(error && error.message ? error.message : error);
            if(message.indexOf('二进制') >= 0 || /binary/i.test(message))
            {
                return openFile({ path: relPath, binary: true, message });
            }

            throw error;
        }
    }

    async function save()
    {
        const doc = activeDoc();
        if(! doc || ! doc.model)
        {
            return null;
        }

        ///未命名文档保存等同另存为
        if(! doc.path)
        {
            return saveAs();
        }

        ///保存前先把最新内容同步给语言服务，避免 didSave 早于 didChange
        flushLspChange(doc);

        const result = await hostApi.save({
            path: doc.path,
            content: doc.model.getValue(),
            encoding: doc.encoding,
            eol: doc.eol,
        });

        rekey(doc, result.path || doc.path);
        doc.mtime = Number(result.mtime) || doc.mtime;
        markSaved(doc);

        if(lsp)
        {
            lsp.saveDocument(doc.model);
        }

        return result;
    }

    async function saveAs()
    {
        const doc = activeDoc();
        if(! doc || ! doc.model)
        {
            return null;
        }

        flushLspChange(doc);

        const result = await hostApi.saveAs({
            suggestedName: doc.path ? baseName(doc.path) : defaultFileName(doc.model.getLanguageId()),
            content: doc.model.getValue(),
            encoding: doc.encoding,
            eol: doc.eol,
        });

        if(! result || result.cancel)
        {
            return null;
        }

        rekey(doc, result.path);
        doc.mtime = Number(result.mtime) || doc.mtime;
        markSaved(doc);

        if(lsp)
        {
            lsp.saveDocument(doc.model);
        }

        return result;
    }

    ///关闭标签：脏文档先确认，关掉最后一个时自动补一个空白标签
    async function close(id)
    {
        const doc = docs.get(id);
        if(! doc)
        {
            return;
        }

        if(doc.dirty)
        {
            const confirmed = await confirmAction({
                title: '未保存',
                message: `“${doc.name}”尚未保存，确定关闭？`,
            });

            if(! confirmed)
            {
                return;
            }
        }

        const wasActive = id === activeId;
        docs.delete(id);

        ///源文件关闭时连带关闭它的预览标签
        const previewId = `preview:${id}`;
        if(docs.has(previewId))
        {
            docs.delete(previewId);
            if(activeId === previewId)
            {
                editor.setModel(null);
                activeId = null;
            }
        }

        if(wasActive)
        {
            editor.setModel(null);
            activeId = null;
        }

        if(doc.lspTimer)
        {
            clearTimeout(doc.lspTimer);
            doc.lspTimer = null;
        }

        if(lsp && doc.model)
        {
            lsp.closeDocument(doc.model);
        }

        if(doc.subscription)
        {
            doc.subscription.dispose();
        }

        if(doc.model)
        {
            doc.model.dispose();
        }

        if(wasActive)
        {
            const remaining = Array.from(docs.keys());
            if(remaining.length > 0)
            {
                activate(remaining[remaining.length - 1]);
            }
            else
            {
                openFile({ path: '', content: '' });
            }
        }
        else
        {
            renderTabs();
        }

        notifyStateChanged();
    }

    ///关闭除指定标签外的其它标签
    async function closeOthers(id)
    {
        for(const docId of Array.from(docs.keys()))
        {
            if(docId !== id)
            {
                await close(docId);
            }
        }
    }

    ///关闭全部标签（最后一个关掉后会自动补一个空白标签）
    async function closeAll()
    {
        for(const docId of Array.from(docs.keys()))
        {
            await close(docId);
        }
    }

    ///文件被重命名后同步标签：旧路径标签切换到新路径
    function renamePath(oldPath, newPath)
    {
        const doc = oldPath ? docs.get(oldPath) : null;
        if(! doc || ! newPath)
        {
            return;
        }

        const wasActive = doc.id === activeId;
        rekey(doc, newPath);
        renderTabs();
        updateTitle();

        if(wasActive)
        {
            syncHost(doc);
        }

        notifyStateChanged();
    }

    ///文件被删除/移入回收站：只关闭干净标签，脏文档保留供另存
    function closeByPath(path)
    {
        const doc = path ? docs.get(path) : null;
        if(! doc || doc.dirty)
        {
            return Promise.resolve();
        }

        return close(doc.id);
    }

    ///外部修改已打开文件：干净文档静默重载，脏文档先确认；mtime 为 0 表示文件已不存在
    async function handleExternalChange(event)
    {
        const path = event && event.path;
        if(! path)
        {
            return;
        }

        const doc = docs.get(path);
        if(! doc)
        {
            return;
        }

        const mtime = Number(event.mtime) || 0;

        if(mtime === 0)
        {
            await closeByPath(path);
            return;
        }

        ///图片标签没有 Model，外部变更不在这里重载
        if(! doc.model)
        {
            return;
        }

        if(mtime === doc.mtime)
        {
            return;
        }

        if(doc.dirty)
        {
            const reload = await confirmAction({
                title: '文件已被外部修改',
                message: `“${doc.name}”在磁盘上已更新，是否重新加载？未保存的修改将丢失。`,
            });

            ///用户选择保留当前内容，记录新 mtime 以免反复提示
            if(! reload)
            {
                doc.mtime = mtime;
                return;
            }
        }

        const file = await hostApi.readPath(path);

        doc.applying = true;
        doc.model.setValue(file.content || '');
        doc.applying = false;

        ///setValue 被 applying 拦下的变更在这里补发
        if(lsp)
        {
            lsp.changeDocument(doc.model);
        }

        doc.savedVersionId = doc.model.getAlternativeVersionId();
        doc.dirty = false;
        doc.mtime = Number(file.mtime) || mtime;
        doc.encoding = file.encoding || doc.encoding;
        doc.eol = file.eol || doc.eol;

        renderTabs();

        if(doc.id === activeId)
        {
            updateTitle();
            hostApi.dirty(false).catch(warn);
            syncHost(doc);
        }
    }

    ///替换前把已打开文档的内容快照交给宿主：宿主只对这些文件回传替换结果，不写盘
    function openFileContents()
    {
        const files = [];
        docs.forEach((doc) =>
        {
            if(doc.path && doc.model)
            {
                files.push({ path: doc.path, content: doc.model.getValue() });
            }
        });
        return files;
    }

    ///把宿主回传的替换结果写回编辑器缓冲区，保持未保存状态（用户 Ctrl+S 才落盘）
    function applyReplaceFiles(files)
    {
        let changed = 0;

        (files || []).forEach((file) =>
        {
            const doc = file && file.path ? docs.get(file.path) : null;
            if(! doc || ! doc.model || typeof file.content !== 'string')
            {
                return;
            }

            if(doc.model.getValue() === file.content)
            {
                return;
            }

            ///整篇替换为一次可撤销编辑；内容变更由 handleContentChanged 计算 dirty
            doc.model.pushEditOperations([], [{
                range: doc.model.getFullModelRange(),
                text: file.content,
            }], () => null);
            ++changed;
        });

        return changed;
    }

    ///导出当前标签与光标快照，供工作区记忆保存
    function getState()
    {
        const tabs = [];
        let activePath = '';

        docs.forEach((doc) =>
        {
            ///图片标签不参与工作区恢复
            if(! doc.path || ! doc.model)
            {
                return;
            }

            const position = doc.id === activeId ? editor.getPosition() : doc.cursor;
            tabs.push({
                path: doc.path,
                line: position ? position.lineNumber : 1,
                column: position ? position.column : 1,
            });

            if(doc.id === activeId)
            {
                activePath = doc.path;
            }
        });

        return { tabs, active: activePath };
    }

    ///按工作区记忆恢复标签；relPath 由宿主换算，工程搬迁后仍可用
    async function restoreState(state)
    {
        const tabs = (state && state.tabs) || [];
        if(tabs.length === 0)
        {
            return;
        }

        const targetRel = state.active || '';
        let targetId = null;

        restoring = true;

        try
        {
            for(const tab of tabs)
            {
                if(! tab || ! tab.relPath)
                {
                    continue;
                }

                try
                {
                    const file = await hostApi.read(tab.relPath);
                    const doc = openFile(file);
                    const line = Number(tab.line) || 1;
                    const column = Number(tab.column) || 1;

                    if(line > 1 || column > 1)
                    {
                        doc.restorePosition = { line, column };
                    }

                    if(tab.relPath === targetRel)
                    {
                        targetId = doc.id;
                    }
                }
                catch(error)
                {
                    ///单个文件恢复失败不影响其余标签
                    warn(error);
                }
            }

            if(targetId && targetId !== activeId)
            {
                activate(targetId);
            }

            closeBlankTab();
        }
        finally
        {
            restoring = false;
        }

        notifyStateChanged();
    }

    ///恢复完成后清掉启动时的空白标签，避免多一个空标签
    function closeBlankTab()
    {
        if(docs.size <= 1)
        {
            return;
        }

        const blank = Array.from(docs.values()).find(
            (doc) => ! doc.path && doc.model && ! doc.dirty && ! doc.model.getValue(),
        );

        if(blank)
        {
            close(blank.id).catch(warn);
        }
    }

    ///搜索结果跳转：打开文档并定位到指定行列
    function reveal(doc, line, column, keyword)
    {
        if(! doc)
        {
            return;
        }

        activate(doc.id);

        ///图片没有行列可定位
        if(! doc.model)
        {
            return;
        }

        const targetLine = Math.max(1, Number(line) || 1);
        const targetColumn = Math.max(1, Number(column) || 1);

        editor.setPosition({ lineNumber: targetLine, column: targetColumn });
        editor.revealLineInCenter(targetLine);
        editor.focus();

        ///命中高亮：标出文件内所有匹配（不只当前跳转的这一处），与 VS Code 行为一致
        if(doc.matchDecorations)
        {
            doc.matchDecorations.clear();
            doc.matchDecorations = null;
        }

        const word = String(keyword || '');
        if(word)
        {
            ///不区分大小写、非正则，和工程搜索的口径一致；限制数量避免超大文件卡顿
            const matches = doc.model.findMatches(word, false, false, false, null, false, 2000);
            if(matches.length > 0)
            {
                doc.matchDecorations = editor.createDecorationsCollection(
                    matches.map((match) => ({
                        range: match.range,
                        options: { inlineClassName: 'search-match-mark' },
                    })),
                );
            }
        }
    }

    ///注册状态变化监听（工作区记忆用）
    function onStateChanged(listener)
    {
        stateListener = listener;
    }

    ///光标移动做少量合并，避免高频请求
    let cursorTimer = null;
    editor.onDidChangeCursorPosition((event) =>
    {
        if(cursorTimer !== null)
        {
            clearTimeout(cursorTimer);
        }

        cursorTimer = setTimeout(() =>
        {
            cursorTimer = null;

            ///图片标签没有 Model，跳过光标同步
            if(! editor.getModel())
            {
                return;
            }

            hostApi.cursor(event.position.lineNumber, event.position.column).catch(() =>
            {
                ///光标同步失败不影响编辑
            });
            notifyStateChanged();
        }, 40);
    });

    ///F12 / Ctrl+点击：向 LSP 请求定义，目标文件未打开时由宿主读取后打开
    async function goToDefinition()
    {
        const doc = activeDoc();
        const position = editor.getPosition();
        if(! doc || ! doc.model || ! lsp || ! position)
        {
            return;
        }

        flushLspChange(doc);

        const location = await lsp.definition(doc.model, position);
        if(! location || ! location.uri)
        {
            console.info('[lua] 当前位置没有可跳转的定义');
            return;
        }

        const uri = monaco.Uri.parse(location.uri);
        const targetUri = uri.toString();

        let target = null;
        docs.forEach((other) =>
        {
            if(! target && other.model && ! other.model.isDisposed()
                && other.model.uri.toString() === targetUri)
            {
                target = other;
            }
        });

        if(! target)
        {
            const path = uri.scheme === 'file' ? uri.fsPath : '';
            if(! path)
            {
                warn(`无法打开定义所在位置：${location.uri}`);
                return;
            }

            try
            {
                target = openFile(await hostApi.readPath(path));
            }
            catch(error)
            {
                warn(error);
                return;
            }
        }

        const start = (location.range && location.range.start) || {};
        const targetLine = (Number(start.line) || 0) + 1;
        const targetColumn = (Number(start.character) || 0) + 1;

        ///跳转前先记录来源位置，供 Alt+← 返回；新跳转会清空前进栈
        if(doc.id !== target.id || position.lineNumber !== targetLine || position.column !== targetColumn)
        {
            backStack.push({ id: doc.id, line: position.lineNumber, column: position.column });
            forwardStack.length = 0;
        }

        reveal(target, targetLine, targetColumn);
    }

    ///------------- 导航历史：Alt+←/→ 在 Ctrl+点击 / F12 跳转之间前后移动 -------------
    const backStack = [];
    const forwardStack = [];

    function currentLocation()
    {
        const doc = activeDoc();
        const position = editor.getPosition();
        if(! doc || ! doc.model || ! position)
        {
            return null;
        }

        return { id: doc.id, line: position.lineNumber, column: position.column };
    }

    ///后退：回到上一次跳转前的位置
    function goBack()
    {
        while(backStack.length > 0)
        {
            const entry = backStack.pop();

            ///目标标签已被关闭时丢弃该记录，继续往前找
            if(! docs.has(entry.id))
            {
                continue;
            }

            const current = currentLocation();
            if(current)
            {
                forwardStack.push(current);
            }

            reveal(docs.get(entry.id), entry.line, entry.column);
            return;
        }
    }

    ///前进：回到后退前的位置
    function goForward()
    {
        while(forwardStack.length > 0)
        {
            const entry = forwardStack.pop();

            if(! docs.has(entry.id))
            {
                continue;
            }

            const current = currentLocation();
            if(current)
            {
                backStack.push(current);
            }

            reveal(docs.get(entry.id), entry.line, entry.column);
            return;
        }
    }

    ///Shift+Alt+F：请求 LSP 格式化并直接应用到当前模型
    async function formatDocument()
    {
        const doc = activeDoc();
        if(! doc || ! doc.model || ! lsp || doc.model.isDisposed())
        {
            return;
        }

        flushLspChange(doc);

        const options = doc.model.getOptions();
        const edits = await lsp.formatting(doc.model, {
            tabSize: options.tabSize,
            insertSpaces: options.insertSpaces,
        });

        if(! Array.isArray(edits) || edits.length === 0)
        {
            console.info('[lua] 格式化没有产生修改');
            return;
        }

        editor.pushUndoStop();
        editor.executeEdits('lua.format', edits.map((edit) => ({
            range: lsp.toMonacoRange(edit.range),
            text: edit.newText || '',
        })));
        editor.pushUndoStop();
    }

    ///F2：调用 Monaco 原生重命名；Lua 的编辑范围由 LSP 计算，可跨文件替换
    async function renameSymbol()
    {
        const action = editor.getAction('editor.action.rename');
        if(! action)
        {
            warn('当前文件不支持重命名');
            return;
        }

        await action.run();
    }

    ///编辑器动作集中在一张表里，便于查看与扩展
    const actions = [
        {
            id: 'editor.open',
            label: '打开',
            keybindings: [monaco.KeyMod.CtrlCmd | monaco.KeyCode.KeyO],
            run: open,
        },
        {
            id: 'editor.save',
            label: '保存',
            keybindings: [monaco.KeyMod.CtrlCmd | monaco.KeyCode.KeyS],
            run: save,
        },
        {
            id: 'editor.saveAs',
            label: '另存为',
            keybindings: [monaco.KeyMod.CtrlCmd | monaco.KeyMod.Shift | monaco.KeyCode.KeyS],
            run: saveAs,
        },
        {
            id: 'editor.close',
            label: '关闭标签',
            keybindings: [monaco.KeyMod.CtrlCmd | monaco.KeyCode.KeyW],
            run: () => close(activeId),
        },
        {
            id: 'editor.goToDefinition',
            label: '转到定义',
            keybindings: [monaco.KeyCode.F12],
            run: goToDefinition,
        },
        {
            id: 'editor.renameSymbol',
            label: '重命名符号',
            keybindings: [monaco.KeyCode.F2],
            run: renameSymbol,
        },
        {
            id: 'lua.reloadApi',
            label: '重载 Lua API 存根',
            run: () => request('lsp.reloadApi'),
        },
        {
            id: 'editor.goBack',
            label: '后退',
            keybindings: [monaco.KeyMod.Alt | monaco.KeyCode.LeftArrow],
            run: async () =>
            {
                goBack();
            },
        },
        {
            id: 'editor.goForward',
            label: '前进',
            keybindings: [monaco.KeyMod.Alt | monaco.KeyCode.RightArrow],
            run: async () =>
            {
                goForward();
            },
        },
        {
            id: 'editor.formatDocument',
            label: '格式化文档',
            keybindings: [monaco.KeyMod.Shift | monaco.KeyMod.Alt | monaco.KeyCode.KeyF],
            run: formatDocument,
        },
    ];

    actions.forEach(({ id, label, keybindings, run }) =>
    {
        editor.addAction({
            id,
            label,
            keybindings,
            run: () =>
            {
                run().catch(warn);
            },
        });
    });

    ///Ctrl+点击跳转定义：按下只记录位置，等松开再跳转
    ///如果在 mousedown 时就切模型，鼠标还没松开，后续抬起会被当成拖拽选中一大段文本
    let ctrlClick = null;

    editor.onMouseDown((event) =>
    {
        if(! (event.event.ctrlKey || event.event.metaKey) || ! event.target.position)
        {
            ctrlClick = null;
            return;
        }

        ctrlClick = event.target.position;
        event.event.preventDefault();
    });

    editor.onMouseUp((event) =>
    {
        const pending = ctrlClick;
        ctrlClick = null;

        ///拖动过（松开位置和按下位置不同）视为普通选择，不跳转
        const position = event.target.position;
        if(! pending || ! position
            || position.lineNumber !== pending.lineNumber
            || position.column !== pending.column)
        {
            return;
        }

        editor.setPosition(position);
        goToDefinition().catch(warn);
    });

    ///启动时给一个空白标签，保证随时可编辑
    openFile({ path: '', content: '' });
    updateTitle();

    ///所有标签的展示信息（含图片/二进制提示标签），供编辑器切换器使用
    function listTabs()
    {
        const tabs = [];
        docs.forEach((doc) =>
        {
            tabs.push({
                id: doc.id,
                name: doc.name,
                path: doc.path,
                dirty: doc.dirty,
            });
        });
        return { tabs, active: activeId };
    }

    ///上一个/下一个编辑器：按标签创建顺序循环切换（Ctrl+PageUp/PageDown 使用）
    function stepTab(step)
    {
        const ids = Array.from(docs.keys());
        if(ids.length < 2)
        {
            return;
        }

        const index = ids.indexOf(activeId);
        const next = ids[(index + step + ids.length) % ids.length];
        activate(next);
    }

    ///当前活动文档的只读快照（供 Markdown 预览等旁路视图使用）
    function getActiveDocument()
    {
        const doc = docs.get(activeId);
        if(! doc)
        {
            return null;
        }

        ///预览标签本身没有模型，内容取自被预览的源文档
        if(doc.kind === 'preview')
        {
            const source = docs.get(doc.sourceId);
            if(! source || ! source.model || source.model.isDisposed())
            {
                return null;
            }

            return {
                id: doc.id,
                name: doc.name,
                path: doc.path,
                kind: 'preview',
                content: source.model.getValue(),
            };
        }

        if(! doc.model || doc.model.isDisposed())
        {
            return null;
        }

        return {
            id: doc.id,
            name: doc.name,
            path: doc.path,
            kind: doc.kind,
            content: doc.model.getValue(),
        };
    }

    ///Markdown 预览标签：与源文件各自独立标签，不创建模型
    function createPreviewDoc(source)
    {
        const doc = {
            id: `preview:${source.id}`,
            path: source.path,
            name: `${baseName(source.path)} (预览)`,
            kind: 'preview',
            sourceId: source.id,
            encoding: source.encoding,
            eol: source.eol,
            mtime: source.mtime,
            model: null,
            viewState: null,
            savedVersionId: 0,
            dirty: false,
            applying: false,
            subscription: null,
        };

        docs.set(doc.id, doc);
        return doc;
    }

    ///打开（或切回）当前 Markdown 文件的预览标签；非 Markdown 返回 false
    function openPreview()
    {
        const doc = activeDoc();
        if(! doc)
        {
            return false;
        }

        ///已在预览标签上：切回源文件，形成开关
        if(doc.kind === 'preview')
        {
            if(docs.has(doc.sourceId))
            {
                activate(doc.sourceId);
            }
            return true;
        }

        if(doc.kind !== 'text' || ! /\.(md|markdown)$/i.test(doc.path || doc.name))
        {
            return false;
        }

        const id = `preview:${doc.id}`;
        if(! docs.has(id))
        {
            createPreviewDoc(doc);
        }

        activate(id);
        return true;
    }

    return {
        editor,
        setLsp,
        open,
        openByRelPath,
        openPath,
        openPreview,
        save,
        saveAs,
        applyFile: openFile,
        activate,
        close,
        closeOthers,
        closeAll,
        renamePath,
        closeByPath,
        handleExternalChange,
        openFileContents,
        applyReplaceFiles,
        getState,
        getActiveDocument,
        listTabs,
        goBack,
        goForward,
        prevTab: () => stepTab(-1),
        nextTab: () => stepTab(1),
        restoreState,
        reveal,
        onStateChanged,
    };
}
