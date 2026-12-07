#include "projectservice.h"
#include "filedata.h"
#include "fileservice.h"

#include <QCoreApplication>
#include <QDir>
#include <QFile>
#include <QFileInfo>
#include <QJsonArray>
#include <QJsonDocument>
#include <QJsonObject>
#include <QProcess>
#include <QSaveFile>
#include <QStandardPaths>
#include <string>

#ifdef Q_OS_WIN
#include <windows.h>
#include <shellapi.h>
#endif

namespace
{
///文件树与搜索都跳过的目录（体积大或与编辑无关）
const QStringList kSkipDirs = {
    QStringLiteral(".git"), QStringLiteral(".svn"), QStringLiteral(".hg"),
    QStringLiteral("node_modules"), QStringLiteral(".vs")
};

bool shouldSkipDir(const QString& name)
{
    return kSkipDirs.contains(name, Qt::CaseInsensitive);
}

const qint64 kMaxSearchFileSize = 2 * 1024 * 1024; ///< 内容搜索的单文件上限
const int kMaxMatchesPerFile = 30;
const int kSearchTimeoutMs = 20000; ///< ripgrep 搜索超时

///递归搜索：名称模式只比文件名，内容模式逐行匹配并记录行列
void searchDir(const QDir& dir, const QString& relBase,
               const QString& query, bool byContent,
               int maxResults, QJsonArray& results)
{
    const QFileInfoList infos = dir.entryInfoList(
        QDir::AllEntries | QDir::NoDotAndDotDot | QDir::NoSymLinks,
        QDir::DirsFirst | QDir::Name | QDir::IgnoreCase);

    for(const QFileInfo& info : infos)
    {
        if(results.size() >= maxResults)
        {
            return;
        }

        const QString name = info.fileName();
        const QString rel = relBase.isEmpty() ? name : relBase + QLatin1Char('/') + name;

        if(info.isDir())
        {
            if(shouldSkipDir(name))
            {
                continue;
            }

            searchDir(QDir(info.absoluteFilePath()), rel, query, byContent, maxResults, results);
            continue;
        }

        if(! byContent)
        {
            if(name.contains(query, Qt::CaseInsensitive))
            {
                QJsonObject item;
                item.insert(QStringLiteral("relPath"), rel);
                item.insert(QStringLiteral("name"), name);
                item.insert(QStringLiteral("isDir"), false);
                results.append(item);
            }
            continue;
        }

        if(info.size() > kMaxSearchFileSize)
        {
            continue;
        }

        FileData data;
        QString error;
        if(! FileService::read(info.absoluteFilePath(), &data, error))
        {
            continue;
        }

        const QStringList lines = data.content.split(QLatin1Char('\n'));
        int matched = 0;

        for(int index = 0; index < lines.size() && matched < kMaxMatchesPerFile; ++index)
        {
            const QString& line = lines.at(index);
            int column = line.indexOf(query, 0, Qt::CaseInsensitive);

            while(column >= 0 && matched < kMaxMatchesPerFile && results.size() < maxResults)
            {
                QString text = line;
                if(text.size() > 240)
                {
                    text = text.left(240);
                }

                QJsonObject item;
                item.insert(QStringLiteral("relPath"), rel);
                item.insert(QStringLiteral("line"), index + 1);
                item.insert(QStringLiteral("column"), column + 1);
                item.insert(QStringLiteral("text"), text.trimmed());
                results.append(item);

                ++matched;
                column = line.indexOf(query, column + 1, Qt::CaseInsensitive);
            }
        }
    }
}

///查找 ripgrep：程序目录 → tools 子目录 → PATH
QString ripgrepPath()
{
    static bool resolved = false;
    static QString path;

    if(resolved)
    {
        return path;
    }

    resolved = true;

    const QString appDir = QCoreApplication::applicationDirPath();
    const QStringList candidates = {
        QDir(appDir).filePath(QStringLiteral("rg.exe")),
        QDir(appDir).filePath(QStringLiteral("tools/rg.exe")),
    };

    for(const QString& candidate : candidates)
    {
        if(QFileInfo::exists(candidate))
        {
            path = candidate;
            return path;
        }
    }

    path = QStandardPaths::findExecutable(QStringLiteral("rg"));
    return path;
}

///把关键字转成 glob 字面量，避免 * ? [ ] 等被当成通配符
QString escapeGlob(const QString& text)
{
    QString escaped;

    for(const QChar& ch : text)
    {
        if(QStringLiteral("\\*?[]{}").contains(ch))
        {
            escaped += QLatin1Char('\\');
        }

        escaped += ch;
    }

    return escaped;
}

///统一成工程内相对路径：正斜杠、去掉可能的 "./" 前缀
QString normalizeRel(const QString& path)
{
    QString rel = QDir::fromNativeSeparators(path);

    while(rel.startsWith(QStringLiteral("./")))
    {
        rel.remove(0, 2);
    }

    return rel;
}

///公共参数：忽略与编辑无关的大目录
void appendRipgrepCommonArgs(QStringList& args)
{
    args << QStringLiteral("--no-config") << QStringLiteral("--no-messages");

    for(const QString& dir : kSkipDirs)
    {
        args << QStringLiteral("-g") << QStringLiteral("!**/%1/**").arg(dir);
    }
}

///文件名搜索：rg --files 按 glob 过滤，输出工程内相对路径
bool runRipgrepName(const QString& root, const QString& keyword,
                    int maxResults, QJsonArray& results)
{
    QProcess process;
    process.setWorkingDirectory(root);

    QStringList args;
    appendRipgrepCommonArgs(args);
    args << QStringLiteral("--files")
         << QStringLiteral("--iglob")
         << QStringLiteral("*%1*").arg(escapeGlob(keyword));

    process.start(ripgrepPath(), args);

    if(! process.waitForStarted(3000) || ! process.waitForFinished(kSearchTimeoutMs))
    {
        process.kill();
        process.waitForFinished(1000);
        return false;
    }

    if(process.exitStatus() != QProcess::NormalExit || process.exitCode() > 1)
    {
        return false;
    }

    const QList<QByteArray> lines = process.readAllStandardOutput().split('\n');
    for(const QByteArray& raw : lines)
    {
        const QString line = QString::fromUtf8(raw).trimmed();
        if(line.isEmpty())
        {
            continue;
        }

        const QString rel = normalizeRel(line);
        const int slash = rel.lastIndexOf(QLatin1Char('/'));

        QJsonObject item;
        item.insert(QStringLiteral("relPath"), rel);
        item.insert(QStringLiteral("name"), slash < 0 ? rel : rel.mid(slash + 1));
        item.insert(QStringLiteral("isDir"), false);
        results.append(item);

        if(results.size() >= maxResults)
        {
            break;
        }
    }

    return true;
}

///内容搜索：rg --json 输出结构化命中，包含行号/列号
bool runRipgrepContent(const QString& root, const QString& keyword, int maxResults,
                       QJsonArray& results, bool& truncated)
{
    QProcess process;
    process.setWorkingDirectory(root);

    QStringList args;
    appendRipgrepCommonArgs(args);
    args << QStringLiteral("--json")
         << QStringLiteral("--ignore-case")
         << QStringLiteral("--fixed-strings")
         << QStringLiteral("--max-count") << QString::number(kMaxMatchesPerFile)
         << QStringLiteral("--max-filesize") << QStringLiteral("2M")
         << QStringLiteral("--") << keyword
         << QStringLiteral(".");

    process.start(ripgrepPath(), args);

    if(! process.waitForStarted(3000) || ! process.waitForFinished(kSearchTimeoutMs))
    {
        process.kill();
        process.waitForFinished(1000);
        return false;
    }

    ///exitCode 1 表示无匹配，属于正常结果；2 才是错误
    if(process.exitStatus() != QProcess::NormalExit || process.exitCode() > 1)
    {
        return false;
    }

    const QList<QByteArray> lines = process.readAllStandardOutput().split('\n');
    for(const QByteArray& raw : lines)
    {
        if(raw.trimmed().isEmpty())
        {
            continue;
        }

        const QJsonObject event = QJsonDocument::fromJson(raw).object();
        if(event.value(QStringLiteral("type")).toString() != QStringLiteral("match"))
        {
            continue;
        }

        const QJsonObject data = event.value(QStringLiteral("data")).toObject();
        const QString rel = normalizeRel(
            data.value(QStringLiteral("path")).toObject()
                .value(QStringLiteral("text")).toString());

        if(rel.isEmpty())
        {
            continue;
        }

        QString text = data.value(QStringLiteral("lines")).toObject()
                           .value(QStringLiteral("text")).toString();
        if(text.endsWith(QLatin1Char('\n')))
        {
            text.chop(1);
        }
        if(text.endsWith(QLatin1Char('\r')))
        {
            text.chop(1);
        }

        ///submatch.start 是 UTF-8 字节偏移，换算成字符列号
        int column = 1;
        const QJsonArray submatches = data.value(QStringLiteral("submatches")).toArray();
        if(! submatches.isEmpty())
        {
            const QByteArray utf8 = text.toUtf8();
            const int start = submatches.first().toObject()
                                  .value(QStringLiteral("start")).toInt();
            column = QString::fromUtf8(utf8.left(start)).size() + 1;
        }

        QJsonObject item;
        item.insert(QStringLiteral("relPath"), rel);
        item.insert(QStringLiteral("line"), data.value(QStringLiteral("line_number")).toInt());
        item.insert(QStringLiteral("column"), column);
        item.insert(QStringLiteral("text"), text.left(240).trimmed());
        results.append(item);

        if(results.size() >= maxResults)
        {
            truncated = true;
            break;
        }
    }

    return true;
}

///优先走 ripgrep；返回 false 时调用方回退到内置递归实现
bool searchWithRipgrep(const QString& root, const QString& keyword, bool byContent,
                       int maxResults, QJsonArray& results, bool& truncated)
{
    if(ripgrepPath().isEmpty())
    {
        return false;
    }

    if(byContent)
    {
        return runRipgrepContent(root, keyword, maxResults, results, truncated);
    }

    return runRipgrepName(root, keyword, maxResults, results);
}
}

