#include "document.h"

#include "declcollector.h"
#include "lulexer.h"

#include <algorithm>

namespace lua
{

void Document::setContent(const QString& content, int newVersion)
{
    text = content;
    version = newVersion;
    reindex();
}

void Document::reindex()
{
    rebuildLineStarts();

    Lexer lexer(text);
    tokens = lexer.lex();

    DeclCollector collector;
    model = collector.collect(tokens, text.size());
}

void Document::rebuildLineStarts()
{
    lineStarts.clear();
    lineStarts.append(0);

    const int n = text.size();
    int i = 0;
    while(i < n)
    {
        const QChar ch = text.at(i);
        if(ch == QLatin1Char('\r'))
        {
            if(i + 1 < n && text.at(i + 1) == QLatin1Char('\n'))
            {
                ++i;
            }
            lineStarts.append(i + 1);
        }
        else if(ch == QLatin1Char('\n'))
        {
            lineStarts.append(i + 1);
        }
        ++i;
    }
}

Position Document::positionAt(int offset) const
{
    Position position;
    if(lineStarts.isEmpty())
    {
        return position;
    }

    offset = qBound(0, offset, text.size());

    const auto it = std::upper_bound(lineStarts.cbegin(), lineStarts.cend(), offset);
    int line = static_cast<int>(it - lineStarts.cbegin()) - 1;
    if(line < 0)
    {
        line = 0;
    }

    position.line = line;
    position.character = offset - lineStarts.at(line);
    return position;
}

int Document::offsetAt(const Position& position) const
{
    if(lineStarts.isEmpty())
    {
        return 0;
    }

    if(position.line < 0)
    {
        return 0;
    }
    if(position.line >= lineStarts.size())
    {
        return text.size();
    }

    const int lineStart = lineStarts.at(position.line);
    int lineEnd = (position.line + 1 < lineStarts.size())
                      ? lineStarts.at(position.line + 1)
                      : text.size();

    if(lineEnd > lineStart && text.at(lineEnd - 1) == QLatin1Char('\n'))
    {
        --lineEnd;
    }
    if(lineEnd > lineStart && text.at(lineEnd - 1) == QLatin1Char('\r'))
    {
        --lineEnd;
    }

    return qBound(lineStart, lineStart + qMax(0, position.character), lineEnd);
}

QString Document::lineText(int line) const
{
    if(line < 0 || line >= lineStarts.size())
    {
        return QString();
    }

    const int start = lineStarts.at(line);
    int end = (line + 1 < lineStarts.size()) ? lineStarts.at(line + 1) : text.size();

    while(end > start && (text.at(end - 1) == QLatin1Char('\n')
                          || text.at(end - 1) == QLatin1Char('\r')))
    {
        --end;
    }

    return text.mid(start, end - start);
}

} // namespace lua
