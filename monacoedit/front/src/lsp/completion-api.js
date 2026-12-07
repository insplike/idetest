///前端动态补全 API：window.registerCompletionApi(owner, items)
///同一 owner 重复注册会覆盖旧项；返回的函数可注销该 owner
const INSERT_AS_SNIPPET = 4;

export function createCompletionApi(monaco)
{
    const kind = monaco.languages.CompletionItemKind;
    const KIND_NAMES = {
        text: kind.Text,
        method: kind.Method,
        function: kind.Function,
        constructor: kind.Constructor,
        field: kind.Field,
        variable: kind.Variable,
        class: kind.Class,
        struct: kind.Struct,
        interface: kind.Interface,
        module: kind.Module,
        property: kind.Property,
        event: kind.Event,
        operator: kind.Operator,
        unit: kind.Unit,
        value: kind.Value,
        constant: kind.Constant,
        enum: kind.Enum,
        enummember: kind.EnumMember,
        keyword: kind.Keyword,
        snippet: kind.Snippet,
        color: kind.Color,
        file: kind.File,
        reference: kind.Reference,
        folder: kind.Folder,
        typeparameter: kind.TypeParameter,
    };

    const groups = new Map();

    function normalize(item)
    {
        if(! item || item.label === undefined || item.label === null)
        {
            return null;
        }

        const suggestion = { label: String(item.label) };

        if(typeof item.kind === 'number')
        {
            suggestion.kind = item.kind;
        }
        else
        {
            const name = String(item.kind || 'text').toLowerCase();
            suggestion.kind = KIND_NAMES[name] || KIND_NAMES.text;
        }

        if(item.detail)
        {
            suggestion.detail = String(item.detail);
        }

        if(item.documentation)
        {
            suggestion.documentation = typeof item.documentation === 'string'
                ? { value: item.documentation }
                : item.documentation;
        }

        ///Monaco 0.34 的建议预览会直接读 insertText.length，缺省时按 label 插入
        suggestion.insertText = item.insertText !== undefined && item.insertText !== null
            ? String(item.insertText)
            : suggestion.label;

        ///snippet:true 或 LSP 风格的 insertTextFormat:2
        if(item.snippet || item.insertTextFormat === 2)
        {
            suggestion.insertTextRules = INSERT_AS_SNIPPET;
        }

        if(item.sortText)
        {
            suggestion.sortText = String(item.sortText);
        }

        return suggestion;
    }

    function register(owner, items)
    {
        const name = String(owner || 'default');
        groups.set(name, (Array.isArray(items) ? items : []).map(normalize).filter(Boolean));
        return () => remove(name);
    }

    function remove(owner)
    {
        groups.delete(String(owner || 'default'));
    }

    function items()
    {
        const all = [];
        groups.forEach((list) => all.push(...list));
        return all;
    }

    return { register, remove, items };
}