ProjectService::ProjectService(QObject* parent)
    : QObject(parent)
{
    connect(&m_watcher, &QFileSystemWatcher::directoryChanged,
            this, &ProjectService::onDirectoryChanged);
    connect(&m_watcher, &QFileSystemWatcher::fileChanged,
            this, &ProjectService::onFileChanged);
}

bool ProjectService::open(const QString& root, QString& error)
{
    const QFileInfo info(root);
    if(! info.exists() || ! info.isDir())
    {
        error = QStringLiteral("目录不存在或不是文件夹: %1").arg(root);
        return false;
    }

    m_root = info.canonicalFilePath();
    if(m_root.isEmpty())
    {
        error = QStringLiteral("无法解析目录路径: %1").arg(root);
        return false;
    }

    ///重开工程时清掉旧监听，避免句柄残留
    m_watcher.removePaths(m_watcher.directories());
    m_watcher.removePaths(m_watcher.files());
    m_dirSignatures.clear();
    watchDir(m_root);
    return true;
}

void ProjectService::close()
{
    m_watcher.removePaths(m_watcher.directories());
    m_watcher.removePaths(m_watcher.files());
    m_dirSignatures.clear();
    m_root.clear();
}

QString ProjectService::name() const
{
    return m_root.isEmpty() ? QString() : QFileInfo(m_root).fileName();
}

