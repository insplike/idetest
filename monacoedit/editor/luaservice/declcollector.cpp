#include "declcollector.h"

#include <QRegularExpression>

namespace lua
{

namespace
{

Range tokenRange(const Token& token)
{
    Range range;
    range.startLine = token.line;
    range.startCharacter = token.column;
    range.endLine = token.endLine;
    range.endCharacter = token.endColumn;
    return range;
}

QString literalType(const Token& token)
{
    switch(token.kind)
    {
    case TokenKind::String:
    case TokenKind::LongString:
        return QStringLiteral("string");
    case TokenKind::Number:
        return QStringLiteral("number");
    default:
        break;
    }

    if(token.kind == TokenKind::Keyword)
    {
        if(token.text == QLatin1String("true") || token.text == QLatin1String("false"))
        {
            return QStringLiteral("boolean");
        }
        if(token.text == QLatin1String("nil"))
        {
            return QStringLiteral("nil");
        }
    }

    return QString();
}

QString unquoteKey(const QString& text)
{
    if(text.size() >= 2 && (text.at(0) == QLatin1Char('\'') || text.at(0) == QLatin1Char('"')))
    {
        return text.mid(1, text.size() - 2);
    }
    return text;
}

} // namespace

class Collector
{
public:
    FileModel run(const QVector<Token>& tokens, int textLength);

private:
    struct Frame
    {
        int scope = 0;
        QString kind;
        bool suppressDo = false;
    };

    const Token* at(int index) const
    {
        return (index >= 0 && index < m_tokens.size()) ? &m_tokens.at(index) : nullptr;
    }

    bool isOp(int index, const char* op) const
    {
        const Token* token = at(index);
        return token && token->isOp(QString::fromLatin1(op));
    }

    bool isKw(int index, const char* kw) const
    {
        const Token* token = at(index);
        return token && token->kind == TokenKind::Keyword
            && token->text == QString::fromLatin1(kw);
    }

    int currentScope() const
    {
        return m_stack.isEmpty() ? 0 : m_stack.last().scope;
    }

    void pushScope(const QString& kind, const Token& start, bool suppressDo = false)
    {
        Scope scope;
        scope.parent = currentScope();
        scope.depth = m_stack.size();
        scope.range.startLine = start.line;
        scope.range.startCharacter = start.column;
        scope.range.endLine = m_endLine;
        scope.range.endCharacter = m_endColumn;

        Frame frame;
        frame.scope = m_file.scopes.size();
        frame.kind = kind;
        frame.suppressDo = suppressDo;
        m_file.scopes.append(scope);
        m_stack.append(frame);
    }

    void popScope(const Token& end)
    {
        if(m_stack.size() <= 1)
        {
            return;
        }

        Frame frame = m_stack.takeLast();
        if(frame.scope < m_file.scopes.size())
        {
            Scope& scope = m_file.scopes[frame.scope];
            scope.range.endLine = end.endLine;
            scope.range.endCharacter = end.endColumn;
        }
    }

    void addScopeVar(int scopeIndex, const Decl& decl)
    {
        if(scopeIndex >= 0 && scopeIndex < m_file.scopes.size())
        {
            m_file.scopes[scopeIndex].vars.insert(decl.name, decl);
        }
    }

    void clearPending()
    {
        m_pendParams.clear();
        m_pendParamTypes.clear();
        m_pendReturns.clear();
        m_pendType.clear();
        m_pendDoc.clear();
    }

    void applyPending(Decl& decl, bool functionLike)
    {
        if(! m_pendType.isEmpty())
        {
            decl.typeName = m_pendType;
        }
        if(! m_pendDoc.isEmpty())
        {
            decl.doc = m_pendDoc;
        }

        if(functionLike)
        {
            for(int i = 0; i < m_pendParams.size(); ++i)
            {
                const QString name = m_pendParams.at(i);
                const QString type = i < m_pendParamTypes.size() ? m_pendParamTypes.at(i)
                                                                 : QString();
                int existing = decl.params.indexOf(name);
                if(existing < 0)
                {
                    decl.params.append(name);
                    decl.paramTypes.append(type);
                }
                else
                {
                    while(decl.paramTypes.size() <= existing)
                    {
                        decl.paramTypes.append(QString());
                    }
                    decl.paramTypes[existing] = type;
                }
            }
            decl.returns = m_pendReturns;
        }

        clearPending();
    }

