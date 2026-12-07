#include "providers2.h"

#include "declcollector.h"
#include "lulexer.h"
#include "projectindex.h"
#include "providerutils.h"

#include <QDir>
#include <QFile>
#include <QFileInfo>
#include <QPair>
#include <QRegularExpression>
#include <QSaveFile>
#include <QSet>
#include <QStringList>
#include <QUrl>

#include <algorithm>

namespace lua
{

namespace
{

Position positionFromParams(const QJsonObject& params)
{
    const QJsonObject position = params.value(QStringLiteral("position")).toObject();
    Position pos;
    pos.line = position.value(QStringLiteral("line")).toInt();
    pos.character = position.value(QStringLiteral("character")).toInt();
    return pos;
}

Range tokenRange(const Token& token)
{
    Range range;
    range.startLine = token.line;
    range.startCharacter = token.column;
    range.endLine = token.endLine;
    range.endCharacter = token.endColumn;
    return range;
}

bool sameRange(const Range& a, const Range& b)
{
    return a.startLine == b.startLine && a.startCharacter == b.startCharacter
        && a.endLine == b.endLine && a.endCharacter == b.endCharacter;
}

QJsonObject locationJson(const QString& uri, const Range& range)
{
    QJsonObject location;
    location.insert(QStringLiteral("uri"), uri);
    location.insert(QStringLiteral("range"), rangeToJson(range));
    return location;
}

QJsonObject declLocation(const Document& document, const Decl& decl)
{
    if(decl.path.isEmpty())
    {
        return locationJson(document.uri, decl.nameRange);
    }
    return locationJson(QUrl::fromLocalFile(decl.path).toString(), decl.nameRange);
}

QString unquoteString(const QString& raw)
{
    if(raw.size() >= 2)
    {
        const QChar quote = raw.at(0);
        if((quote == QLatin1Char('"') || quote == QLatin1Char('\'')) && raw.endsWith(quote))
        {
            return raw.mid(1, raw.size() - 2);
        }
    }

    if(raw.startsWith(QLatin1Char('[')))
    {
        int i = 1;
        while(i < raw.size() && raw.at(i) == QLatin1Char('='))
        {
            ++i;
        }
        if(i < raw.size() && raw.at(i) == QLatin1Char('['))
        {
            const int contentStart = i + 1;
            const int suffix = i + 1;
            if(raw.size() >= contentStart + suffix)
            {
                return raw.mid(contentStart, raw.size() - contentStart - suffix);
            }
        }
    }

    return raw;
}

bool isStringToken(const Token& token)
{
    return token.kind == TokenKind::String || token.kind == TokenKind::LongString;
}

///光标位于 require 调用（函数名或参数字符串）上时返回模块名
QString requireModuleAt(const Document& document, int index)
{
    const QVector<Token>& tokens = document.tokens;
    if(index < 0 || index >= tokens.size())
    {
        return QString();
    }

    const Token& token = tokens.at(index);
    if(token.kind == TokenKind::Name && token.text == QLatin1String("require"))
    {
        int next = index + 1;
        if(next < tokens.size() && tokens.at(next).isOp(QStringLiteral("(")))
        {
            ++next;
        }
        if(next < tokens.size() && isStringToken(tokens.at(next)))
        {
            return unquoteString(tokens.at(next).text);
        }
        return QString();
    }

    if(isStringToken(token) && index >= 2 && tokens.at(index - 1).isOp(QStringLiteral("("))
        && tokens.at(index - 2).kind == TokenKind::Name
        && tokens.at(index - 2).text == QLatin1String("require"))
    {
        return unquoteString(token.text);
    }

    if(isStringToken(token) && index >= 1 && tokens.at(index - 1).kind == TokenKind::Name
        && tokens.at(index - 1).text == QLatin1String("require"))
    {
        return unquoteString(token.text);
    }

    return QString();
}

QString resolveModuleFile(const QString& module, const QString& root)
{
    if(module.isEmpty() || root.isEmpty())
    {
        return QString();
    }

    QString relative = module;
    relative.replace(QLatin1Char('.'), QLatin1Char('/'));

    const QDir dir(root);
    const QStringList candidates = {
        dir.filePath(relative + QStringLiteral(".lua")),
        dir.filePath(relative + QStringLiteral("/init.lua")),
    };

    for(const QString& candidate : candidates)
    {
        const QFileInfo info(candidate);
        if(info.exists() && info.isFile())
        {
            return info.absoluteFilePath();
        }
    }
    return QString();
}

bool loadFileDocument(const QString& path, Document* out)
{
    QFile file(path);
    if(! file.open(QIODevice::ReadOnly))
    {
        return false;
    }

    QByteArray raw = file.readAll();
    if(raw.startsWith("\xEF\xBB\xBF"))
    {
        raw = raw.mid(3);
    }

    out->path = path;
    out->uri = QUrl::fromLocalFile(path).toString();
    out->setContent(QString::fromUtf8(raw), 1);
    return true;
}

///声明是否由 `local x = require("mod")` / `x = require("mod")` 初始化
QString requireModuleOfDecl(const Document& document, const Decl& decl)
{
    const int offset = document.offsetAt(
        Position{ decl.nameRange.startLine, decl.nameRange.startCharacter });
    const int index = tokenIndexAt(document, offset);
    if(index < 0)
    {
        return QString();
    }

    const QVector<Token>& tokens = document.tokens;
    int next = index + 1;
    if(next < tokens.size() && tokens.at(next).isOp(QStringLiteral("=")))
    {
        ++next;
    }
    if(next >= tokens.size() || tokens.at(next).kind != TokenKind::Name
        || tokens.at(next).text != QLatin1String("require"))
    {
        return QString();
    }

    ++next;
    if(next < tokens.size() && tokens.at(next).isOp(QStringLiteral("(")))
    {
        ++next;
    }
    if(next < tokens.size() && isStringToken(tokens.at(next)))
    {
        return unquoteString(tokens.at(next).text);
    }
    return QString();
}

///在模块文件里按名字找声明，优先顶层声明
bool findModuleDecl(const Document& module, const QString& name, Decl* out)
{
    for(const Decl& decl : module.model.decls)
    {
        if(decl.name == name && decl.owner.isEmpty())
        {
            *out = decl;
            return true;
        }
    }
    for(const Decl& decl : module.model.decls)
    {
        if(decl.name == name)
        {
            *out = decl;
            return true;
        }
    }
    return false;
}

int symbolKindOf(const Decl& decl)
{
    ///LSP SymbolKind：Class=5 Method=6 Field=8 Function=12 Variable=13 Module=2
    if(decl.kind == QLatin1String("method"))
    {
        return 6;
    }
    if(decl.kind == QLatin1String("function"))
    {
        return 12;
    }
    if(decl.kind == QLatin1String("field"))
    {
        return 8;
    }
    if(decl.kind == QLatin1String("class"))
    {
        return 5;
    }
    if(decl.kind == QLatin1String("module"))
    {
        return 2;
    }
    if(decl.kind == QLatin1String("global") && decl.typeName == QLatin1String("function"))
    {
        return 12;
    }
    return 13;
}

QString symbolDetail(const Decl& decl)
{
    if(isFunctionKind(decl))
    {
        return functionLabel(decl);
    }
    return decl.typeName;
}

QJsonObject makeSymbol(const Decl& decl, const QVector<QJsonObject>& children)
{
    Range range = decl.range;
    if(range.endLine < decl.nameRange.endLine
        || (range.endLine == decl.nameRange.endLine
            && range.endCharacter < decl.nameRange.endCharacter))
    {
        range.endLine = decl.nameRange.endLine;
        range.endCharacter = decl.nameRange.endCharacter;
    }
    if(range.startLine > decl.nameRange.startLine)
    {
        range.startLine = decl.nameRange.startLine;
        range.startCharacter = decl.nameRange.startCharacter;
    }

    QJsonObject symbol;
    symbol.insert(QStringLiteral("name"), decl.name);
    const QString detail = symbolDetail(decl);
    if(! detail.isEmpty())
    {
        symbol.insert(QStringLiteral("detail"), detail);
    }
    symbol.insert(QStringLiteral("kind"), symbolKindOf(decl));
    symbol.insert(QStringLiteral("range"), rangeToJson(range));
    symbol.insert(QStringLiteral("selectionRange"), rangeToJson(decl.nameRange));

    if(! children.isEmpty())
    {
        QJsonArray array;
        for(const QJsonObject& child : children)
        {
            array.append(child);
        }
        symbol.insert(QStringLiteral("children"), array);
    }
    return symbol;
}

///声明所在的最近作用域是否为文件作用域
bool isTopScopeDecl(const Document& document, const Decl& decl)
{
    const Position position{ decl.nameRange.startLine, decl.nameRange.startCharacter };
    int depth = -1;
    for(const Scope& scope : document.model.scopes)
    {
        if(contains(scope.range, position) && scope.depth > depth)
        {
            depth = scope.depth;
        }
    }
    return depth <= 0;
}

Range unionRange(Range range, const Range& other)
{
    if(range.startLine > other.startLine
        || (range.startLine == other.startLine
            && range.startCharacter > other.startCharacter))
    {
        range.startLine = other.startLine;
        range.startCharacter = other.startCharacter;
    }
    if(range.endLine < other.endLine
        || (range.endLine == other.endLine && range.endCharacter < other.endCharacter))
    {
        range.endLine = other.endLine;
        range.endCharacter = other.endCharacter;
    }
    return range;
}

bool isValidIdentifier(const QString& name)
{
    static const QRegularExpression pattern(
        QStringLiteral("^[A-Za-z_][A-Za-z0-9_]*$"));
    if(! pattern.match(name).hasMatch())
    {
        return false;
    }

    static const QSet<QString> keywords = {
        QStringLiteral("and"),     QStringLiteral("break"),  QStringLiteral("do"),
        QStringLiteral("else"),    QStringLiteral("elseif"), QStringLiteral("end"),
        QStringLiteral("false"),   QStringLiteral("for"),    QStringLiteral("function"),
        QStringLiteral("goto"),    QStringLiteral("if"),     QStringLiteral("in"),
        QStringLiteral("local"),   QStringLiteral("nil"),    QStringLiteral("not"),
        QStringLiteral("or"),      QStringLiteral("repeat"), QStringLiteral("return"),
        QStringLiteral("then"),    QStringLiteral("true"),   QStringLiteral("until"),
        QStringLiteral("while"),
    };
    return ! keywords.contains(name);
}

struct RenameTarget
{
    bool valid = false;
    QString reject;
    QString name;
    QString kind;   ///< local / global / member
    QString owner;
    Decl decl;
    Range tokenRange;
};

void rejectTarget(RenameTarget* target, const QString& reason)
{
    target->valid = false;
    target->reject = reason;
}

void resolveRenameTarget(const Document& document, const ProjectIndex& index,
                         const Position& position, RenameTarget* target)
{
    const int offset = document.offsetAt(position);
    const int indexAtCursor = tokenIndexAt(document, offset);
    if(indexAtCursor < 0)
    {
        rejectTarget(target, QStringLiteral("请把光标放在要重命名的名称上"));
        return;
    }

    const Token& token = document.tokens.at(indexAtCursor);
    if(token.kind != TokenKind::Name)
    {
        rejectTarget(target, QStringLiteral("只能重命名变量、函数或表字段"));
        return;
    }

    target->name = token.text;
    target->tokenRange = tokenRange(token);

    const QStringList chain = chainAt(document, indexAtCursor);
    if(chain.size() > 1)
    {
        const QString owner = chain.mid(0, chain.size() - 1).join(QLatin1Char('.'));
        Decl member;
        bool found = findMemberInDocument(document, owner, chain.last(), &member);
        if(! found)
        {
            for(const Decl& candidate : index.membersOf(owner))
            {
                if(candidate.name == chain.last())
                {
                    member = candidate;
                    found = true;
                    break;
                }
            }
        }

        if(! found)
        {
            rejectTarget(target, QStringLiteral("无法定位成员 %1.%2 的定义（可能是动态字段），已取消重命名")
                                     .arg(owner, chain.last()));
            return;
        }

        target->valid = true;
        target->kind = QStringLiteral("member");
        target->owner = owner;
        target->decl = member;
        return;
    }

    Decl local;
    if(findVisibleLocal(document, position, token.text, &local))
    {
        target->valid = true;
        target->kind = QStringLiteral("local");
        target->decl = local;
        return;
    }

    Decl global;
    if(findDocumentGlobal(document, token.text, &global))
    {
        target->valid = true;
        target->kind = QStringLiteral("global");
        target->decl = global;
        return;
    }

    const auto it = index.globals().constFind(token.text);
    if(it != index.globals().constEnd())
    {
        target->valid = true;
        target->kind = QStringLiteral("global");
        target->decl = it.value();
        return;
    }

    ClassDef cls;
    if(findClass(document, index, token.text, &cls))
    {
        rejectTarget(target, QStringLiteral("暂不支持重命名类/类型 %1").arg(token.text));
        return;
    }

    rejectTarget(target, QStringLiteral("找不到 %1 的定义").arg(token.text));
}

///收集目标在单个文件里的所有出现位置
QVector<Range> collectRanges(const Document& document, const ProjectIndex& index,
                             const RenameTarget& target)
{
    QVector<Range> ranges;
    const QString memberPath = target.owner + QLatin1Char('.') + target.name;

    for(int i = 0; i < document.tokens.size(); ++i)
    {
        const Token& token = document.tokens.at(i);
        if(token.kind != TokenKind::Name || token.text != target.name)
        {
            continue;
        }

        const QStringList chain = chainAt(document, i);
        if(target.kind == QLatin1String("member"))
        {
            if(chain.join(QLatin1Char('.')) == memberPath)
            {
                ranges.append(tokenRange(token));
            }
            continue;
        }

        if(chain.size() != 1)
        {
            continue;
        }

        if(target.kind == QLatin1String("local"))
        {
            Decl resolved;
            const Position position{ token.line, token.column };
            if(resolveChain(document, index, position, target.name, &resolved)
                && resolved.kind == target.decl.kind
                && sameRange(resolved.nameRange, target.decl.nameRange))
            {
                ranges.append(tokenRange(token));
            }
            continue;
        }

        ///全局按名字重命名，但跳过被局部变量遮蔽的位置
        Decl shadow;
        if(findVisibleLocal(document, Position{ token.line, token.column }, target.name, &shadow))
        {
            continue;
        }
        ranges.append(tokenRange(token));
    }

    return ranges;
}

QString applyRanges(const Document& document, const QVector<Range>& ranges, const QString& newName)
{
    QVector<QPair<int, int>> offsets;
    offsets.reserve(ranges.size());
    for(const Range& range : ranges)
    {
        offsets.append(qMakePair(document.offsetAt(Position{ range.startLine, range.startCharacter }),
                                document.offsetAt(Position{ range.endLine, range.endCharacter })));
    }

    std::sort(offsets.begin(), offsets.end(), [](const QPair<int, int>& a,
                                                 const QPair<int, int>& b)
    {
        return a.first > b.first;
    });

    QString text = document.text;
    for(const QPair<int, int>& offset : offsets)
    {
        if(offset.first < 0 || offset.second <= offset.first
            || offset.second > text.size())
        {
            continue;
        }
        text.replace(offset.first, offset.second - offset.first, newName);
    }
    return text;
}

bool writeFile(const QString& path, const QString& text)
{
    QFile source(path);
    bool hasBom = false;
    if(source.open(QIODevice::ReadOnly))
    {
        hasBom = source.read(3) == QByteArray("\xEF\xBB\xBF");
    }

    QSaveFile output(path);
    if(! output.open(QIODevice::WriteOnly))
    {
        return false;
    }
    if(hasBom)
    {
        output.write("\xEF\xBB\xBF");
    }
    output.write(text.toUtf8());
    return output.commit();
}

const Document* findOpenDocument(const QHash<QString, Document>& documents, const QString& path)
{
    for(auto it = documents.constBegin(); it != documents.constEnd(); ++it)
    {
        if(it.value().path == path)
        {
            return &it.value();
        }
    }
    return nullptr;
}

QJsonObject rejectRename(const RenameTarget& target)
{
    QJsonObject result;
    result.insert(QStringLiteral("error"), target.reject.isEmpty()
                                                ? QStringLiteral("无法重命名此符号")
                                                : target.reject);
    return result;
}

} // namespace

QJsonObject provideDefinition(const Document& document, const ProjectIndex& index,
                              const QJsonObject& params)
{
    const Position position = positionFromParams(params);
    const int offset = document.offsetAt(position);
    const int indexAtCursor = tokenIndexAt(document, offset);
    if(indexAtCursor < 0)
    {
        return QJsonObject();
    }

    ///require 模块名 → 模块文件
    const QString module = requireModuleAt(document, indexAtCursor);
    if(! module.isEmpty())
    {
        const QString path = resolveModuleFile(module, index.root());
        if(! path.isEmpty())
        {
            return locationJson(QUrl::fromLocalFile(path).toString(), Range());
        }
        return QJsonObject();
    }

    const Token& token = document.tokens.at(indexAtCursor);
    if(token.kind != TokenKind::Name)
    {
        return QJsonObject();
    }

    const QStringList chain = chainAt(document, indexAtCursor);
    const QString fullName = chain.join(QLatin1Char('.'));

    Decl decl;
    if(resolveChain(document, index, position, fullName, &decl)
        && decl.kind != QLatin1String("class"))
    {
        return declLocation(document, decl);
    }

    if(chain.size() > 1)
    {
        const QString owner = chain.mid(0, chain.size() - 1).join(QLatin1Char('.'));
        Decl member;
        if(findMemberInDocument(document, owner, chain.last(), &member))
        {
            return declLocation(document, member);
        }
        for(const Decl& candidate : index.membersOf(owner))
        {
            if(candidate.name == chain.last())
            {
                return declLocation(document, candidate);
            }
        }

        ///本地基对象来自 require 时，进入模块文件找成员
        Decl base;
        if(findVisibleLocal(document, position, chain.first(), &base))
        {
            const QString baseModule = requireModuleOfDecl(document, base);
            const QString path = resolveModuleFile(baseModule, index.root());
            if(! path.isEmpty())
            {
                Document moduleDocument;
                if(loadFileDocument(path, &moduleDocument))
                {
                    Decl moduleDecl;
                    if(findModuleDecl(moduleDocument, chain.last(), &moduleDecl))
                    {
                        return declLocation(moduleDocument, moduleDecl);
                    }
                }
            }
        }
        return QJsonObject();
    }

    ClassDef cls;
    if(findClass(document, index, chain.first(), &cls))
    {
        return QJsonObject();
    }

    return QJsonObject();
}

QJsonArray provideDocumentSymbol(const Document& document, const QJsonObject&)
{
    QVector<Decl> topLevel;
    QHash<QString, QVector<Decl>> members;
    QStringList ownerOrder;

    for(const Decl& decl : document.model.decls)
    {
        if(! decl.owner.isEmpty())
        {
            if(! members.contains(decl.owner))
            {
                ownerOrder.append(decl.owner);
            }
            members[decl.owner].append(decl);
            continue;
        }

        if(decl.kind == QLatin1String("param") || decl.kind == QLatin1String("for"))
        {
            continue;
        }
        if(decl.kind == QLatin1String("local") && ! isTopScopeDecl(document, decl))
        {
            continue;
        }
        topLevel.append(decl);
    }

    struct Entry
    {
        int line;
        QJsonObject symbol;
    };
    QVector<Entry> entries;

    auto addEntry = [&](const QJsonObject& symbol)
    {
        const QJsonObject range = symbol.value(QStringLiteral("range")).toObject();
        const int line = range.value(QStringLiteral("start")).toObject()
                             .value(QStringLiteral("line")).toInt();
        entries.append({ line, symbol });
    };

    for(const Decl& decl : topLevel)
    {
        addEntry(makeSymbol(decl, {}));
    }

    for(const QString& owner : ownerOrder)
    {
        const QVector<Decl>& decls = members.value(owner);
        if(decls.isEmpty())
        {
            continue;
        }

        Range groupRange = decls.first().range;
        QVector<QJsonObject> children;
        for(const Decl& decl : decls)
        {
            groupRange = unionRange(groupRange, decl.range);
            children.append(makeSymbol(decl, {}));
        }

        Decl group;
        group.name = owner;
        group.kind = QStringLiteral("module");
        group.range = groupRange;
        group.nameRange = decls.first().nameRange;
        addEntry(makeSymbol(group, children));
    }

    std::sort(entries.begin(), entries.end(), [](const Entry& a, const Entry& b)
    {
        return a.line < b.line;
    });

    QJsonArray symbols;
    for(const Entry& entry : entries)
    {
        symbols.append(entry.symbol);
    }
    return symbols;
}

QJsonObject providePrepareRename(const Document& document, const ProjectIndex& index,
                                 const QJsonObject& params)
{
    RenameTarget target;
    resolveRenameTarget(document, index, positionFromParams(params), &target);
    if(! target.valid)
    {
        return rejectRename(target);
    }

    QJsonObject result;
    result.insert(QStringLiteral("range"), rangeToJson(target.tokenRange));
    result.insert(QStringLiteral("placeholder"), target.name);
    return result;
}

QJsonObject provideRename(const Document& document, const ProjectIndex& index,
                          const QJsonObject& params,
                          const QHash<QString, Document>& documents)
{
    RenameTarget target;
    resolveRenameTarget(document, index, positionFromParams(params), &target);
    if(! target.valid)
    {
        return rejectRename(target);
    }

    const QString newName = params.value(QStringLiteral("newName")).toString();
    if(! isValidIdentifier(newName))
    {
        RenameTarget invalid = target;
        rejectTarget(&invalid, QStringLiteral("“%1”不是合法的 Lua 标识符").arg(newName));
        return rejectRename(invalid);
    }

    QJsonObject changes;

    auto addChanges = [&](const QString& uri, const QVector<Range>& ranges)
    {
        if(ranges.isEmpty())
        {
            return;
        }

        QJsonArray edits;
        for(const Range& range : ranges)
        {
            QJsonObject edit;
            edit.insert(QStringLiteral("range"), rangeToJson(range));
            edit.insert(QStringLiteral("newText"), newName);
            edits.append(edit);
        }
        changes.insert(uri, edits);
    };

    ///当前文档（一定已打开）
    addChanges(document.uri, collectRanges(document, index, target));

    if(target.kind == QLatin1String("local"))
    {
        QJsonObject result;
        result.insert(QStringLiteral("changes"), changes);
        return result;
    }

    ///工程内其他文件：打开的交给编辑器，未打开的由宿主直接写回
    QStringList paths = index.files();
    if(! document.path.isEmpty() && ! paths.contains(document.path))
    {
        paths.append(document.path);
    }

    for(const QString& path : paths)
    {
        if(! document.path.isEmpty() && path == document.path)
        {
            continue;
        }

        const Document* opened = findOpenDocument(documents, path);
        Document fromFile;
        const Document* source = opened;
        if(! source)
        {
            if(! loadFileDocument(path, &fromFile))
            {
                continue;
            }
            source = &fromFile;
        }

        const QVector<Range> ranges = collectRanges(*source, index, target);
        if(ranges.isEmpty())
        {
            continue;
        }

        if(opened)
        {
            addChanges(opened->uri, ranges);
        }
        else
        {
            writeFile(path, applyRanges(*source, ranges, newName));
        }
    }

    QJsonObject result;
    result.insert(QStringLiteral("changes"), changes);
    return result;
}

QJsonArray provideFormatting(const Document& document, const QJsonObject& params)
{
    const QJsonObject options = params.value(QStringLiteral("options")).toObject();
    const int tabSize = qBound(1, options.value(QStringLiteral("tabSize")).toInt(4), 16);
    const bool insertSpaces = options.value(QStringLiteral("insertSpaces")).toBool(true);

    ///长字符串内容不能动；注释行的行尾空白属于注释 token，也一并保护
    QSet<int> protectedLines;
    for(const Token& token : document.tokens)
    {
        if(token.kind == TokenKind::Comment)
        {
            for(int line = token.line; line <= token.endLine; ++line)
            {
                protectedLines.insert(line);
            }
        }
        else if(token.kind == TokenKind::LongString && token.endLine > token.line)
        {
            for(int line = token.line; line <= token.endLine; ++line)
            {
                protectedLines.insert(line);
            }
        }
    }

    const bool crlf = document.text.contains(QStringLiteral("\r\n"));
    const QString eol = crlf ? QStringLiteral("\r\n") : QStringLiteral("\n");

    QStringList lines = document.text.split(QLatin1Char('\n'));
    for(int i = 0; i < lines.size(); ++i)
    {
        QString line = lines.at(i);
        const bool hadCr = line.endsWith(QLatin1Char('\r'));
        if(hadCr)
        {
            line.chop(1);
        }

        if(! protectedLines.contains(i))
        {
            ///行首缩进归一：制表符按 tabSize 展开后统一为空格/制表符
            QString body = line;
            int columns = 0;
            int pos = 0;
            while(pos < body.size())
            {
                const QChar ch = body.at(pos);
                if(ch == QLatin1Char(' '))
                {
                    ++columns;
                    ++pos;
                }
                else if(ch == QLatin1Char('\t'))
                {
                    columns = ((columns / tabSize) + 1) * tabSize;
                    ++pos;
                }
                else
                {
                    break;
                }
            }
            body = body.mid(pos);
            while(body.endsWith(QLatin1Char(' ')) || body.endsWith(QLatin1Char('\t')))
            {
                body.chop(1);
            }

            QString indent;
            if(insertSpaces)
            {
                indent = QString(columns, QLatin1Char(' '));
            }
            else
            {
                indent = QString(columns / tabSize, QLatin1Char('\t'))
                    + QString(columns % tabSize, QLatin1Char(' '));
            }
            line = body.isEmpty() ? QString() : indent + body;
        }

        lines[i] = line + (hadCr ? QStringLiteral("\r") : QString());
    }

    QString formatted = lines.join(QLatin1Char('\n'));
    if(! protectedLines.contains(lines.size() - 1))
    {
        while(formatted.endsWith(QLatin1Char('\n')) || formatted.endsWith(QLatin1Char('\r')))
        {
            formatted.chop(1);
        }
        formatted += eol;
    }

    if(formatted == document.text)
    {
        return QJsonArray();
    }

    ///格式化前后词法单元必须完全一致，否则放弃返回
    Lexer lexer(formatted);
    const QVector<Token> newTokens = lexer.lex();
    if(newTokens.size() != document.tokens.size())
    {
        return QJsonArray();
    }
    for(int i = 0; i < newTokens.size(); ++i)
    {
        if(newTokens.at(i).kind != document.tokens.at(i).kind
            || newTokens.at(i).text != document.tokens.at(i).text)
        {
            return QJsonArray();
        }
    }

    const Position end = document.positionAt(document.text.size());
    QJsonObject edit;
    edit.insert(QStringLiteral("range"), rangeToJson(0, 0, end.line, end.character));
    edit.insert(QStringLiteral("newText"), formatted);

    QJsonArray edits;
    edits.append(edit);
    return edits;
}

} // namespace lua
