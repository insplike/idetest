#include "providers.h"

#include "document.h"
#include "projectindex.h"
#include "providerutils.h"

#include <QHash>
#include <QRegularExpression>
#include <QSet>
#include <QStringList>

#include <algorithm>

namespace lua
{

namespace
{

int kindForDecl(const Decl& decl)
{
    if(decl.kind == QLatin1String("method"))
    {
        return 2;
    }
    if(decl.kind == QLatin1String("function"))
    {
        return 3;
    }
    if(decl.kind == QLatin1String("field"))
    {
        return 5;
    }
    if(decl.kind == QLatin1String("class"))
    {
        return 7;
    }
    if(decl.kind == QLatin1String("global"))
    {
        return decl.typeName == QLatin1String("function") ? 3 : 6;
    }
    return 6;
}

QJsonObject makeCompletionItem(const Decl& decl)
{
    QJsonObject item;
    item.insert(QStringLiteral("label"), decl.name);
    item.insert(QStringLiteral("kind"), kindForDecl(decl));

    QString detail = decl.typeName;
    if(isFunctionKind(decl))
    {
        detail = functionLabel(decl);
    }
    if(! detail.isEmpty())
    {
        item.insert(QStringLiteral("detail"), detail);
    }
    if(! decl.doc.isEmpty())
    {
        item.insert(QStringLiteral("documentation"), decl.doc);
    }

    if(isFunctionKind(decl) && ! decl.params.isEmpty())
    {
        QStringList snippet;
        for(int i = 0; i < decl.params.size(); ++i)
        {
            const QString name = decl.params.at(i);
            if(name == QLatin1String("..."))
            {
                snippet.append(QStringLiteral("..."));
            }
            else
            {
                snippet.append(QStringLiteral("${%1:%2}").arg(i + 1).arg(name));
            }
        }
        item.insert(QStringLiteral("insertText"),
                    decl.name + QLatin1Char('(') + snippet.join(QStringLiteral(", "))
                        + QLatin1Char(')'));
        item.insert(QStringLiteral("insertTextFormat"), 2);
    }

    return item;
}

QJsonObject makeSimpleItem(const QString& label, int kind, const QString& detail = QString())
{
    QJsonObject item;
    item.insert(QStringLiteral("label"), label);
    item.insert(QStringLiteral("kind"), kind);
    if(! detail.isEmpty())
    {
        item.insert(QStringLiteral("detail"), detail);
    }
    return item;
}

const QHash<QString, QStringList>& builtinLibraries()
{
    static const QHash<QString, QStringList> kLibraries = {
        { QStringLiteral("string"),
          { QStringLiteral("byte"), QStringLiteral("char"), QStringLiteral("dump"),
            QStringLiteral("find"), QStringLiteral("format"), QStringLiteral("gmatch"),
            QStringLiteral("gsub"), QStringLiteral("len"), QStringLiteral("lower"),
            QStringLiteral("match"), QStringLiteral("pack"), QStringLiteral("packsize"),
            QStringLiteral("rep"), QStringLiteral("reverse"), QStringLiteral("sub"),
            QStringLiteral("unpack"), QStringLiteral("upper") } },
        { QStringLiteral("table"),
          { QStringLiteral("concat"), QStringLiteral("insert"), QStringLiteral("move"),
            QStringLiteral("pack"), QStringLiteral("remove"), QStringLiteral("sort"),
            QStringLiteral("unpack") } },
        { QStringLiteral("math"),
          { QStringLiteral("abs"), QStringLiteral("acos"), QStringLiteral("asin"),
            QStringLiteral("atan"), QStringLiteral("ceil"), QStringLiteral("cos"),
            QStringLiteral("deg"), QStringLiteral("exp"), QStringLiteral("floor"),
            QStringLiteral("fmod"), QStringLiteral("huge"), QStringLiteral("log"),
            QStringLiteral("max"), QStringLiteral("maxinteger"), QStringLiteral("min"),
            QStringLiteral("mininteger"), QStringLiteral("modf"), QStringLiteral("pi"),
            QStringLiteral("rad"), QStringLiteral("random"), QStringLiteral("randomseed"),
            QStringLiteral("sin"), QStringLiteral("sqrt"), QStringLiteral("tan"),
            QStringLiteral("tointeger"), QStringLiteral("type"), QStringLiteral("ult") } },
        { QStringLiteral("io"),
          { QStringLiteral("close"), QStringLiteral("flush"), QStringLiteral("input"),
            QStringLiteral("lines"), QStringLiteral("open"), QStringLiteral("output"),
            QStringLiteral("popen"), QStringLiteral("read"), QStringLiteral("tmpfile"),
            QStringLiteral("type"), QStringLiteral("write") } },
        { QStringLiteral("os"),
          { QStringLiteral("clock"), QStringLiteral("date"), QStringLiteral("difftime"),
            QStringLiteral("execute"), QStringLiteral("exit"), QStringLiteral("getenv"),
            QStringLiteral("remove"), QStringLiteral("rename"), QStringLiteral("setlocale"),
            QStringLiteral("time"), QStringLiteral("tmpname") } },
        { QStringLiteral("coroutine"),
          { QStringLiteral("close"), QStringLiteral("create"), QStringLiteral("isyieldable"),
            QStringLiteral("resume"), QStringLiteral("running"), QStringLiteral("status"),
            QStringLiteral("wrap"), QStringLiteral("yield") } },
        { QStringLiteral("utf8"),
          { QStringLiteral("char"), QStringLiteral("charpattern"), QStringLiteral("codes"),
            QStringLiteral("codepoint"), QStringLiteral("len"), QStringLiteral("offset") } },
        { QStringLiteral("package"),
          { QStringLiteral("config"), QStringLiteral("cpath"), QStringLiteral("loaded"),
            QStringLiteral("loadlib"), QStringLiteral("path"), QStringLiteral("preload"),
            QStringLiteral("searchers"), QStringLiteral("searchpath") } },
        { QStringLiteral("debug"),
          { QStringLiteral("debug"), QStringLiteral("gethook"), QStringLiteral("getinfo"),
            QStringLiteral("getlocal"), QStringLiteral("getmetatable"),
            QStringLiteral("getregistry"), QStringLiteral("getupvalue"),
            QStringLiteral("getuservalue"), QStringLiteral("sethook"), QStringLiteral("setlocal"),
            QStringLiteral("setmetatable"), QStringLiteral("setupvalue"),
            QStringLiteral("setuservalue"), QStringLiteral("traceback"),
            QStringLiteral("upvalueid"), QStringLiteral("upvaluejoin") } },
    };
    return kLibraries;
}

const QStringList& builtinGlobals()
{
    static const QStringList kGlobals = {
        QStringLiteral("_G"),          QStringLiteral("_VERSION"),
        QStringLiteral("assert"),      QStringLiteral("collectgarbage"),
        QStringLiteral("dofile"),      QStringLiteral("error"),
        QStringLiteral("getmetatable"),QStringLiteral("ipairs"),
        QStringLiteral("load"),        QStringLiteral("loadfile"),
        QStringLiteral("next"),        QStringLiteral("pairs"),
        QStringLiteral("pcall"),       QStringLiteral("print"),
        QStringLiteral("rawequal"),    QStringLiteral("rawget"),
        QStringLiteral("rawlen"),      QStringLiteral("rawset"),
        QStringLiteral("require"),     QStringLiteral("select"),
        QStringLiteral("setmetatable"),QStringLiteral("tonumber"),
        QStringLiteral("tostring"),    QStringLiteral("type"),
        QStringLiteral("xpcall"),
    };
    return kGlobals;
}

const QStringList& luaKeywords()
{
    static const QStringList kKeywords = {
        QStringLiteral("and"),     QStringLiteral("break"),  QStringLiteral("do"),
        QStringLiteral("else"),    QStringLiteral("elseif"), QStringLiteral("end"),
        QStringLiteral("false"),   QStringLiteral("for"),    QStringLiteral("function"),
        QStringLiteral("goto"),    QStringLiteral("if"),     QStringLiteral("in"),
        QStringLiteral("local"),   QStringLiteral("nil"),    QStringLiteral("not"),
        QStringLiteral("or"),      QStringLiteral("repeat"), QStringLiteral("return"),
        QStringLiteral("then"),    QStringLiteral("true"),   QStringLiteral("until"),
        QStringLiteral("while"),
    };
    return kKeywords;
}

struct Snippet
{
    QString label;
    QString detail;
    QString insertText;
};

const QVector<Snippet>& builtinSnippets()
{
    static const QVector<Snippet> kSnippets = {
        { QStringLiteral("if"), QStringLiteral("if 语句"),
          QStringLiteral("if ${1:condition} then\n\t$0\nend") },
        { QStringLiteral("ifelse"), QStringLiteral("if-else 语句"),
          QStringLiteral("if ${1:condition} then\n\t$2\nelse\n\t$0\nend") },
        { QStringLiteral("for"), QStringLiteral("数值 for"),
          QStringLiteral("for ${1:i} = ${2:1}, ${3:n} do\n\t$0\nend") },
        { QStringLiteral("forin"), QStringLiteral("泛型 for"),
          QStringLiteral("for ${1:k}, ${2:v} in pairs(${3:t}) do\n\t$0\nend") },
        { QStringLiteral("while"), QStringLiteral("while 循环"),
          QStringLiteral("while ${1:condition} do\n\t$0\nend") },
        { QStringLiteral("repeat"), QStringLiteral("repeat-until"),
          QStringLiteral("repeat\n\t$0\nuntil ${1:condition}") },
        { QStringLiteral("function"), QStringLiteral("函数定义"),
          QStringLiteral("function ${1:name}(${2})\n\t$0\nend") },
        { QStringLiteral("local function"), QStringLiteral("局部函数"),
          QStringLiteral("local function ${1:name}(${2})\n\t$0\nend") },
        { QStringLiteral("local"), QStringLiteral("局部变量"),
          QStringLiteral("local ${1:name} = ${2:value}") },
    };
    return kSnippets;
}

QVector<Decl> completionMembers(const Document& document, const ProjectIndex& index,
                                const Position& position, const QString& base)
{
    QVector<Decl> result;
    QSet<QString> seen;

    auto add = [&](const Decl& decl)
    {
        if(decl.name.isEmpty() || seen.contains(decl.name))
        {
            return;
        }
        seen.insert(decl.name);
        result.append(decl);
    };

    ///按类型名补成员：局部变量由构造函数推断出类型后，提示该类型的字段与方法
    auto addTypeMembers = [&](const QString& typeName)
    {
        if(typeName.isEmpty() || typeName == QLatin1String("table")
            || typeName == QLatin1String("function") || typeName == QLatin1String("string")
            || typeName == QLatin1String("number") || typeName == QLatin1String("boolean")
            || typeName == QLatin1String("nil"))
        {
            return;
        }

        for(const Decl& decl : document.model.decls)
        {
            if(decl.owner == typeName)
            {
                add(decl);
            }
        }

        for(const Decl& decl : index.membersOf(typeName))
        {
            add(decl);
        }

        ClassDef cls;
        if(findClass(document, index, typeName, &cls))
        {
            for(const Decl& field : cls.fields)
            {
                add(field);
            }
        }
    };

    Decl resolved;
    if(resolveChain(document, index, position, base, &resolved))
    {
        for(const Decl& member : resolved.members)
        {
            add(member);
        }

        addTypeMembers(resolved.typeName);

        ///类型可能是带点号的完整路径（如 xhqlua.XHLabel），按末段再找一次类定义
        const int dot = resolved.typeName.lastIndexOf(QLatin1Char('.'));
        if(dot >= 0)
        {
            addTypeMembers(resolved.typeName.mid(dot + 1));
        }
    }

    for(const Decl& decl : document.model.decls)
    {
        if(decl.owner == base)
        {
            add(decl);
        }
    }

    for(const Decl& decl : index.membersOf(base))
    {
        add(decl);
    }

    ClassDef cls;
    if(findClass(document, index, base, &cls))
    {
        for(const Decl& field : cls.fields)
        {
            add(field);
        }
    }

    const auto library = builtinLibraries().constFind(base);
    if(library != builtinLibraries().constEnd())
    {
        for(const QString& member : library.value())
        {
            Decl decl;
            decl.name = member;
            decl.kind = QStringLiteral("function");
            decl.typeName = QStringLiteral("function");
            decl.doc = QStringLiteral("Lua 标准库 %1.%2").arg(base, member);
            add(decl);
        }
    }

    return result;
}

QString hoverMarkdown(const Decl& decl)
{
    QString line;
    if(decl.kind == QLatin1String("class"))
    {
        line = QStringLiteral("class ") + decl.name;
    }
    else if(isFunctionKind(decl))
    {
        line = QStringLiteral("function ") + functionLabel(decl);
    }
    else
    {
        line = decl.kind;
        if(! line.isEmpty())
        {
            line += QLatin1Char(' ');
        }
        line += decl.name;
        if(! decl.typeName.isEmpty())
        {
            line += QStringLiteral(": ") + decl.typeName;
        }
    }

    QString markdown = QStringLiteral("```lua\n%1\n```").arg(line);
    if(! decl.doc.isEmpty())
    {
        markdown += QStringLiteral("\n\n") + decl.doc;
    }
    return markdown;
}

QJsonObject makeHoverResult(const Decl& decl, const Token& token)
{
    QJsonObject content;
    content.insert(QStringLiteral("kind"), QStringLiteral("markdown"));
    content.insert(QStringLiteral("value"), hoverMarkdown(decl));

    QJsonArray contents;
    contents.append(content);

    QJsonObject result;
    result.insert(QStringLiteral("contents"), contents);
    result.insert(QStringLiteral("range"), rangeToJson(token));
    return result;
}

} // namespace

QJsonObject provideCompletion(const Document& document, const ProjectIndex& index,
                              const QJsonObject& params)
{
    const QJsonObject position = params.value(QStringLiteral("position")).toObject();
    const Position pos{ position.value(QStringLiteral("line")).toInt(),
                        position.value(QStringLiteral("character")).toInt() };
    const int offset = document.offsetAt(pos);

    const QString prefix = document.text.mid(document.lineStarts.value(pos.line, 0),
                                             offset - document.lineStarts.value(pos.line, 0));

    QSet<QString> seen;
    QJsonArray items;

    auto addItem = [&](const QJsonObject& item)
    {
        const QString label = item.value(QStringLiteral("label")).toString();
        if(label.isEmpty() || seen.contains(label) || items.size() >= 500)
        {
            return;
        }
        seen.insert(label);
        items.append(item);
    };

    static const QRegularExpression memberPattern(
        QStringLiteral("([A-Za-z_][A-Za-z0-9_]*(?:\\.[A-Za-z_][A-Za-z0-9_]*)*)[.:]([A-Za-z0-9_]*)$"));
    const QRegularExpressionMatch memberMatch = memberPattern.match(prefix);

    if(memberMatch.hasMatch())
    {
        const QString base = memberMatch.captured(1);
        for(const Decl& decl : completionMembers(document, index, pos, base))
        {
            addItem(makeCompletionItem(decl));
        }

        QJsonObject result;
        result.insert(QStringLiteral("isIncomplete"), false);
        result.insert(QStringLiteral("items"), items);
        return result;
    }

    ///可见局部变量：由内向外
    QVector<int> visibleScopes;
    for(int i = 0; i < document.model.scopes.size(); ++i)
    {
        if(contains(document.model.scopes.at(i).range, pos))
        {
            visibleScopes.append(i);
        }
    }
    std::sort(visibleScopes.begin(), visibleScopes.end(), [&](int a, int b)
    {
        return document.model.scopes.at(a).depth > document.model.scopes.at(b).depth;
    });

    for(int scopeIndex : visibleScopes)
    {
        const Scope& scope = document.model.scopes.at(scopeIndex);
        for(const Decl& decl : scope.vars)
        {
            if(decl.nameRange.startLine > pos.line
                || (decl.nameRange.startLine == pos.line
                    && decl.nameRange.startCharacter > pos.character))
            {
                continue;
            }
            addItem(makeCompletionItem(decl));
        }
    }

    for(const Decl& decl : document.model.decls)
    {
        if(decl.owner.isEmpty() && decl.kind != QLatin1String("local")
            && decl.kind != QLatin1String("param") && decl.kind != QLatin1String("for"))
        {
            addItem(makeCompletionItem(decl));
        }
    }

    for(const Decl& decl : index.globals())
    {
        addItem(makeCompletionItem(decl));
    }

    for(const ClassDef& cls : document.model.classes)
    {
        Decl decl;
        decl.name = cls.name;
        decl.kind = QStringLiteral("class");
        decl.doc = cls.doc;
        addItem(makeCompletionItem(decl));
    }

    for(const ClassDef& cls : index.classes())
    {
        Decl decl;
        decl.name = cls.name;
        decl.kind = QStringLiteral("class");
        decl.doc = cls.doc;
        addItem(makeCompletionItem(decl));
    }

    for(const QString& name : builtinGlobals())
    {
        addItem(makeSimpleItem(name, 3, QStringLiteral("Lua 标准库")));
    }

    for(const QString& library : builtinLibraries().keys())
    {
        addItem(makeSimpleItem(library, 9, QStringLiteral("Lua 标准库")));
    }

    for(const QString& keyword : luaKeywords())
    {
        addItem(makeSimpleItem(keyword, 14, QStringLiteral("关键字")));
    }

    for(const Snippet& snippet : builtinSnippets())
    {
        QJsonObject item = makeSimpleItem(snippet.label, 15, snippet.detail);
        item.insert(QStringLiteral("insertText"), snippet.insertText);
        item.insert(QStringLiteral("insertTextFormat"), 2);
        addItem(item);
    }

    QJsonObject result;
    result.insert(QStringLiteral("isIncomplete"), false);
    result.insert(QStringLiteral("items"), items);
    return result;
}

QJsonObject provideHover(const Document& document, const ProjectIndex& index,
                         const QJsonObject& params)
{
    const QJsonObject position = params.value(QStringLiteral("position")).toObject();
    const Position pos{ position.value(QStringLiteral("line")).toInt(),
                        position.value(QStringLiteral("character")).toInt() };
    const int offset = document.offsetAt(pos);

    const int tokenIndex = tokenIndexAt(document, offset);
    if(tokenIndex < 0)
    {
        return QJsonObject();
    }

    const Token& token = document.tokens.at(tokenIndex);
    if(token.kind != TokenKind::Name)
    {
        return QJsonObject();
    }

    const QStringList chain = chainAt(document, tokenIndex);
    const QString fullName = chain.join(QLatin1Char('.'));

    Decl decl;
    if(resolveChain(document, index, pos, fullName, &decl))
    {
        return makeHoverResult(decl, token);
    }

    ///成员在文档/工程里以 owner 形式声明
    if(chain.size() > 1)
    {
        const QString owner = chain.mid(0, chain.size() - 1).join(QLatin1Char('.'));
        if(findMemberInDocument(document, owner, chain.last(), &decl))
        {
            return makeHoverResult(decl, token);
        }
        for(const Decl& candidate : index.membersOf(owner))
        {
            if(candidate.name == chain.last())
            {
                return makeHoverResult(candidate, token);
            }
        }

        const auto library = builtinLibraries().constFind(owner);
        if(library != builtinLibraries().constEnd() && library->contains(chain.last()))
        {
            Decl builtin;
            builtin.name = chain.last();
            builtin.kind = QStringLiteral("function");
            builtin.typeName = QStringLiteral("function");
            builtin.doc = QStringLiteral("Lua 标准库 %1.%2").arg(owner, chain.last());
            return makeHoverResult(builtin, token);
        }
        return QJsonObject();
    }

    ///单个名字：标准库 / 全局函数
    if(builtinLibraries().contains(chain.first()))
    {
        Decl library;
        library.name = chain.first();
        library.kind = QStringLiteral("module");
        library.doc = QStringLiteral("Lua 标准库");
        return makeHoverResult(library, token);
    }
    if(builtinGlobals().contains(chain.first()))
    {
        Decl builtin;
        builtin.name = chain.first();
        builtin.kind = QStringLiteral("function");
        builtin.typeName = QStringLiteral("function");
        builtin.doc = QStringLiteral("Lua 标准库函数");
        return makeHoverResult(builtin, token);
    }

    return QJsonObject();
}

QJsonObject provideSignatureHelp(const Document& document, const ProjectIndex& index,
                                 const QJsonObject& params)
{
    const QJsonObject position = params.value(QStringLiteral("position")).toObject();
    const Position pos{ position.value(QStringLiteral("line")).toInt(),
                        position.value(QStringLiteral("character")).toInt() };
    const int offset = document.offsetAt(pos);

    QVector<int> stack;
    for(int i = 0; i < document.tokens.size(); ++i)
    {
        const Token& token = document.tokens.at(i);
        if(token.offset >= offset)
        {
            break;
        }
        if(token.isOp(QStringLiteral("(")))
        {
            stack.append(i);
        }
        else if(token.isOp(QStringLiteral(")")))
        {
            if(! stack.isEmpty())
            {
                stack.removeLast();
            }
        }
    }

    if(stack.isEmpty())
    {
        return QJsonObject();
    }

    const int openIndex = stack.last();
    if(openIndex <= 0)
    {
        return QJsonObject();
    }

    const QStringList chain = chainAt(document, openIndex - 1);
    if(chain.isEmpty())
    {
        return QJsonObject();
    }

    Decl decl;
    if(! resolveChain(document, index, pos, chain.join(QLatin1Char('.')), &decl))
    {
        const QString owner = chain.mid(0, chain.size() - 1).join(QLatin1Char('.'));
        bool found = false;
        if(chain.size() > 1)
        {
            found = findMemberInDocument(document, owner, chain.last(), &decl);
            if(! found)
            {
                for(const Decl& candidate : index.membersOf(owner))
                {
                    if(candidate.name == chain.last())
                    {
                        decl = candidate;
                        found = true;
                        break;
                    }
                }
            }
        }
        if(! found)
        {
            return QJsonObject();
        }
    }

    if(! isFunctionKind(decl))
    {
        return QJsonObject();
    }

    ///活动参数：统计同一层括号里的逗号
    int active = 0;
    int depth = 1;
    for(int i = openIndex + 1; i < document.tokens.size(); ++i)
    {
        const Token& token = document.tokens.at(i);
        if(token.offset >= offset)
        {
            break;
        }
        if(token.isOp(QStringLiteral("(")))
        {
            ++depth;
        }
        else if(token.isOp(QStringLiteral(")")))
        {
            --depth;
            if(depth <= 0)
            {
                break;
            }
        }
        else if(depth == 1 && token.isOp(QStringLiteral(",")))
        {
            ++active;
        }
    }

    QJsonObject signature;
    signature.insert(QStringLiteral("label"), functionLabel(decl));
    if(! decl.doc.isEmpty())
    {
        QJsonObject documentation;
        documentation.insert(QStringLiteral("kind"), QStringLiteral("markdown"));
        documentation.insert(QStringLiteral("value"), decl.doc);
        signature.insert(QStringLiteral("documentation"), documentation);
    }

    QJsonArray parameters;
    for(int i = 0; i < decl.params.size(); ++i)
    {
        QJsonObject parameter;
        parameter.insert(QStringLiteral("label"), parameterLabel(decl, i));
        parameters.append(parameter);
    }
    signature.insert(QStringLiteral("parameters"), parameters);
    signature.insert(QStringLiteral("activeParameter"), active);

    QJsonArray signatures;
    signatures.append(signature);

    QJsonObject result;
    result.insert(QStringLiteral("signatures"), signatures);
    result.insert(QStringLiteral("activeSignature"), 0);
    result.insert(QStringLiteral("activeParameter"), active);
    return result;
}

QJsonArray computeDiagnostics(const Document& document)
{
    QJsonArray diagnostics;

    auto addDiagnostic = [&](int startLine, int startCharacter, int endLine, int endCharacter,
                             const QString& message)
    {
        if(diagnostics.size() >= 300)
        {
            return;
        }

        QJsonObject diagnostic;
        diagnostic.insert(QStringLiteral("range"),
                          rangeToJson(startLine, startCharacter, endLine, endCharacter));
        diagnostic.insert(QStringLiteral("severity"), 1);
        diagnostic.insert(QStringLiteral("source"), QStringLiteral("lua"));
        diagnostic.insert(QStringLiteral("message"), message);
        diagnostics.append(diagnostic);
    };

    ///未闭合的字符串/注释
    for(const Token& token : document.tokens)
    {
        if(! token.unterminated)
        {
            continue;
        }

        QString message;
        if(token.kind == TokenKind::String)
        {
            message = QStringLiteral("未闭合的字符串");
        }
        else if(token.kind == TokenKind::LongString)
        {
            message = QStringLiteral("未闭合的长字符串");
        }
        else if(token.kind == TokenKind::Comment)
        {
            message = QStringLiteral("未闭合的长注释");
        }
        else
        {
            continue;
        }

        addDiagnostic(token.line, token.column, token.endLine, token.endColumn, message);
    }

    ///块结构平衡：function/if/do/repeat 与 end/until
    struct OpenBlock
    {
        QString kind;
        Token token;
    };
    QVector<OpenBlock> blocks;
    bool pendingDo = false;

    for(const Token& token : document.tokens)
    {
        if(token.kind != TokenKind::Keyword)
        {
            continue;
        }

        if(token.text == QLatin1String("function") || token.text == QLatin1String("if"))
        {
            blocks.append({ token.text, token });
        }
        else if(token.text == QLatin1String("for") || token.text == QLatin1String("while"))
        {
            blocks.append({ token.text, token });
            pendingDo = true;
        }
        else if(token.text == QLatin1String("do"))
        {
            if(pendingDo)
            {
                pendingDo = false;
            }
            else
            {
                blocks.append({ token.text, token });
            }
        }
        else if(token.text == QLatin1String("repeat"))
        {
            blocks.append({ token.text, token });
        }
        else if(token.text == QLatin1String("end"))
        {
            if(blocks.isEmpty())
            {
                addDiagnostic(token.line, token.column, token.endLine, token.endColumn,
                              QStringLiteral("多余的 end"));
            }
            else
            {
                blocks.removeLast();
            }
        }
        else if(token.text == QLatin1String("until"))
        {
            if(blocks.isEmpty())
            {
                addDiagnostic(token.line, token.column, token.endLine, token.endColumn,
                              QStringLiteral("多余的 until"));
            }
            else
            {
                blocks.removeLast();
            }
        }
    }

    for(int i = blocks.size() - 1; i >= 0; --i)
    {
        const OpenBlock& block = blocks.at(i);
        const QString closer = block.kind == QLatin1String("repeat")
                                   ? QStringLiteral("until")
                                   : QStringLiteral("end");
        addDiagnostic(block.token.line, block.token.column, block.token.endLine,
                      block.token.endColumn,
                      QStringLiteral("缺少 %1 以闭合此结构").arg(closer));
    }

    return diagnostics;
}

} // namespace lua