bool ProjectService::toAbsolute(const QString& relPath, QString& absPath) const
{
    if(m_root.isEmpty())
    {
        return false;
    }

    QString rel = QDir::fromNativeSeparators(relPath);
    while(rel.startsWith(QLatin1Char('/')))
    {
        rel.remove(0, 1);
    }

    const QString joined = QDir(m_root).absoluteFilePath(rel);
    const QString canonical = QFileInfo(joined).canonicalFilePath();
    const QString target = canonical.isEmpty() ? QDir::cleanPath(joined) : canonical;

    if(target == m_root)
    {
        absPath = target;
        return true;
    }

    if(! target.startsWith(m_root + QLatin1Char('/')))
    {
        return false;
    }

    absPath = target;
    return true;
}

bool ProjectService::contains(const QString& path, QString& absPath) const
{
    if(m_root.isEmpty() || path.isEmpty())
    {
        return false;
    }

    const QString native = QDir::fromNativeSeparators(path);
    const QString canonical = QFileInfo(native).canonicalFilePath();
    const QString target = canonical.isEmpty() ? QDir::cleanPath(native) : canonical;

    if(target == m_root || target.startsWith(m_root + QLatin1Char('/')))
    {
        absPath = target;
        return true;
    }

    return false;
}

QString ProjectService::toRelative(const QString& absPath) const
{
    if(m_root.isEmpty())
    {
        return QString();
    }

    const QString clean = QDir::fromNativeSeparators(QDir::cleanPath(absPath));
    if(clean == m_root)
    {
        return QString();
    }

    if(! clean.startsWith(m_root + QLatin1Char('/')))
    {
        return QString();
    }

    return clean.mid(m_root.size() + 1);
}

