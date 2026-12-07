///Lua 语言支持：luaparse 语法诊断 + Monaco 补全
import luaparse from 'luaparse';

const KEYWORDS = [
    'and', 'break', 'do', 'else', 'elseif', 'end', 'false', 'for',
    'function', 'goto', 'if', 'in', 'local', 'nil', 'not', 'or',
    'repeat', 'return', 'then', 'true', 'until', 'while',
];

const GLOBALS = [
    'assert', 'collectgarbage', 'dofile', 'error', 'getmetatable', 'ipairs',
    'load', 'loadfile', 'next', 'pairs', 'pcall', 'print', 'rawequal',
    'rawget', 'rawlen', 'rawset', 'require', 'select', 'setmetatable',
    'tonumber', 'tostring', 'type', 'xpcall', 'self', '_G', '_VERSION',
];

///标准库成员，用于 `xxx.` / `xxx:` 后的补全
const LIBRARIES = {
    string: [
        'byte', 'char', 'dump', 'find', 'format', 'gmatch', 'gsub', 'len',
        'lower', 'match', 'pack', 'rep', 'reverse', 'sub', 'unpack', 'upper',
    ],
    table: [
        'concat', 'insert', 'move', 'pack', 'remove', 'sort', 'unpack',
    ],
    math: [
        'abs', 'ceil', 'cos', 'deg', 'exp', 'floor', 'fmod', 'huge', 'log',
        'max', 'maxinteger', 'min', 'mininteger', 'modf', 'pi', 'rad',
        'random', 'randomseed', 'sin', 'sqrt', 'tan', 'tointeger', 'type',
        'ult',
    ],
    io: ['close', 'flush', 'input', 'lines', 'open', 'output', 'popen', 'read', 'tmpfile', 'write', 'stderr', 'stdin', 'stdout'],
    os: ['clock', 'date', 'difftime', 'execute', 'exit', 'getenv', 'remove', 'rename', 'setlocale', 'time', 'tmpname'],
    coroutine: ['close', 'create', 'isyieldable', 'resume', 'running', 'status', 'wrap', 'yield'],
    utf8: ['char', 'charpattern', 'codepoint', 'codes', 'len', 'offset'],
    package: ['config', 'cpath', 'loaded', 'loadlib', 'path', 'preload', 'searchers', 'searchpath'],
};

function makeItem(monaco, label, kind, detail, insertText)
{
    const item = {
        label,
        kind,
        detail,
        insertText: insertText || label,
    };

    if(insertText && insertText.includes('${'))
    {
        item.insertTextRules = monaco.languages.CompletionItemInsertTextRule.InsertAsSnippet;
    }

    return item;
}

///注册 Lua 补全：全局函数/关键字 + 标准库成员
export function registerLuaCompletion(monaco)
{
    monaco.languages.registerCompletionItemProvider('lua', {
        triggerCharacters: ['.', ':'],

        provideCompletionItems(model, position)
        {
            const linePrefix = model.getLineContent(position.lineNumber).slice(0, position.column - 1);
            const memberMatch = /([A-Za-z_][A-Za-z0-9_]*)[.:]([A-Za-z0-9_]*)$/.exec(linePrefix);

            ///`string.`、`table:` 之类的库成员补全
            if(memberMatch)
            {
                const members = LIBRARIES[memberMatch[1]];
                if(members)
                {
                    const suggestions = members.map((name) =>
                        makeItem(monaco, name, monaco.languages.CompletionItemKind.Method,
                            `${memberMatch[1]}.${name}`));
                    return { suggestions };
                }
            }

            const suggestions = [];

            KEYWORDS.forEach((name) =>
            {
                suggestions.push(makeItem(monaco, name, monaco.languages.CompletionItemKind.Keyword, '关键字'));
            });

            GLOBALS.forEach((name) =>
            {
                suggestions.push(makeItem(monaco, name, monaco.languages.CompletionItemKind.Function, '全局'));
            });

            [['if', 'if ${1:condition} then\n\t$0\nend'],
             ['for', 'for ${1:i} = ${2:1}, ${3:n} do\n\t$0\nend'],
             ['while', 'while ${1:condition} do\n\t$0\nend'],
             ['function', 'function ${1:name}(${2:args})\n\t$0\nend'],
             ['repeat', 'repeat\n\t$0\nuntil ${1:condition}'],
            ].forEach(([label, snippet]) =>
            {
                suggestions.push(makeItem(monaco, label, monaco.languages.CompletionItemKind.Snippet, '代码片段', snippet));
            });

            return { suggestions };
        },
    });
}

const MAX_LINT_SIZE = 1024 * 1024;

///语法诊断：内容变化后防抖解析，错误行打标记
export function attachLuaLint(monaco, editor)
{
    let timer = null;

    function lint()
    {
        const model = editor.getModel();
        if(! model)
        {
            return;
        }

        ///只有 Lua 文档才做语法检查，其他语言清掉旧标记
        if(model.getLanguageId() !== 'lua')
        {
            monaco.editor.setModelMarkers(model, 'lua', []);
            return;
        }

        if(model.getValueLength() > MAX_LINT_SIZE)
        {
            monaco.editor.setModelMarkers(model, 'lua', []);
            return;
        }

        const markers = [];
        try
        {
            luaparse.parse(model.getValue(), { luaVersion: '5.3' });
        }
        catch(error)
        {
            const line = Math.max(1, error.line || error.lineNumber || 1);
            const column = Math.max(1, error.column || 1);
            markers.push({
                severity: monaco.MarkerSeverity.Error,
                message: error.message,
                startLineNumber: line,
                startColumn: column,
                endLineNumber: line,
                endColumn: column + 1,
            });
        }

        monaco.editor.setModelMarkers(model, 'lua', markers);
    }

    function schedule()
    {
        if(timer !== null)
        {
            clearTimeout(timer);
        }
        timer = setTimeout(() =>
        {
            timer = null;
            lint();
        }, 400);
    }

    editor.onDidChangeModel(schedule);
    editor.onDidChangeModelContent(schedule);

    if(editor.getModel())
    {
        lint();
    }
}
