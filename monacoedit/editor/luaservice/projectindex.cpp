#include "projectindex.h"

#include "document.h"

#include <QDir>
#include <QDirIterator>
#include <QFile>
#include <QFileInfo>
#include <QSet>

namespace lua
{

namespace
{

const int kMaxProjectFiles = 5000;
const qint64 kMaxTotalBytes = 64LL * 1024 * 1024;
const qint64 kMaxFileBytes = 1LL * 1024 * 1024;

bool isSkippedDir(const QString& name)
{
    static const QSet<QString> kSkipped = {
        QStringLiteral(".git"),        QStringLiteral(".svn"),
        QStringLiteral(".hg"),         QStringLiteral("node_modules"),
        QStringLiteral(".vs"),         QStringLiteral("build"),
        QStringLiteral("dist"),        QStringLiteral("install"),
        QStringLiteral(".monacoedit"),
    };
    return kSkipped.contains(name);
}

} // namespace

void ProjectIndex::clear()
{
    m_globals.clear();
    m_members.clear();
    m_classes.clear();
    m_files.clear();
    m_fileCount = 0;
    m_totalBytes = 0;
}

void ProjectIndex::rebuild(const QString& root, const QString& appApiDir)
{
    clear();
    m_root = root;

    ///全局存根 → 工程源码 → 工程存根（后者覆盖前者）
    if(! appApiDir.isEmpty())
    {
        scanApiDirectory(appApiDir);
    }

    if(! root.isEmpty())
    {
        scanDirectory(root, 0);
        scanApiDirectory(QDir(root).filePath(QStringLiteral(".monacoedit/lua-api")));
    }
}

void ProjectIndex::scanDirectory(const QString& dir, int depth)
{
    if(depth > 32 || m_fileCount >= kMaxProjectFiles || m_totalBytes >= kMaxTotalBytes)
    {
        return;
    }

    QDir directory(dir);
    const QFileInfoList entries = directory.entryInfoList(
        QDir::Files | QDir::Dirs | QDir::NoDotAndDotDot | QDir::Hidden);

    for(const QFileInfo& entry : entries)
    {
        if(m_fileCount >= kMaxProjectFiles || m_totalBytes >= kMaxTotalBytes)
        {
            return;
        }

        if(entry.isDir())
        {
            if(isSkippedDir(entry.fileName()))
            {
                continue;
            }
            scanDirectory(entry.absoluteFilePath(), depth + 1);
            continue;
        }

        if(entry.suffix().compare(QStringLiteral("lua"), Qt::CaseInsensitive) != 0)
        {
            continue;
        }

        if(entry.size() > kMaxFileBytes)
        {
            continue;
        }

        indexFile(entry.absoluteFilePath(), true);
    }
}

void ProjectIndex::scanApiDirectory(const QString& dir)
{
    QDir directory(dir);
    if(! directory.exists())
    {
        return;
    }

    const QFileInfoList entries = directory.entryInfoList(
        QStringList() << QStringLiteral("*.lua"), QDir::Files | QDir::NoDotAndDotDot);

    for(const QFileInfo& entry : entries)
    {
        if(entry.size() > kMaxFileBytes)
        {
            continue;
        }
        indexFile(entry.absoluteFilePath(), false);
    }
}

void ProjectIndex::indexFile(const QString& path, bool record)
{
    QFile file(path);
    if(! file.open(QIODevice::ReadOnly))
    {
        return;
    }

    const QByteArray raw = file.readAll();
    m_totalBytes += raw.size();
    ++m_fileCount;
    if(record)
    {
        m_files.append(path);
    }

    Document document;
    document.path = path;
    document.setContent(QString::fromUtf8(raw), 1);

    for(const Decl& decl : document.model.decls)
    {
        if(decl.kind == QLatin1String("local") || decl.kind == QLatin1String("param")
            || decl.kind == QLatin1String("for"))
        {
            continue;
        }

        Decl indexed = decl;
        indexed.path = path;

        if(! indexed.owner.isEmpty())
        {
            m_members[indexed.owner].insert(indexed.name, indexed);
        }
        else
        {
            m_globals.insert(indexed.name, indexed);
        }
    }

    for(const ClassDef& cls : document.model.classes)
    {
        m_classes.insert(cls.name, cls);
    }
}

QVector<Decl> ProjectIndex::membersOf(const QString& owner) const
{
    QVector<Decl> result;
    const auto it = m_members.constFind(owner);
    if(it == m_members.constEnd())
    {
        return result;
    }

    result.reserve(it->size());
    for(const Decl& decl : it.value())
    {
        result.append(decl);
    }
    return result;
}

} // namespace lua