QJsonObject ProjectService::describe() const
{
    QJsonObject obj;
    obj.insert(QStringLiteral("root"), m_root);
    obj.insert(QStringLiteral("name"), name());

    ///工作区记忆随工程信息一起下发，前端据此恢复标签与侧栏
    const QJsonObject workspace = loadWorkspace();
    if(! workspace.isEmpty())
    {
        obj.insert(QStringLiteral("workspace"), workspace);
    }

    return obj;
}

QJsonObject ProjectService::listDir(const QString& relPath, QString& error)
{
    QString absPath;
    if(! toAbsolute(relPath, absPath))
    {
        error = QStringLiteral("路径不在工程内: %1").arg(relPath);
        return QJsonObject();
    }

    const QDir dir(absPath);
    if(! dir.exists())
    {
        error = QStringLiteral("目录不存在: %1").arg(relPath);
        return QJsonObject();
    }

    ///列过的目录顺手监听，前端展开/刷新都会走到这里
    watchDir(absPath);

    QString base = QDir::fromNativeSeparators(relPath);
    while(base.startsWith(QLatin1Char('/')))
    {
        base.remove(0, 1);
    }
    while(base.endsWith(QLatin1Char('/')))
    {
        base.chop(1);
    }

    QJsonArray entries;
    const QFileInfoList infos = dir.entryInfoList(
        QDir::AllEntries | QDir::NoDotAndDotDot | QDir::NoSymLinks,
        QDir::DirsFirst | QDir::Name | QDir::IgnoreCase);

    for(const QFileInfo& info : infos)
    {
        ///工程内部目录（.git 等）不进入文件树
        if(info.isDir() && shouldSkipDir(info.fileName()))
        {
            continue;
        }

        QJsonObject item;
        item.insert(QStringLiteral("name"), info.fileName());
        item.insert(QStringLiteral("relPath"),
                    base.isEmpty() ? info.fileName()
                                   : base + QLatin1Char('/') + info.fileName());
        item.insert(QStringLiteral("isDir"), info.isDir());
        item.insert(QStringLiteral("size"), QJsonValue(static_cast<double>(info.size())));
        item.insert(QStringLiteral("mtime"),
                    QJsonValue(static_cast<double>(info.lastModified().toMSecsSinceEpoch())));
        entries.append(item);
    }

    QJsonObject result;
    result.insert(QStringLiteral("relPath"), base);
    result.insert(QStringLiteral("entries"), entries);
    return result;
}

bool ProjectService::isValidName(const QString& name, QString& error)
{
    if(name.isEmpty())
    {
        error = QStringLiteral("名称不能为空");
        return false;
    }

    if(name == QLatin1String(".") || name == QLatin1String(".."))
    {
        error = QStringLiteral("名称不合法: %1").arg(name);
        return false;
    }

    static const QString invalid = QStringLiteral("\\/:*?\"<>|");
    for(const QChar ch : name)
    {
        if(invalid.contains(ch) || ch.unicode() < 0x20)
        {
            error = QStringLiteral("名称包含非法字符: %1").arg(name);
            return false;
        }
    }

    ///Windows 下结尾的空格或点会被静默截断，直接拒绝以免路径错乱
    if(name.endsWith(QLatin1Char(' ')) || name.endsWith(QLatin1Char('.')))
    {
        error = QStringLiteral("名称不能以空格或点结尾");
        return false;
    }

    return true;
}

bool ProjectService::createEntry(const QString& relDir, const QString& name, bool isDir,
                                 QString& absPath, QString& error)
{
    if(! isValidName(name, error))
    {
        return false;
    }

    QString dirPath;
    if(! toAbsolute(relDir, dirPath))
    {
        error = QStringLiteral("目录不在工程内: %1").arg(relDir);
        return false;
    }

    const QDir dir(dirPath);
    if(! dir.exists())
    {
        error = QStringLiteral("目录不存在: %1").arg(relDir);
        return false;
    }

    const QString target = dir.absoluteFilePath(name);
    if(QFileInfo::exists(target))
    {
        error = QStringLiteral("同名文件或文件夹已存在: %1").arg(name);
        return false;
    }

    if(isDir)
    {
        if(! dir.mkdir(name))
        {
            error = QStringLiteral("创建文件夹失败: %1").arg(name);
            return false;
        }
    }
    else
    {
        QFile file(target);
        if(! file.open(QIODevice::WriteOnly))
        {
            error = QStringLiteral("创建文件失败: %1").arg(name);
            return false;
        }
        file.close();
    }

    absPath = QFileInfo(target).canonicalFilePath();
    if(absPath.isEmpty())
    {
        absPath = QDir::cleanPath(target);
    }
    return true;
}