    void parseAnnotation(const QString& text)
    {
        const QString rest = text.mid(4).trimmed();
        if(rest.isEmpty())
        {
            return;
        }

        const QStringList parts = rest.split(QRegularExpression(QStringLiteral("\\s+")),
                                             Qt::SkipEmptyParts);
        if(parts.isEmpty())
        {
            return;
        }

        const QString keyword = parts.first();
        if(keyword == QLatin1String("class") && parts.size() >= 2)
        {
            QString spec = parts.at(1);
            ClassDef def;
            const int colon = spec.indexOf(QLatin1Char(':'));
            if(colon >= 0)
            {
                def.name = spec.left(colon).trimmed();
                def.parent = spec.mid(colon + 1).trimmed();
            }
            else
            {
                def.name = spec;
            }
            def.doc = parts.mid(2).join(QLatin1Char(' '));

            m_file.classes.append(def);
            m_currentClass = m_file.classes.size() - 1;
            clearPending();
            return;
        }

        if(keyword == QLatin1String("field"))
        {
            if(m_currentClass < 0 || m_currentClass >= m_file.classes.size() || parts.size() < 2)
            {
                return;
            }

            Decl field;
            field.name = parts.at(1);
            field.kind = QStringLiteral("field");
            field.typeName = parts.size() >= 3 ? parts.at(2) : QString();
            field.doc = parts.size() >= 4 ? parts.mid(3).join(QLatin1Char(' ')) : QString();
            field.owner = m_file.classes.at(m_currentClass).name;

            m_file.classes[m_currentClass].fields.append(field);
            m_file.decls.append(field);
            return;
        }

        if(keyword == QLatin1String("param") && parts.size() >= 2)
        {
            m_pendParams.append(parts.at(1));
            m_pendParamTypes.append(parts.size() >= 3 ? parts.at(2) : QString());
            return;
        }

        if(keyword == QLatin1String("return") && parts.size() >= 2)
        {
            m_pendReturns.append(parts.at(1));
            return;
        }

        if(keyword == QLatin1String("type") && parts.size() >= 2)
        {
            m_pendType = parts.at(1);
            return;
        }

        ///alias / overload / diagnostic 等暂不处理
    }

    int matchBlock(int startIndex) const
    {
        int depth = 0;
        QString lastKeyword;

        for(int i = startIndex; i < m_tokens.size(); ++i)
        {
            const Token& token = m_tokens.at(i);
            if(token.kind != TokenKind::Keyword)
            {
                continue;
            }

            if(token.text == QLatin1String("function") || token.text == QLatin1String("if")
                || token.text == QLatin1String("for") || token.text == QLatin1String("while")
                || token.text == QLatin1String("repeat"))
            {
                ++depth;
            }
            else if(token.text == QLatin1String("do"))
            {
                if(lastKeyword != QLatin1String("for") && lastKeyword != QLatin1String("while"))
                {
                    ++depth;
                }
            }
            else if(token.text == QLatin1String("end") || token.text == QLatin1String("until"))
            {
                --depth;
                if(depth <= 0)
                {
                    return i + 1;
                }
            }

            lastKeyword = token.text;
        }

        return m_tokens.size();
    }

