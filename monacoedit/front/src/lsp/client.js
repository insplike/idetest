///LSP 客户端：JSON-RPC 报文经宿主 lsp.message 通道收发
///服务器主动通知由 main.js 从 lsp.notification 事件转到 handleNotification
import { isHostAvailable, request } from '../host.js';

///LSP 诊断级别 → Monaco MarkerSeverity
const SEVERITY = { 1: 8, 2: 4, 3: 2, 4: 1 };

export function createLspClient(monaco)
{
    let initialized = false;
    let root = '';
    let nextId = 1;
    let capabilities = {};
    const openUris = new Set();
    ///initialize 完成前的文档操作先排队，保持 didOpen → didChange 的顺序
    const queue = [];

    function post(message)
    {
        if(! isHostAvailable())
        {
            return Promise.resolve(null);
        }

        return request('lsp.message', { json: JSON.stringify(message) }).catch((error) =>
        {
            console.warn('LSP 报文失败', error && error.message ? error.message : error);
            return null;
        });
    }

    function notify(method, params)
    {
        const message = { jsonrpc: '2.0', method, params };
        if(! initialized)
        {
            queue.push(message);
            return Promise.resolve(null);
        }
        return post(message);
    }

    async function sendRequest(method, params)
    {
        if(! isHostAvailable())
        {
            return null;
        }

        const body = await post({ jsonrpc: '2.0', id: nextId++, method, params });
        if(! body || ! body.json)
        {
            return null;
        }

        let response = null;
        try
        {
            response = JSON.parse(body.json);
        }
        catch(error)
        {
            console.warn('LSP 应答不是合法 JSON', body.json);
            return null;
        }

        if(response.error)
        {
            console.warn(`LSP ${method} 失败`, response.error.message || response.error.code);
            return null;
        }

        return response.result === undefined ? null : response.result;
    }

    function flushQueue()
    {
        while(queue.length > 0)
        {
            post(queue.shift());
        }
    }

    ///连接或切换工程根：重复调用同一根目录不会重建索引
    async function restart(newRoot)
    {
        if(! isHostAvailable())
        {
            return null;
        }

        const normalized = newRoot || '';
        if(initialized && normalized === root)
        {
            return capabilities;
        }

        root = normalized;
        initialized = false;

        const result = await sendRequest('initialize', {
            processId: null,
            rootPath: root || null,
            rootUri: root ? monaco.Uri.file(root).toString() : null,
            capabilities: {},
        });

        if(! result)
        {
            return null;
        }

        capabilities = result.capabilities || {};
        initialized = true;
        await notify('initialized', {});
        flushQueue();
        return capabilities;
    }

    function uriOf(model)
    {
        return model.uri.toString();
    }

    function isLuaModel(model)
    {
        return !! (model && ! model.isDisposed() && model.getLanguageId() === 'lua');
    }

    function openDocument(model)
    {
        if(! isLuaModel(model))
        {
            return;
        }

        const uri = uriOf(model);
        if(openUris.has(uri))
        {
            return;
        }

        openUris.add(uri);
        notify('textDocument/didOpen', {
            textDocument: {
                uri,
                languageId: 'lua',
                version: model.getVersionId(),
                text: model.getValue(),
            },
        });
    }

    function changeDocument(model)
    {
        if(! isLuaModel(model))
        {
            return;
        }

        const uri = uriOf(model);
        if(! openUris.has(uri))
        {
            openDocument(model);
            return;
        }

        ///阶段一用全量同步：change:1
        notify('textDocument/didChange', {
            textDocument: { uri, version: model.getVersionId() },
            contentChanges: [{ text: model.getValue() }],
        });
    }

    function saveDocument(model)
    {
        if(! isLuaModel(model) || ! openUris.has(uriOf(model)))
        {
            return;
        }

        notify('textDocument/didSave', { textDocument: { uri: uriOf(model) } });
    }

    function closeDocument(model)
    {
        if(! isLuaModel(model))
        {
            return;
        }

        const uri = uriOf(model);
        if(! openUris.delete(uri))
        {
            return;
        }

        notify('textDocument/didClose', { textDocument: { uri } });
        monaco.editor.setModelMarkers(model, 'lua', []);
    }

    function positionParams(model, position)
    {
        return {
            textDocument: { uri: uriOf(model) },
            position: {
                line: Math.max(0, position.lineNumber - 1),
                character: Math.max(0, position.column - 1),
            },
        };
    }

    function completion(model, position)
    {
        if(! initialized || ! isLuaModel(model))
        {
            return Promise.resolve(null);
        }
        ///补全前先同步文本：编辑器 didChange 有防抖，刚输入的 “t.” 可能尚未送达服务器
        changeDocument(model);
        return sendRequest('textDocument/completion', positionParams(model, position));
    }

    function hover(model, position)
    {
        if(! initialized || ! isLuaModel(model))
        {
            return Promise.resolve(null);
        }
        changeDocument(model);
        return sendRequest('textDocument/hover', positionParams(model, position));
    }

    function signatureHelp(model, position)
    {
        if(! initialized || ! isLuaModel(model))
        {
            return Promise.resolve(null);
        }
        changeDocument(model);
        return sendRequest('textDocument/signatureHelp', positionParams(model, position));
    }

    function definition(model, position)
    {
        if(! initialized || ! isLuaModel(model))
        {
            return Promise.resolve(null);
        }
        changeDocument(model);
        return sendRequest('textDocument/definition', positionParams(model, position));
    }

    function documentSymbol(model)
    {
        if(! initialized || ! isLuaModel(model))
        {
            return Promise.resolve([]);
        }
        changeDocument(model);
        return sendRequest('textDocument/documentSymbol', {
            textDocument: { uri: uriOf(model) },
        });
    }

    function prepareRename(model, position)
    {
        if(! initialized || ! isLuaModel(model))
        {
            return Promise.resolve(null);
        }
        changeDocument(model);
        return sendRequest('textDocument/prepareRename', positionParams(model, position));
    }

    function rename(model, position, newName)
    {
        if(! initialized || ! isLuaModel(model))
        {
            return Promise.resolve(null);
        }
        changeDocument(model);
        return sendRequest('textDocument/rename', {
            ...positionParams(model, position),
            newName,
        });
    }

    function formatting(model, options)
    {
        if(! initialized || ! isLuaModel(model))
        {
            return Promise.resolve(null);
        }
        changeDocument(model);
        return sendRequest('textDocument/formatting', {
            textDocument: { uri: uriOf(model) },
            options: {
                tabSize: options && options.tabSize ? options.tabSize : 4,
                insertSpaces: options ? options.insertSpaces !== false : true,
            },
        });
    }

    ///0-based LSP Range → 1-based Monaco Range
    function toMonacoRange(range)
    {
        if(! range || ! range.start || ! range.end)
        {
            return undefined;
        }

        return {
            startLineNumber: range.start.line + 1,
            startColumn: range.start.character + 1,
            endLineNumber: range.end.line + 1,
            endColumn: range.end.character + 1,
        };
    }

    function applyDiagnostics(params)
    {
        const uri = params && params.uri;
        if(! uri)
        {
            return;
        }

        const model = monaco.editor.getModel(monaco.Uri.parse(uri));
        if(! model)
        {
            return;
        }

        const markers = (params.diagnostics || []).map((diagnostic) => ({
            severity: SEVERITY[diagnostic.severity] || 2,
            message: diagnostic.message || '',
            source: 'lua',
            ...toMonacoRange(diagnostic.range),
        }));

        monaco.editor.setModelMarkers(model, 'lua', markers);
    }

    ///处理宿主 lsp.notification 事件里的 JSON-RPC 报文
    function handleNotification(raw)
    {
        if(! raw)
        {
            return;
        }

        let message = null;
        try
        {
            message = typeof raw === 'string' ? JSON.parse(raw) : raw;
        }
        catch(error)
        {
            console.warn('LSP 通知不是合法 JSON', raw);
            return;
        }

        if(message.method === 'textDocument/publishDiagnostics')
        {
            applyDiagnostics(message.params || {});
        }
    }

    return {
        restart,
        isReady: () => initialized,
        openDocument,
        changeDocument,
        saveDocument,
        closeDocument,
        completion,
        hover,
        signatureHelp,
        definition,
        documentSymbol,
        prepareRename,
        rename,
        formatting,
        handleNotification,
        toMonacoRange,
    };
}