bool ProjectService::renameEntry(const QString& relPath, const QString& newName,
                                 QString& absPath, QString& error)
{
    if(! isValidName(newName, error))
    {
        return false;
    }

    QString oldPath;
    if(! toAbsolute(relPath, oldPath))
    {
        error = QStringLiteral("路径不在工程内: %1").arg(relPath);
        return false;
    }

    if(oldPath == m_root)
    {
        error = QStringLiteral("不能重命名工程根目录");
        return false;
    }

    if(! QFileInfo::exists(oldPath))
    {
        error = QStringLiteral("文件或文件夹不存在: %1").arg(relPath);
        return false;
    }

    QDir parent = QFileInfo(oldPath).dir();
    const QString target = parent.absoluteFilePath(newName);
    if(QFileInfo::exists(target))
    {
        error = QStringLiteral("同名文件或文件夹已存在: %1").arg(newName);
        return false;
    }

    if(! parent.rename(QFileInfo(oldPath).fileName(), newName))
    {
        error = QStringLiteral("重命名失败: %1").arg(newName);
        return false;
    }

    absPath = QDir::cleanPath(target);
    return true;
}

bool ProjectService::trashEntry(const QString& relPath, QString& absPath, QString& error)
{
    if(! toAbsolute(relPath, absPath))
    {
        error = QStringLiteral("路径不在工程内: %1").arg(relPath);
        return false;
    }

    if(absPath == m_root)
    {
        error = QStringLiteral("不能删除工程根目录");
        return false;
    }

    if(! QFileInfo::exists(absPath))
    {
        error = QStringLiteral("文件或文件夹不存在: %1").arg(relPath);
        return false;
    }

#ifdef Q_OS_WIN
    ///SHFileOperation 的 pFrom 需要以双 \\0 结尾
    std::wstring from = QDir::toNativeSeparators(absPath).toStdWString();
    from.push_back(L'\0');
    from.push_back(L'\0');

    SHFILEOPSTRUCTW op = {};
    op.wFunc = FO_DELETE;
    op.pFrom = from.c_str();
    op.fFlags = FOF_ALLOWUNDO | FOF_NOCONFIRMATION | FOF_SILENT | FOF_NOERRORUI;

    const int rc = SHFileOperationW(&op);
    if(rc != 0 || op.fAnyOperationsAborted)
    {
        error = QStringLiteral("删除失败（错误码 %1）").arg(rc);
        return false;
    }
    return true;
#else
    if(QFileInfo(absPath).isDir())
    {
        error = QStringLiteral("当前平台不支持目录回收站删除");
        return false;
    }

    QFile file(absPath);
    if(! file.moveToTrash())
    {
        error = QStringLiteral("删除失败: %1").arg(relPath);
        return false;
    }
    return true;
#endif
}

QJsonObject ProjectService::search(const QString& query, const QString& mode,
                                   int maxResults, QString& error)
{
    if(m_root.isEmpty())
    {
        error = QStringLiteral("尚未打开工程");
        return QJsonObject();
    }

    const QString keyword = query.trimmed();
    if(keyword.isEmpty())
    {
        error = QStringLiteral("搜索内容不能为空");
        return QJsonObject();
    }

    const bool byContent = (mode == QStringLiteral("content"));
    if(maxResults <= 0 || maxResults > 2000)
    {
        maxResults = 400;
    }

    QJsonArray results;
    bool truncated = false;

    ///优先使用 ripgrep（VS Code 同款搜索后端），不可用时回退内置实现
    QElapsedTimer timer;
    timer.start();

    const QString rgPath = ripgrepPath();
    const bool usedRipgrep = ! rgPath.isEmpty()
        && searchWithRipgrep(m_root, keyword, byContent, maxResults, results, truncated);

    if(! usedRipgrep)
    {
        results = QJsonArray();
        truncated = false;
        searchDir(QDir(m_root), QString(), keyword, byContent, maxResults, results);
    }

    ///输出到「输出」面板，便于确认本次搜索实际走了哪个后端
    qInfo().noquote() << QStringLiteral("[search] backend=%1 elapsed=%2ms mode=%3 results=%4")
                             .arg(usedRipgrep ? QStringLiteral("ripgrep") : QStringLiteral("builtin"))
                             .arg(timer.elapsed())
                             .arg(byContent ? QStringLiteral("content") : QStringLiteral("name"))
                             .arg(results.size());

    if(usedRipgrep)
    {
        qInfo().noquote() << QStringLiteral("[search] rg=%1").arg(rgPath);
    }

    QJsonObject reply;
    reply.insert(QStringLiteral("query"), keyword);
    reply.insert(QStringLiteral("mode"), byContent ? QStringLiteral("content")
                                                   : QStringLiteral("name"));
    reply.insert(QStringLiteral("results"), results);
    reply.insert(QStringLiteral("truncated"), truncated || results.size() >= maxResults);
    return reply;
}

