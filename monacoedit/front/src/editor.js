///编辑器会话：Monaco 实例 + 文件状态（路径/编码/换行）+ 脏状态与光标同步
import { request } from './host.js';

///宿主接口集中定义：方法名和参数结构只在这里出现一次，便于查看与修改
const hostApi = {
    openDialog: () => request('file.openDialog'),
    save: (payload) => request('file.save', payload),
    saveAs: (payload) => request('file.saveAs', payload),
    dirty: (dirty) => request('editor.dirty', { dirty }),
    cursor: (line, column) => request('editor.cursor', { line, column }),
};

function baseName(path)
{
    const index = Math.max(path.lastIndexOf('/'), path.lastIndexOf('\\'));
    return index >= 0 ? path.slice(index + 1) : path;
}

export function createEditorSession(monaco, container)
{
    const editor = monaco.editor.create(container, {
        value: '',
        language: 'lua',
        theme: 'vs-dark',
        automaticLayout: true,
        fontSize: 14,
        tabSize: 4,
        insertSpaces: true,
        detectIndentation: false,
        minimap: { enabled: true },
        scrollBeyondLastLine: false,
        renderWhitespace: 'selection',
        smoothScrolling: true,
        cursorBlinking: 'smooth',
        fontFamily: "'Cascadia Mono', Consolas, 'Courier New', monospace",
        largeFileOptimizations: true,
        wordBasedSuggestions: true,
    });

    const model = editor.getModel();

    ///以“保存时的版本号”判断脏状态，撤销回到保存点会自动变干净
    const state = {
        path: '',
        encoding: 'utf-8',
        eol: 'lf',
        savedVersionId: model.getAlternativeVersionId(),
        applying: false,
        lastDirty: false,
    };

    function updateTitle()
    {
        const name = state.path ? baseName(state.path) : '未命名';
        document.title = `${state.lastDirty ? '* ' : ''}${name} - Monaco Lua Editor`;
    }

    function markSaved()
    {
        state.savedVersionId = model.getAlternativeVersionId();
        state.lastDirty = false;
        updateTitle();
    }

    ///应用宿主给的文件内容（菜单打开、file.opened 事件）
    function applyFile(file)
    {
        state.applying = true;
        editor.setValue(file.content || '');
        state.applying = false;

        state.path = file.path || '';
        state.encoding = file.encoding || 'utf-8';
        state.eol = file.eol || 'lf';
        markSaved();

        editor.setPosition({ lineNumber: 1, column: 1 });
        editor.revealPosition({ lineNumber: 1, column: 1 });
        editor.focus();
    }

    function currentPayload()
    {
        return {
            path: state.path,
            content: model.getValue(),
            encoding: state.encoding,
            eol: state.eol,
        };
    }

    ///菜单/快捷键“打开”：由宿主弹系统文件对话框
    async function open()
    {
        const result = await hostApi.openDialog();
        if(! result || result.cancel)
        {
            return null;
        }

        applyFile(result);
        return result;
    }

    async function save()
    {
        try
        {
            const result = await hostApi.save(currentPayload());
            state.path = result.path || state.path;
            markSaved();
            return result;
        }
        catch(error)
        {
            ///当前文件还没有路径：转成另存为
            if(error.code === 'E_NO_PATH')
            {
                return saveAs();
            }
            throw error;
        }
    }

    async function saveAs()
    {
        const result = await hostApi.saveAs({
            suggestedName: state.path ? baseName(state.path) : 'untitled.lua',
            content: model.getValue(),
            encoding: state.encoding,
            eol: state.eol,
        });

        if(! result || result.cancel)
        {
            return null;
        }

        state.path = result.path || state.path;
        markSaved();
        return result;
    }

    editor.onDidChangeModelContent(() =>
    {
        if(state.applying)
        {
            return;
        }

        const dirty = model.getAlternativeVersionId() !== state.savedVersionId;
        if(dirty === state.lastDirty)
        {
            return;
        }

        state.lastDirty = dirty;
        updateTitle();
        hostApi.dirty(dirty).catch((error) =>
        {
            console.warn('同步脏状态失败', error.message);
        });
    });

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
            hostApi.cursor(event.position.lineNumber, event.position.column).catch(() =>
            {
                ///光标同步失败不影响编辑
            });
        }, 40);
    });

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
    ];

    actions.forEach(({ id, label, keybindings, run }) =>
    {
        editor.addAction({
            id,
            label,
            keybindings,
            run: () =>
            {
                run().catch(reportError);
            },
        });
    });

    updateTitle();

    return { editor, open, save, saveAs, applyFile };
}

function reportError(error)
{
    console.error(error && error.message ? error.message : error);
}