    ///从 '{' 开始收集表构造器字段；返回 '}' 之后的索引
    int collectConstructor(int openIndex, QVector<Decl>* out)
    {
        int i = openIndex + 1;
        int depth = 0;

        while(i < m_tokens.size())
        {
            const Token& token = m_tokens.at(i);

            if(token.isOp(QStringLiteral("}")))
            {
                if(depth == 0)
                {
                    return i + 1;
                }
                --depth;
                ++i;
                continue;
            }

            if(token.isOp(QStringLiteral("{")))
            {
                ++depth;
                ++i;
                continue;
            }

            if(depth == 0 && token.kind == TokenKind::Name && isOp(i + 1, "="))
            {
                Decl field;
                field.kind = QStringLiteral("field");
                field.name = token.text;
                field.range = tokenRange(token);
                field.nameRange = field.range;

                int j = i + 2;
                if(isOp(j, "{"))
                {
                    field.typeName = QStringLiteral("table");
                    j = collectConstructor(j, &field.members);
                }
                else if(isKw(j, "function"))
                {
                    field.kind = QStringLiteral("method");
                    field.typeName = QStringLiteral("function");
                    int next = j;
                    field.params = readParamNames(j + 1, &next);
                    j = matchBlock(j);
                }
                else if(const Token* value = at(j))
                {
                    field.typeName = literalType(*value);
                }

                out->append(field);
                i = j;
                continue;
            }

            ///["key"] = value 形式的字段
            if(depth == 0 && token.isOp(QStringLiteral("[")) && isOp(i + 2, "]") && isOp(i + 3, "="))
            {
                const Token* key = at(i + 1);
                if(key && (key->kind == TokenKind::String || key->kind == TokenKind::LongString))
                {
                    Decl field;
                    field.kind = QStringLiteral("field");
                    field.name = unquoteKey(key->text);
                    field.range = tokenRange(*key);
                    field.nameRange = field.range;

                    int j = i + 4;
                    if(isOp(j, "{"))
                    {
                        field.typeName = QStringLiteral("table");
                        j = collectConstructor(j, &field.members);
                    }
                    else if(isKw(j, "function"))
                    {
                        field.kind = QStringLiteral("method");
                        field.typeName = QStringLiteral("function");
                        int next = j;
                        field.params = readParamNames(j + 1, &next);
                        j = matchBlock(j);
                    }
                    else if(const Token* value = at(j))
                    {
                        field.typeName = literalType(*value);
                    }

                    out->append(field);
                    i = j;
                    continue;
                }
            }

            ++i;
        }

        return i;
    }

    QStringList readParamNames(int openIndex, int* nextIndex) const
    {
        QStringList names;
        int j = openIndex + 1;

        if(openIndex < 0 || openIndex >= m_tokens.size() || ! isOp(openIndex, "("))
        {
            *nextIndex = openIndex + 1;
            return names;
        }

        while(j < m_tokens.size() && ! isOp(j, ")"))
        {
            const Token& token = m_tokens.at(j);
            if(token.kind == TokenKind::Name)
            {
                names.append(token.text);
                ++j;

                ///5.4 的 <const> / <close> 属性
                if(isOp(j, "<"))
                {
                    while(j < m_tokens.size() && ! isOp(j, ">"))
                    {
                        ++j;
                    }
                    if(isOp(j, ">"))
                    {
                        ++j;
                    }
                }
                continue;
            }

            if(token.isOp(QStringLiteral("...")))
            {
                names.append(QStringLiteral("..."));
                ++j;
                continue;
            }

            ++j;
        }

        if(isOp(j, ")"))
        {
            ++j;
        }

        *nextIndex = j;
        return names;
    }

    int handleFunction(int keywordIndex, bool isLocal)
    {
        const Token& keyword = m_tokens.at(keywordIndex);

        int j = keywordIndex + 1;
        QStringList path;
        QVector<int> pathTokens;
        bool method = false;

        if(at(j) && at(j)->kind == TokenKind::Name)
        {
            path.append(m_tokens.at(j).text);
            pathTokens.append(j);

            while(at(j + 1) && at(j + 1)->isOp(QStringLiteral("."))
                  && at(j + 2) && at(j + 2)->kind == TokenKind::Name)
            {
                path.append(m_tokens.at(j + 2).text);
                pathTokens.append(j + 2);
                j += 2;
            }

            if(at(j + 1) && at(j + 1)->isOp(QStringLiteral(":"))
                && at(j + 2) && at(j + 2)->kind == TokenKind::Name)
            {
                path.append(m_tokens.at(j + 2).text);
                pathTokens.append(j + 2);
                j += 2;
                method = true;
            }

            ++j;
        }

        QStringList params;
        int next = j;
        if(isOp(j, "("))
        {
            params = readParamNames(j, &next);
            j = next;
        }

        if(! path.isEmpty())
        {
            Decl decl;
            decl.kind = method || path.size() > 1 ? QStringLiteral("method")
                                                   : (isLocal ? QStringLiteral("function")
                                                              : QStringLiteral("global"));
            if(path.size() > 1 || method)
            {
                decl.owner = path.mid(0, path.size() - 1).join(QLatin1Char('.'));
            }
            decl.name = path.last();
            decl.params = params;
            ///语法上已确定是函数，标明类型，供补全 / 悬停 / 签名帮助识别
            decl.typeName = QStringLiteral("function");

            const int firstToken = pathTokens.first();
            const int lastToken = pathTokens.last();
            decl.range.startLine = m_tokens.at(firstToken).line;
            decl.range.startCharacter = m_tokens.at(firstToken).column;
            decl.range.endLine = m_tokens.at(lastToken).endLine;
            decl.range.endCharacter = m_tokens.at(lastToken).endColumn;
            decl.nameRange = decl.range;

            const QStringList pendingTypes = m_pendParamTypes;
            applyPending(decl, true);

            ///注解可能补充了语法里没有的参数名
            for(int i = 0; i < decl.params.size(); ++i)
            {
                if(i >= decl.paramTypes.size())
                {
                    decl.paramTypes.append(QString());
                }
            }

            if(decl.owner.isEmpty())
            {
                addScopeVar(isLocal ? currentScope() : 0, decl);
            }
            m_file.decls.append(decl);

            ///语法参数的作用域变量（类型取自注解）
            pushScope(QStringLiteral("function"), keyword);
            for(int i = 0; i < params.size(); ++i)
            {
                Decl param;
                param.name = params.at(i);
                param.kind = QStringLiteral("param");
                param.typeName = i < pendingTypes.size() ? pendingTypes.at(i) : QString();
                addScopeVar(m_file.scopes.size() - 1, param);
            }
            return j;
        }
        else
        {
            ///匿名函数：仍然建立函数作用域
            clearPending();
        }

        pushScope(QStringLiteral("function"), keyword);

        for(int i = 0; i < params.size(); ++i)
        {
            Decl param;
            param.name = params.at(i);
            param.kind = QStringLiteral("param");
            param.typeName = i < m_pendParamTypes.size() ? m_pendParamTypes.at(i) : QString();
            addScopeVar(m_file.scopes.size() - 1, param);
        }

        return j;
    }

