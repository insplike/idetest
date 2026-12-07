///Lua Monaco Provider：补全 / 悬停 / 签名帮助都转发给进程内 LSP

///Monaco CompletionItemInsertTextRule.InsertAsSnippet
const INSERT_AS_SNIPPET = 4;

///LSP CompletionItemKind → Monaco CompletionItemKind
function buildKindMap(monaco)
{
    const kind = monaco.languages.CompletionItemKind;
    return {
        1: kind.Text,
        2: kind.Method,
        3: kind.Function,
        4: kind.Constructor,
        5: kind.Field,
        6: kind.Variable,
        7: kind.Class,
        8: kind.Interface,
        9: kind.Module,
        10: kind.Property,
        11: kind.Unit,
        12: kind.Value,
        13: kind.Enum,
        14: kind.Keyword,
        15: kind.Snippet,
        16: kind.Color,
        17: kind.File,
        18: kind.Reference,
        19: kind.Folder,
        20: kind.EnumMember,
        21: kind.Constant,
        22: kind.Struct,
        23: kind.Event,
        24: kind.Operator,
        25: kind.TypeParameter,
    };
}

function toSuggestion(item, kinds)
{
    const suggestion = {
        label: item.label,
        kind: kinds[item.kind] || kinds[1],
    };

    if(item.detail)
    {
        suggestion.detail = item.detail;
    }

    if(item.documentation)
    {
        suggestion.documentation = typeof item.documentation === 'string'
            ? { value: item.documentation }
            : item.documentation;
    }

    ///Monaco 0.34 的建议预览会直接读 insertText.length，缺省时按 label 插入
    suggestion.insertText = item.insertText !== undefined && item.insertText !== null
        ? item.insertText
        : item.label;

    if(item.insertTextFormat === 2)
    {
        suggestion.insertTextRules = INSERT_AS_SNIPPET;
    }

    return suggestion;
}

function toMarkdownContents(contents)
{
    if(! Array.isArray(contents))
    {
        return contents ? [contents] : [];
    }

    return contents.map((content) =>
    {
        if(typeof content === 'string')
        {
            return { value: content };
        }

        if(content && content.value !== undefined)
        {
            return { value: String(content.value) };
        }

        return { value: '' };
    });
}

function toSignature(signature)
{
    const documentation = signature.documentation;
    return {
        label: signature.label || '',
        parameters: (signature.parameters || []).map((parameter) => ({
            label: typeof parameter.label === 'string' ? parameter.label : '',
        })),
        documentation: documentation && documentation.value !== undefined
            ? { value: String(documentation.value) }
            : undefined,
    };
}

///注册 Lua 补全/悬停/签名帮助/符号/重命名；补全项与 LSP 结果合并去重
export function registerLuaProviders(monaco, client, completionApi)
{
    const disposables = [];
    const kinds = buildKindMap(monaco);

    disposables.push(monaco.languages.registerCompletionItemProvider('lua', {
        triggerCharacters: ['.', ':', '(', ','],

        async provideCompletionItems(model, position)
        {
            const result = await client.completion(model, position);
            const suggestions = [];
            const seen = new Set();

            for(const item of (result && result.items) || [])
            {
                const suggestion = toSuggestion(item, kinds);
                const key = String(suggestion.label).toLowerCase();
                if(seen.has(key))
                {
                    continue;
                }
                seen.add(key);
                suggestions.push(suggestion);
            }

            ///动态注册的 API 与 LSP 结果按 label 去重
            for(const item of completionApi.items())
            {
                const key = String(item.label).toLowerCase();
                if(seen.has(key))
                {
                    continue;
                }
                seen.add(key);
                suggestions.push(item);
            }

            return { suggestions, incomplete: false };
        },
    }));

    disposables.push(monaco.languages.registerHoverProvider('lua', {
        async provideHover(model, position)
        {
            const result = await client.hover(model, position);
            if(! result || ! result.contents)
            {
                return null;
            }

            return {
                contents: toMarkdownContents(result.contents),
                range: client.toMonacoRange(result.range),
            };
        },
    }));

    disposables.push(monaco.languages.registerSignatureHelpProvider('lua', {
        triggerCharacters: ['(', ','],
        signatureHelpTriggerCharacters: ['(', ','],

        async provideSignatureHelp(model, position)
        {
            const result = await client.signatureHelp(model, position);
            if(! result || ! Array.isArray(result.signatures) || result.signatures.length === 0)
            {
                return null;
            }

            ///Monaco 0.34 要求返回 SignatureHelpResult（value + dispose）
            return {
                value: {
                    signatures: result.signatures.map(toSignature),
                    activeSignature: result.activeSignature || 0,
                    activeParameter: result.activeParameter || 0,
                },
                dispose()
                {
                },
            };
        },
    }));

    function toDocumentSymbol(symbol)
    {
        ///LSP SymbolKind 从 1 开始，Monaco SymbolKind 从 0 开始
        return {
            name: symbol.name || '',
            detail: symbol.detail || '',
            kind: Math.max(0, (symbol.kind || 13) - 1),
            tags: [],
            range: client.toMonacoRange(symbol.range),
            selectionRange: client.toMonacoRange(symbol.selectionRange),
            children: (symbol.children || []).map(toDocumentSymbol),
        };
    }

    disposables.push(monaco.languages.registerDocumentSymbolProvider('lua', {
        async provideDocumentSymbols(model)
        {
            const result = await client.documentSymbol(model);
            if(! Array.isArray(result))
            {
                return [];
            }
            return result.map(toDocumentSymbol);
        },
    }));

    disposables.push(monaco.languages.registerRenameProvider('lua', {
        async resolveRenameLocation(model, position)
        {
            const result = await client.prepareRename(model, position);
            if(! result)
            {
                return null;
            }
            if(result.error)
            {
                return { rejectReason: result.error };
            }

            return {
                range: client.toMonacoRange(result.range),
                text: result.placeholder || '',
            };
        },

        async provideRenameEdits(model, position, newName)
        {
            const result = await client.rename(model, position, newName);
            if(! result)
            {
                return null;
            }
            if(result.error)
            {
                return { edits: [], rejectReason: result.error };
            }

            const edits = [];
            const changes = result.changes || {};
            for(const uri of Object.keys(changes))
            {
                const resource = monaco.Uri.parse(uri);
                const target = monaco.editor.getModel(resource);
                for(const edit of changes[uri])
                {
                    edits.push({
                        resource,
                        textEdit: {
                            range: client.toMonacoRange(edit.range),
                            text: edit.newText,
                        },
                        versionId: target ? target.getVersionId() : undefined,
                    });
                }
            }
            return { edits };
        },
    }));

    return {
        dispose()
        {
            disposables.forEach((disposable) => disposable.dispose());
        },
    };
}
