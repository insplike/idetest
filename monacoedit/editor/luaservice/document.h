#ifndef LUA_DOCUMENT_H
#define LUA_DOCUMENT_H

#include <QString>
#include <QVector>

#include "declcollector.h"
#include "luatoken.h"

namespace lua
{

struct Position
{
    int line = 0;
    int character = 0;
};

///一个打开的文本：文本、行表、token、声明模型
class Document
{
public:
    QString uri;
    QString path;        ///< 文件 URI 对应的本地路径（inmemory 为空）
    int version = 0;
    QString text;

    QVector<int> lineStarts;
    QVector<Token> tokens;
    FileModel model;

    void setContent(const QString& content, int newVersion);
    void reindex();

    Position positionAt(int offset) const;
    int offsetAt(const Position& position) const;
    QString lineText(int line) const;
    int lineCount() const { return lineStarts.size(); }

private:
    void rebuildLineStarts();
};

} // namespace lua

#endif // LUA_DOCUMENT_H