    ///从右值调用链推断变量类型：`A.B:Make(...)` 取冒号前的类/表，`Foo(...)` 取大写函数名
    QString valueChainType(int index) const
    {
        const Token* first = at(index);
        if(! first || first->kind != TokenKind::Name
            || first->text == QLatin1String("require"))
        {
            return QString();
        }

        QString chain = first->text;
        int j = index + 1;

        while(isOp(j, ".") && at(j + 1) && at(j + 1)->kind == TokenKind::Name)
        {
            chain += QLatin1Char('.') + at(j + 1)->text;
            j += 2;
        }

        ///冒号调用通常是构造方法，返回冒号前的类/表名
        if(isOp(j, ":") && at(j + 1) && at(j + 1)->kind == TokenKind::Name
            && isOp(j + 2, "("))
        {
            return chain;
        }

        ///普通调用只认大写开头的单段函数名，避免把 string.format 之类误判为类型
        if(isOp(j, "(") && ! chain.contains(QLatin1Char('.')) && first->text.at(0).isUpper())
        {
            return chain;
        }

        return QString();
    }

    int handleLocal(int keywordIndex)
    {
        int j = keywordIndex + 1;

        if(isKw(j, "function"))
        {
            return handleFunction(j, true);
        }

        QVector<int> nameTokens;
        while(j < m_tokens.size())
        {
            const Token& token = m_tokens.at(j);
            if(token.kind == TokenKind::Name)
            {
                nameTokens.append(j);
                ++j;

                if(isOp(j, "<"))
                {
                    while(j < m_tokens.size() && ! isOp(j, ">"))
                    {
                        ++j;
                    }
                    if(isOp(j, ">"))
                    {
                        ++j;
                    }
                }
                continue;
            }

            if(token.isOp(QStringLiteral(",")))
            {
                ++j;
                continue;
            }

            break;
        }

        if(nameTokens.isEmpty())
        {
            return j;
        }

        Decl first;
        first.kind = QStringLiteral("local");
        first.name = m_tokens.at(nameTokens.first()).text;
        first.range = tokenRange(m_tokens.at(nameTokens.first()));
        first.nameRange = first.range;

        int next = j;
        if(isOp(j, "="))
        {
            const int valueIndex = j + 1;
            if(isOp(valueIndex, "{"))
            {
                first.typeName = QStringLiteral("table");
                next = collectConstructor(valueIndex, &first.members);
            }
            else if(isKw(valueIndex, "function"))
            {
                first.typeName = QStringLiteral("function");
                int afterParams = valueIndex;
                if(at(valueIndex + 1) && at(valueIndex + 1)->isOp(QStringLiteral("(")))
                {
                    first.params = readParamNames(valueIndex + 1, &afterParams);
                }
                next = matchBlock(valueIndex);
            }
            else if(const Token* value = at(valueIndex))
            {
                first.typeName = literalType(*value);
                if(first.typeName.isEmpty())
                {
                    first.typeName = valueChainType(valueIndex);
                }
            }
        }

        applyPending(first, false);

        const int scope = currentScope();
        addScopeVar(scope, first);
        m_file.decls.append(first);

        ///同一语句里的其余局部变量
        for(int i = 1; i < nameTokens.size(); ++i)
        {
            Decl decl;
            decl.kind = QStringLiteral("local");
            decl.name = m_tokens.at(nameTokens.at(i)).text;
            decl.range = tokenRange(m_tokens.at(nameTokens.at(i)));
            decl.nameRange = decl.range;
            addScopeVar(scope, decl);
            m_file.decls.append(decl);
        }

        return next;
    }