QJsonObject ProjectService::loadWorkspace() const
{
    if(m_root.isEmpty())
    {
        return QJsonObject();
    }

    QFile file(QDir(m_root).filePath(QStringLiteral(".monacoedit.json")));
    if(! file.exists() || file.size() > 1024 * 1024 || ! file.open(QIODevice::ReadOnly))
    {
        return QJsonObject();
    }

    const QJsonDocument doc = QJsonDocument::fromJson(file.readAll());
    return doc.isObject() ? doc.object() : QJsonObject();
}

bool ProjectService::saveWorkspace(const QJsonObject& state, QString& error)
{
    if(m_root.isEmpty())
    {
        error = QStringLiteral("尚未打开工程");
        return false;
    }

    QSaveFile file(QDir(m_root).filePath(QStringLiteral(".monacoedit.json")));
    if(! file.open(QIODevice::WriteOnly))
    {
        error = QStringLiteral("无法写入工作区记忆文件");
        return false;
    }

    file.write(QJsonDocument(state).toJson(QJsonDocument::Indented));
    if(! file.commit())
    {
        error = QStringLiteral("保存工作区记忆失败");
        return false;
    }

    return true;
}

void ProjectService::watchDir(const QString& absPath)
{
    if(absPath.isEmpty() || ! QFileInfo(absPath).isDir())
    {
        return;
    }

    ///大工程只监听已展开的目录，超过上限直接放弃，避免 Windows 句柄耗尽
    if(m_watcher.directories().size() >= 256)
    {
        return;
    }

    if(! m_watcher.directories().contains(absPath))
    {
        m_watcher.addPath(absPath);
        m_dirSignatures.insert(absPath, dirSignature(absPath));
    }
}

///直接子项（名称/类型）拼成指纹：文件内容、大小、mtime 变化不影响文件树结构
QString ProjectService::dirSignature(const QString& absPath) const
{
    const QFileInfoList infos = QDir(absPath).entryInfoList(
        QDir::Dirs | QDir::Files | QDir::NoDotAndDotDot,
        QDir::Name | QDir::IgnoreCase);

    QStringList parts;
    for(const QFileInfo& info : infos)
    {
        if(info.isDir() && shouldSkipDir(info.fileName()))
        {
            continue;
        }

        parts.append(QStringLiteral("%1|%2").arg(
            info.fileName(),
            info.isDir() ? QStringLiteral("d") : QStringLiteral("f")));
    }

    return parts.join(QLatin1Char(';'));
}

void ProjectService::watchFile(const QString& absPath)
{
    if(absPath.isEmpty() || ! QFileInfo(absPath).isFile())
    {
        return;
    }

    if(m_watcher.files().size() >= 128)
    {
        return;
    }

    if(! m_watcher.files().contains(absPath))
    {
        m_watcher.addPath(absPath);
    }
}

void ProjectService::onDirectoryChanged(const QString& absPath)
{
    ///写 .monacoedit.json 也会触发目录监听；内容没变就不通知前端，避免文件树被反复重建
    const QString signature = dirSignature(absPath);
    if(m_dirSignatures.value(absPath) == signature)
    {
        return;
    }

    m_dirSignatures.insert(absPath, signature);
    emit dirChanged(toRelative(absPath));
}

void ProjectService::onFileChanged(const QString& absPath)
{
    emit fileChanged(absPath);
}
