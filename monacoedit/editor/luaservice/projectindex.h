#ifndef LUA_PROJECTINDEX_H
#define LUA_PROJECTINDEX_H

#include <QHash>
#include <QSet>
#include <QString>
#include <QStringList>

#include "declcollector.h"

namespace lua
{

///工程级符号索引：普通 .lua 源文件 + 两处 API 存根（全局、工程）
class ProjectIndex
{
public:
    ///重建索引：appApiDir 为 <appDir>/lua-api，root 为空时只加载全局存根
    void rebuild(const QString& root, const QString& appApiDir);

    void clear();

    QString root() const { return m_root; }

    ///工程内参与索引的 .lua 源文件（不含 API 存根）
    const QStringList& files() const { return m_files; }

    const QHash<QString, Decl>& globals() const { return m_globals; }
    const QHash<QString, ClassDef>& classes() const { return m_classes; }
    QVector<Decl> membersOf(const QString& owner) const;

private:
    void scanDirectory(const QString& dir, int depth);
    void scanApiDirectory(const QString& dir);
    void indexFile(const QString& path, bool record);

    QString m_root;
    QStringList m_files;
    QHash<QString, Decl> m_globals;
    QHash<QString, QHash<QString, Decl>> m_members;
    QHash<QString, ClassDef> m_classes;

    int m_fileCount = 0;
    qint64 m_totalBytes = 0;
};

} // namespace lua

#endif // LUA_PROJECTINDEX_H