    int handleFor(int keywordIndex)
    {
        const Token& keyword = m_tokens.at(keywordIndex);
        int j = keywordIndex + 1;

        QVector<int> nameTokens;
        if(at(j) && at(j)->kind == TokenKind::Name)
        {
            nameTokens.append(j);
            ++j;
        }

        ///数值 for 只有 `i =`；泛型 for 用逗号列变量到 in
        if(! isOp(j, "="))
        {
            while(isOp(j, ",") && at(j + 1) && at(j + 1)->kind == TokenKind::Name)
            {
                nameTokens.append(j + 1);
                j += 2;
            }
        }

        pushScope(QStringLiteral("block"), keyword, true);

        const int scope = m_file.scopes.size() - 1;
        for(int i = 0; i < nameTokens.size(); ++i)
        {
            Decl decl;
            decl.kind = QStringLiteral("for");
            decl.name = m_tokens.at(nameTokens.at(i)).text;
            decl.range = tokenRange(m_tokens.at(nameTokens.at(i)));
            decl.nameRange = decl.range;

            if(i == 0)
            {
                applyPending(decl, false);
            }

            addScopeVar(scope, decl);
            m_file.decls.append(decl);
        }

        return j;
    }

    ///Name(.Name)* = 值 的赋值；返回处理后的下一索引，未命中返回 -1
    int handleAssignment(int nameIndex)
    {
        int j = nameIndex;
        QStringList path;
        QVector<int> pathTokens;

        path.append(m_tokens.at(j).text);
        pathTokens.append(j);
        ++j;

        while(at(j) && (at(j)->isOp(QStringLiteral(".")) || at(j)->isOp(QStringLiteral(":")))
              && at(j + 1) && at(j + 1)->kind == TokenKind::Name)
        {
            path.append(m_tokens.at(j + 1).text);
            pathTokens.append(j + 1);
            j += 2;
        }

        if(! isOp(j, "="))
        {
            return -1;
        }

        Decl decl;
        decl.kind = path.size() > 1 ? QStringLiteral("field") : QStringLiteral("global");
        if(path.size() > 1)
        {
            decl.owner = path.mid(0, path.size() - 1).join(QLatin1Char('.'));
        }
        decl.name = path.last();

        const int firstToken = pathTokens.first();
        const int lastToken = pathTokens.last();
        decl.range.startLine = m_tokens.at(firstToken).line;
        decl.range.startCharacter = m_tokens.at(firstToken).column;
        decl.range.endLine = m_tokens.at(lastToken).endLine;
        decl.range.endCharacter = m_tokens.at(lastToken).endColumn;
        decl.nameRange = decl.range;

        const int valueIndex = j + 1;
        int next = valueIndex + 1;

        if(isOp(valueIndex, "{"))
        {
            decl.typeName = QStringLiteral("table");
            next = collectConstructor(valueIndex, &decl.members);
        }
        else if(isKw(valueIndex, "function"))
        {
            decl.kind = decl.owner.isEmpty() ? QStringLiteral("function")
                                             : QStringLiteral("method");
            decl.typeName = QStringLiteral("function");
            int afterParams = valueIndex;
            if(at(valueIndex + 1) && at(valueIndex + 1)->isOp(QStringLiteral("(")))
            {
                decl.params = readParamNames(valueIndex + 1, &afterParams);
            }
            next = matchBlock(valueIndex);
        }
        else if(const Token* value = at(valueIndex))
        {
            decl.typeName = literalType(*value);
        }

        applyPending(decl, ! decl.params.isEmpty());

        if(decl.owner.isEmpty())
        {
            addScopeVar(0, decl);
        }
        m_file.decls.append(decl);

        return next;
    }

