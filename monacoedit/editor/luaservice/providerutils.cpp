#include "providerutils.h"

#include "document.h"
#include "projectindex.h"

namespace lua
{

QJsonObject positionToJson(int line, int character)
{
    QJsonObject object;
    object.insert(QStringLiteral("line"), line);
    object.insert(QStringLiteral("character"), character);
    return object;
}

QJsonObject rangeToJson(int startLine, int startCharacter, int endLine, int endCharacter)
{
    QJsonObject range;
    range.insert(QStringLiteral("start"), positionToJson(startLine, startCharacter));
    range.insert(QStringLiteral("end"), positionToJson(endLine, endCharacter));
    return range;
}

QJsonObject rangeToJson(const Range& range)
{
    return rangeToJson(range.startLine, range.startCharacter, range.endLine, range.endCharacter);
}

QJsonObject rangeToJson(const Token& token)
{
    return rangeToJson(token.line, token.column, token.endLine, token.endColumn);
}

bool contains(const Range& range, const Position& position)
{
    if(position.line < range.startLine || position.line > range.endLine)
    {
        return false;
    }
    if(position.line == range.startLine && position.character < range.startCharacter)
    {
        return false;
    }
    if(position.line == range.endLine && position.character > range.endCharacter)
    {
        return false;
    }
    return true;
}

bool isFunctionKind(const Decl& decl)
{
    return decl.kind == QLatin1String("function") || decl.kind == QLatin1String("method")
        || decl.typeName == QLatin1String("function");
}

QString parameterLabel(const Decl& decl, int index)
{
    QString label = decl.params.value(index);
    const QString type = decl.paramTypes.value(index);
    if(! type.isEmpty())
    {
        label += QStringLiteral(": ") + type;
    }
    return label;
}

QString functionLabel(const Decl& decl)
{
    QStringList params;
    for(int i = 0; i < decl.params.size(); ++i)
    {
        params.append(parameterLabel(decl, i));
    }

    QString label = decl.name + QLatin1Char('(') + params.join(QStringLiteral(", "))
        + QLatin1Char(')');
    if(! decl.returns.isEmpty())
    {
        QStringList returns;
        for(const QString& type : decl.returns)
        {
            returns.append(type);
        }
        label += QStringLiteral(" -> ") + returns.join(QStringLiteral(", "));
    }
    return label;
}

bool findVisibleLocal(const Document& document, const Position& position,
                      const QString& name, Decl* out)
{
    int bestDepth = -1;
    bool found = false;

    for(const Scope& scope : document.model.scopes)
    {
        if(! contains(scope.range, position))
        {
            continue;
        }
        const auto it = scope.vars.constFind(name);
        if(it == scope.vars.constEnd())
        {
            continue;
        }
        if(scope.depth >= bestDepth)
        {
            bestDepth = scope.depth;
            *out = it.value();
            found = true;
        }
    }

    if(found && out->kind == QLatin1String("param"))
    {
        return true;
    }
    return found;
}

bool findDocumentGlobal(const Document& document, const QString& name, Decl* out)
{
    for(const Decl& decl : document.model.decls)
    {
        if(decl.owner.isEmpty() && decl.name == name && decl.kind != QLatin1String("local")
            && decl.kind != QLatin1String("param") && decl.kind != QLatin1String("for"))
        {
            *out = decl;
            return true;
        }
    }
    return false;
}

bool findClass(const Document& document, const ProjectIndex& index, const QString& name,
               ClassDef* out)
{
    const auto it = index.classes().constFind(name);
    if(it != index.classes().constEnd())
    {
        *out = it.value();
        return true;
    }

    for(const ClassDef& cls : document.model.classes)
    {
        if(cls.name == name)
        {
            *out = cls;
            return true;
        }
    }
    return false;
}

bool findMemberInDocument(const Document& document, const QString& owner, const QString& name,
                          Decl* out)
{
    for(const Decl& decl : document.model.decls)
    {
        if(decl.owner == owner && decl.name == name)
        {
            *out = decl;
            return true;
        }
    }
    return false;
}

bool resolveChain(const Document& document, const ProjectIndex& index,
                  const Position& position, const QString& chain, Decl* out)
{
    const QStringList parts = chain.split(QLatin1Char('.'));
    if(parts.isEmpty() || parts.first().isEmpty())
    {
        return false;
    }

    Decl current;
    bool found = false;

    if(findVisibleLocal(document, position, parts.first(), &current))
    {
        found = true;
    }
    else if(findDocumentGlobal(document, parts.first(), &current))
    {
        found = true;
    }
    else
    {
        const auto it = index.globals().constFind(parts.first());
        if(it != index.globals().constEnd())
        {
            current = it.value();
            found = true;
        }
    }

    if(! found)
    {
        ClassDef cls;
        if(! findClass(document, index, parts.first(), &cls))
        {
            return false;
        }

        current.name = cls.name;
        current.kind = QStringLiteral("class");
        current.doc = cls.doc;
        current.members = cls.fields;

        for(int i = 1; i < parts.size(); ++i)
        {
            bool step = false;
            for(const Decl& member : current.members)
            {
                if(member.name == parts.at(i))
                {
                    current = member;
                    step = true;
                    break;
                }
            }
            if(! step)
            {
                return false;
            }
        }

        *out = current;
        return true;
    }

    for(int i = 1; i < parts.size(); ++i)
    {
        const QString& part = parts.at(i);
        bool step = false;

        for(const Decl& member : current.members)
        {
            if(member.name == part)
            {
                current = member;
                step = true;
                break;
            }
        }

        if(! step)
        {
            const QString owner = parts.mid(0, i).join(QLatin1Char('.'));
            Decl member;
            if(findMemberInDocument(document, owner, part, &member))
            {
                current = member;
                step = true;
            }
            else
            {
                const QVector<Decl> projectMembers = index.membersOf(owner);
                for(const Decl& candidate : projectMembers)
                {
                    if(candidate.name == part)
                    {
                        current = candidate;
                        step = true;
                        break;
                    }
                }
            }
        }

        if(! step)
        {
            return false;
        }
    }

    *out = current;
    return true;
}

int tokenIndexAt(const Document& document, int offset)
{
    int fallback = -1;
    for(int i = 0; i < document.tokens.size(); ++i)
    {
        const Token& token = document.tokens.at(i);
        if(token.kind == TokenKind::Eof)
        {
            break;
        }
        if(token.kind != TokenKind::Name && token.kind != TokenKind::Keyword)
        {
            continue;
        }
        if(offset >= token.offset && offset < token.endOffset)
        {
            return i;
        }
        if(offset == token.endOffset)
        {
            fallback = i;
        }
    }
    return fallback;
}

QStringList chainAt(const Document& document, int index)
{
    QStringList parts;
    int k = index;
    if(k < 0 || k >= document.tokens.size())
    {
        return parts;
    }

    parts.prepend(document.tokens.at(k).text);
    while(k >= 2
          && (document.tokens.at(k - 1).isOp(QStringLiteral("."))
              || document.tokens.at(k - 1).isOp(QStringLiteral(":")))
          && document.tokens.at(k - 2).kind == TokenKind::Name)
    {
        parts.prepend(document.tokens.at(k - 2).text);
        k -= 2;
    }
    return parts;
}

} // namespace lua
