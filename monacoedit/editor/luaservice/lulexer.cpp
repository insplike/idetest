#include "lulexer.h"

#include <QSet>

namespace lua
{

namespace
{

const QSet<QString>& keywords()
{
    static const QSet<QString> kKeywords = {
        QStringLiteral("and"),      QStringLiteral("break"),    QStringLiteral("do"),
        QStringLiteral("else"),     QStringLiteral("elseif"),   QStringLiteral("end"),
        QStringLiteral("false"),    QStringLiteral("for"),      QStringLiteral("function"),
        QStringLiteral("goto"),     QStringLiteral("if"),       QStringLiteral("in"),
        QStringLiteral("local"),    QStringLiteral("nil"),      QStringLiteral("not"),
        QStringLiteral("or"),       QStringLiteral("repeat"),   QStringLiteral("return"),
        QStringLiteral("then"),     QStringLiteral("true"),     QStringLiteral("until"),
        QStringLiteral("while"),
    };
    return kKeywords;
}

bool isNameStart(QChar ch)
{
    return (ch >= QLatin1Char('a') && ch <= QLatin1Char('z'))
        || (ch >= QLatin1Char('A') && ch <= QLatin1Char('Z'))
        || ch == QLatin1Char('_');
}

bool isNameChar(QChar ch)
{
    return isNameStart(ch) || (ch >= QLatin1Char('0') && ch <= QLatin1Char('9'));
}

bool isHexChar(QChar ch)
{
    return (ch >= QLatin1Char('0') && ch <= QLatin1Char('9'))
        || (ch >= QLatin1Char('a') && ch <= QLatin1Char('f'))
        || (ch >= QLatin1Char('A') && ch <= QLatin1Char('F'));
}

///识别从 pos 开始的长括号 `[==[`；level 为等号个数，contentStart 指向内容首字符
bool longBracketOpen(const QString& text, int pos, int* level, int* contentStart)
{
    if(pos >= text.size() || text.at(pos) != QLatin1Char('['))
    {
        return false;
    }

    int j = pos + 1;
    int equals = 0;
    while(j < text.size() && text.at(j) == QLatin1Char('='))
    {
        ++equals;
        ++j;
    }

    if(j >= text.size() || text.at(j) != QLatin1Char('['))
    {
        return false;
    }

    *level = equals;
    *contentStart = j + 1;
    return true;
}

QString longBracketClose(int level)
{
    return QStringLiteral("]") + QString(level, QLatin1Char('=')) + QStringLiteral("]");
}

} // namespace

Lexer::Lexer(const QString& text)
    : m_text(text)
{
}

QVector<Token> Lexer::lex() const
{
    QVector<Token> out;
    const int n = m_text.size();

    int i = 0;
    int line = 0;
    int col = 0;

    ///按 UTF-16 单位前进，同时维护 CRLF/CR/LF 行号
    auto advance = [&](int count)
    {
        int consumed = 0;
        while(consumed < count && i < n)
        {
            const QChar ch = m_text.at(i);
            if(ch == QLatin1Char('\r'))
            {
                if(i + 1 < n && m_text.at(i + 1) == QLatin1Char('\n'))
                {
                    i += 2;
                    consumed += 2;
                }
                else
                {
                    ++i;
                    ++consumed;
                }
                ++line;
                col = 0;
            }
            else if(ch == QLatin1Char('\n'))
            {
                ++i;
                ++consumed;
                ++line;
                col = 0;
            }
            else
            {
                ++i;
                ++consumed;
                ++col;
            }
        }
    };

    auto appendToken = [&](TokenKind kind, int start, int startLine, int startCol,
                           int finish, bool unterminated)
    {
        Token token;
        token.kind = kind;
        token.text = m_text.mid(start, finish - start);
        token.line = startLine;
        token.column = startCol;
        token.offset = start;
        token.unterminated = unterminated;
        advance(finish - start);
        token.endLine = line;
        token.endColumn = col;
        token.endOffset = i;
        out.append(token);
    };

    while(i < n)
    {
        const QChar ch = m_text.at(i);

        ///空白
        if(ch.isSpace())
        {
            advance(1);
            continue;
        }

        const int start = i;
        const int startLine = line;
        const int startCol = col;

        ///注释：-- 或 --[==[ ... ]==]
        if(ch == QLatin1Char('-') && i + 1 < n && m_text.at(i + 1) == QLatin1Char('-'))
        {
            int level = 0;
            int contentStart = 0;
            if(longBracketOpen(m_text, i + 2, &level, &contentStart))
            {
                const QString close = longBracketClose(level);
                const int found = m_text.indexOf(close, contentStart);
                if(found < 0)
                {
                    appendToken(TokenKind::Comment, start, startLine, startCol, n, true);
                }
                else
                {
                    appendToken(TokenKind::Comment, start, startLine, startCol,
                                found + close.size(), false);
                }
            }
            else
            {
                int j = i + 2;
                while(j < n && m_text.at(j) != QLatin1Char('\n')
                      && m_text.at(j) != QLatin1Char('\r'))
                {
                    ++j;
                }
                appendToken(TokenKind::Comment, start, startLine, startCol, j, false);
            }
            continue;
        }

        ///短字符串
        if(ch == QLatin1Char('\'') || ch == QLatin1Char('"'))
        {
            const QChar quote = ch;
            int j = i + 1;
            bool closed = false;
            while(j < n)
            {
                const QChar c = m_text.at(j);
                if(c == QLatin1Char('\\'))
                {
                    j += 2;
                    continue;
                }
                if(c == quote)
                {
                    ++j;
                    closed = true;
                    break;
                }
                if(c == QLatin1Char('\n') || c == QLatin1Char('\r'))
                {
                    break;
                }
                ++j;
            }

            if(j > n)
            {
                j = n;
            }

            appendToken(TokenKind::String, start, startLine, startCol, j, ! closed);
            continue;
        }

        ///长字符串 [==[ ... ]==]
        {
            int level = 0;
            int contentStart = 0;
            if(longBracketOpen(m_text, i, &level, &contentStart))
            {
                const QString close = longBracketClose(level);
                const int found = m_text.indexOf(close, contentStart);
                if(found < 0)
                {
                    appendToken(TokenKind::LongString, start, startLine, startCol, n, true);
                }
                else
                {
                    appendToken(TokenKind::LongString, start, startLine, startCol,
                                found + close.size(), false);
                }
                continue;
            }
        }

        ///数字
        if(ch.isDigit())
        {
            int j = i;
            if(j + 1 < n && m_text.at(j) == QLatin1Char('0')
                && (m_text.at(j + 1) == QLatin1Char('x') || m_text.at(j + 1) == QLatin1Char('X')))
            {
                j += 2;
                while(j < n && (isHexChar(m_text.at(j)) || m_text.at(j) == QLatin1Char('.')))
                {
                    ++j;
                }
                if(j < n && (m_text.at(j) == QLatin1Char('p') || m_text.at(j) == QLatin1Char('P')))
                {
                    ++j;
                    if(j < n && (m_text.at(j) == QLatin1Char('+') || m_text.at(j) == QLatin1Char('-')))
                    {
                        ++j;
                    }
                    while(j < n && m_text.at(j).isDigit())
                    {
                        ++j;
                    }
                }
            }
            else
            {
                while(j < n && m_text.at(j).isDigit())
                {
                    ++j;
                }
                if(j < n && m_text.at(j) == QLatin1Char('.')
                    && ! (j + 1 < n && m_text.at(j + 1) == QLatin1Char('.')))
                {
                    ++j;
                    while(j < n && m_text.at(j).isDigit())
                    {
                        ++j;
                    }
                }
                if(j < n && (m_text.at(j) == QLatin1Char('e') || m_text.at(j) == QLatin1Char('E')))
                {
                    ++j;
                    if(j < n && (m_text.at(j) == QLatin1Char('+') || m_text.at(j) == QLatin1Char('-')))
                    {
                        ++j;
                    }
                    while(j < n && m_text.at(j).isDigit())
                    {
                        ++j;
                    }
                }
            }

            appendToken(TokenKind::Number, start, startLine, startCol, j, false);
            continue;
        }

        ///名字与关键字
        if(isNameStart(ch))
        {
            int j = i + 1;
            while(j < n && isNameChar(m_text.at(j)))
            {
                ++j;
            }

            const QString name = m_text.mid(i, j - i);
            appendToken(keywords().contains(name) ? TokenKind::Keyword : TokenKind::Name,
                        start, startLine, startCol, j, false);
            continue;
        }

        ///运算符：按最长匹配
        {
            static const QStringList kThree = { QStringLiteral("...") };
            static const QStringList kTwo = {
                QStringLiteral(".."), QStringLiteral("=="), QStringLiteral("~="),
                QStringLiteral("<="), QStringLiteral(">="), QStringLiteral("//"),
                QStringLiteral("::"), QStringLiteral("<<"), QStringLiteral(">>"),
            };

            bool matched = false;
            for(const QString& op : kThree)
            {
                if(m_text.mid(i, op.size()) == op)
                {
                    appendToken(TokenKind::Operator, start, startLine, startCol,
                                i + op.size(), false);
                    matched = true;
                    break;
                }
            }
            if(matched)
            {
                continue;
            }

            for(const QString& op : kTwo)
            {
                if(m_text.mid(i, op.size()) == op)
                {
                    appendToken(TokenKind::Operator, start, startLine, startCol,
                                i + op.size(), false);
                    matched = true;
                    break;
                }
            }
            if(matched)
            {
                continue;
            }

            appendToken(TokenKind::Operator, start, startLine, startCol, i + 1, false);
            continue;
        }
    }

    Token eof;
    eof.kind = TokenKind::Eof;
    eof.line = line;
    eof.column = col;
    eof.offset = n;
    eof.endLine = line;
    eof.endColumn = col;
    eof.endOffset = n;
    out.append(eof);
    return out;
}

} // namespace lua