    void handleRequire(int nameIndex)
    {
        if(! isOp(nameIndex + 1, "("))
        {
            return;
        }

        const Token* arg = at(nameIndex + 2);
        if(arg && (arg->kind == TokenKind::String || arg->kind == TokenKind::LongString))
        {
            m_file.requires.append(unquoteKey(arg->text));
        }
    }

    FileModel m_file;
    QVector<Token> m_tokens;
    QVector<Frame> m_stack;
    int m_endLine = 0;
    int m_endColumn = 0;
    int m_currentClass = -1;

    QStringList m_pendParams;
    QStringList m_pendParamTypes;
    QVector<QString> m_pendReturns;
    QString m_pendType;
    QString m_pendDoc;
};

FileModel Collector::run(const QVector<Token>& tokens, int textLength)
{
    Q_UNUSED(textLength);

    m_tokens = tokens;
    m_file = FileModel();

    ///文件作用域
    Scope root;
    root.parent = -1;
    root.depth = 0;
    if(! m_tokens.isEmpty())
    {
        const Token& last = m_tokens.last();
        m_endLine = last.endLine;
        m_endColumn = last.endColumn;
        root.range.endLine = last.endLine;
        root.range.endCharacter = last.endColumn;
    }
    m_file.scopes.append(root);

    Frame fileFrame;
    fileFrame.scope = 0;
    fileFrame.kind = QStringLiteral("file");
    m_stack.append(fileFrame);

    int i = 0;
    while(i < m_tokens.size())
    {
        const Token& token = m_tokens.at(i);

        if(token.kind == TokenKind::Comment)
        {
            if(token.text.startsWith(QLatin1String("---@")))
            {
                parseAnnotation(token.text);
            }
            else if(token.text.startsWith(QLatin1String("---")))
            {
                QString line = token.text.mid(3).trimmed();
                if(! line.isEmpty())
                {
                    if(! m_pendDoc.isEmpty())
                    {
                        m_pendDoc.append(QLatin1Char('\n'));
                    }
                    m_pendDoc.append(line);
                }
            }
            ++i;
            continue;
        }

        if(token.kind == TokenKind::Keyword)
        {
            if(token.text == QLatin1String("local"))
            {
                i = handleLocal(i);
                continue;
            }
            if(token.text == QLatin1String("function"))
            {
                i = handleFunction(i, false);
                continue;
            }
            if(token.text == QLatin1String("for"))
            {
                i = handleFor(i);
                continue;
            }
            if(token.text == QLatin1String("while"))
            {
                pushScope(QStringLiteral("block"), token, true);
                ++i;
                continue;
            }
            if(token.text == QLatin1String("if"))
            {
                pushScope(QStringLiteral("block"), token, false);
                ++i;
                continue;
            }
            if(token.text == QLatin1String("do"))
            {
                if(! m_stack.isEmpty() && m_stack.last().suppressDo)
                {
                    m_stack.last().suppressDo = false;
                }
                else
                {
                    pushScope(QStringLiteral("block"), token, false);
                }
                ++i;
                continue;
            }
            if(token.text == QLatin1String("repeat"))
            {
                pushScope(QStringLiteral("repeat"), token, false);
                ++i;
                continue;
            }
            if(token.text == QLatin1String("end") || token.text == QLatin1String("until"))
            {
                popScope(token);
                clearPending();
                ++i;
                continue;
            }
            ++i;
            continue;
        }

        if(token.kind == TokenKind::Name)
        {
            if(token.text == QLatin1String("require"))
            {
                handleRequire(i);
                ++i;
                continue;
            }

            const int next = handleAssignment(i);
            if(next >= 0)
            {
                i = next;
                continue;
            }

            ++i;
            continue;
        }

        ++i;
    }

    ///未闭合的块在文件末尾收尾
    const Token last = m_tokens.isEmpty() ? Token() : m_tokens.last();
    while(m_stack.size() > 1)
    {
        popScope(last);
    }

    return m_file;
}

FileModel DeclCollector::collect(const QVector<Token>& tokens, int textLength) const
{
    Collector collector;
    return collector.run(tokens, textLength);
}

} // namespace lua
