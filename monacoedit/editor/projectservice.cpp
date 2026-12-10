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
///搜索选项定义在 ProjectService 内，这里起别名，避免每个内部函数都写全限定名
using SearchOptions = ProjectService::SearchOptions;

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

///通配符匹配：文件名与相对路径都用 glob 语义
bool globMatch(const QString& pattern, const QString& text)
{
    const QRegularExpression re(QRegularExpression::wildcardToRegularExpression(pattern),
                                QRegularExpression::CaseInsensitiveOption);
    return re.match(text).hasMatch();
}

///把 "*.lua, *.c" 这类过滤列表拆成通配符；含 / 的按相对路径匹配，否则按文件名
bool matchFilterList(const QString& list, const QString& rel, const QString& name)
{
    const QStringList patterns = list.split(QRegularExpression(QStringLiteral("[,;\\s]+")),
                                            Qt::SkipEmptyParts);

    for(const QString& raw : patterns)
    {
        QString pattern = raw.trimmed();
        if(pattern.isEmpty())
        {
            continue;
        }

        const bool byPath = pattern.contains(QLatin1Char('/'))
            || pattern.contains(QLatin1Char('\\'));
        pattern.replace(QLatin1Char('\\'), QLatin1Char('/'));

        if(globMatch(pattern, byPath ? rel : name))
        {
            return true;
        }
    }

    return false;
}

///包含/排除过滤：include 非空时必须命中其一，exclude 命中则跳过
bool passesFilters(const SearchOptions& options, const QString& rel, const QString& name)
{
    if(! options.include.trimmed().isEmpty()
        && ! matchFilterList(options.include, rel, name))
    {
        return false;
    }

    if(! options.exclude.trimmed().isEmpty()
        && matchFilterList(options.exclude, rel, name))
    {
        return false;
    }

    return true;
}

///把用户输入编译成统一的正则：非正则模式先转义，全词模式补边界
QRegularExpression buildSearchRegex(const QString& query, const SearchOptions& options,
                                    bool* ok = nullptr)
{
    QString pattern = options.regex ? query : QRegularExpression::escape(query);
    if(options.wholeWord)
    {
        pattern = QStringLiteral("\\b(?:%1)\\b").arg(pattern);
    }

    QRegularExpression::PatternOptions flags = QRegularExpression::NoPatternOption;
    if(! options.caseSensitive)
    {
        flags |= QRegularExpression::CaseInsensitiveOption;
    }

    const QRegularExpression matcher(pattern, flags);
    if(ok)
    {
        *ok = matcher.isValid();
    }

    return matcher;
}

///替换串支持 $1 / \1 两种分组引用写法；非正则模式按字面量处理
QString expandReplacement(const QRegularExpressionMatch& match, const QString& replacement,
                          bool regex)
{
    if(! regex)
    {
        return replacement;
    }

    QString out;
    out.reserve(replacement.size());

    for(int index = 0; index < replacement.size(); ++index)
    {
        const QChar ch = replacement.at(index);

        if((ch == QLatin1Char('$') || ch == QLatin1Char('\\'))
            && index + 1 < replacement.size() && replacement.at(index + 1).isDigit())
        {
            int group = replacement.at(index + 1).digitValue();
            int next = index + 2;

            ///支持两位分组号（$12 → \12）
            if(next < replacement.size() && replacement.at(next).isDigit()
                && group * 10 + replacement.at(next).digitValue() <= 99)
            {
                group = group * 10 + replacement.at(next).digitValue();
                next += 1;
            }

            out += match.captured(group);
            index = next - 1;
            continue;
        }

        out += ch;
    }

    return out;
}

///递归搜索：名称模式只比文件名，内容模式逐行匹配并记录行列
void searchDir(const QDir& dir, const QString& relBase,
               const QString& query, const SearchOptions& options, bool byContent,
               int maxResults, QJsonArray& results)
{
    bool regexValid = false;
    const QRegularExpression matcher = buildSearchRegex(query, options, &regexValid);
    if(! regexValid)
    {
        return;
    }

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

            searchDir(QDir(info.absoluteFilePath()), rel, query, options, byContent,
                      maxResults, results);
            continue;
        }

        if(! passesFilters(options, rel, name))
        {
            continue;
        }

        if(! byContent)
        {
            if(matcher.match(name).hasMatch())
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
            QRegularExpressionMatchIterator iterator = matcher.globalMatch(line);

            while(iterator.hasNext() && matched < kMaxMatchesPerFile
                  && results.size() < maxResults)
            {
                const QRegularExpressionMatch match = iterator.next();
                if(match.capturedLength() == 0)
                {
                    continue;
                }

                QString text = line;
                if(text.size() > 240)
                {
                    text = text.left(240);
                }

                QJsonObject item;
                item.insert(QStringLiteral("relPath"), rel);
                item.insert(QStringLiteral("line"), index + 1);
                item.insert(QStringLiteral("column"), match.capturedStart() + 1);
                item.insert(QStringLiteral("length"), match.capturedLength());
                item.insert(QStringLiteral("text"), text.trimmed());
                results.append(item);

                ++matched;
            }
        }
    }
}

///递归收集待替换的文件，过滤规则与搜索一致
void collectFilesForReplace(const QDir& dir, const QString& relBase,
                            const SearchOptions& options, QStringList& files)
{
    const QFileInfoList infos = dir.entryInfoList(
        QDir::AllEntries | QDir::NoDotAndDotDot | QDir::NoSymLinks,
        QDir::DirsFirst | QDir::Name | QDir::IgnoreCase);

    for(const QFileInfo& info : infos)
    {
        const QString name = info.fileName();
        const QString rel = relBase.isEmpty() ? name : relBase + QLatin1Char('/') + name;

        if(info.isDir())
        {
            if(! shouldSkipDir(name))
            {
                collectFilesForReplace(QDir(info.absoluteFilePath()), rel, options, files);
            }
            continue;
        }

        if(info.size() > kMaxSearchFileSize || ! passesFilters(options, rel, name))
        {
            continue;
        }

        files.append(info.absoluteFilePath());
    }
}

///快速打开：递归收集文件相对路径，达到上限立即停止并标记截断
void collectFileEntries(const QDir& dir, const QString& relBase, int maxCount,
                        QJsonArray& files, bool& truncated)
{
    const QFileInfoList infos = dir.entryInfoList(
        QDir::AllEntries | QDir::NoDotAndDotDot | QDir::NoSymLinks,
        QDir::DirsFirst | QDir::Name | QDir::IgnoreCase);

    for(const QFileInfo& info : infos)
    {
        if(files.size() >= maxCount)
        {
            truncated = true;
            return;
        }

        const QString name = info.fileName();
        const QString rel = relBase.isEmpty() ? name : relBase + QLatin1Char('/') + name;

        if(info.isDir())
        {
            if(! shouldSkipDir(name))
            {
                collectFileEntries(QDir(info.absoluteFilePath()), rel, maxCount,
                                   files, truncated);
            }
            continue;
        }

        QJsonObject item;
        item.insert(QStringLiteral("relPath"), rel);
        item.insert(QStringLiteral("name"), name);
        files.append(item);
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

///公共参数
void appendRipgrepCommonArgs(QStringList& args)
{
    args << QStringLiteral("--no-config") << QStringLiteral("--no-messages");
}

///忽略与编辑无关的大目录（放在用户 glob 之后，保证排除优先级最高）
void appendSkipDirArgs(QStringList& args)
{
    for(const QString& dir : kSkipDirs)
    {
        args << QStringLiteral("-g") << QStringLiteral("!**/%1/**").arg(dir);
    }
}

///包含/排除通配符转成 ripgrep 的 -g 参数（用户可写多个，逗号/空格分隔）
void appendFilterArgs(QStringList& args, const SearchOptions& options)
{
    const QStringList include = options.include.split(
        QRegularExpression(QStringLiteral("[,;\\s]+")), Qt::SkipEmptyParts);
    for(const QString& raw : include)
    {
        QString pattern = raw.trimmed();
        pattern.replace(QLatin1Char('\\'), QLatin1Char('/'));
        if(! pattern.isEmpty())
        {
            args << QStringLiteral("-g") << pattern;
        }
    }

    const QStringList exclude = options.exclude.split(
        QRegularExpression(QStringLiteral("[,;\\s]+")), Qt::SkipEmptyParts);
    for(const QString& raw : exclude)
    {
        QString pattern = raw.trimmed();
        pattern.replace(QLatin1Char('\\'), QLatin1Char('/'));
        if(! pattern.isEmpty())
        {
            args << QStringLiteral("-g") << QStringLiteral("!%1").arg(pattern);
        }
    }
}

///文件名搜索：rg --files 按 glob 过滤，输出工程内相对路径
bool runRipgrepName(const QString& root, const QString& keyword,
                    const SearchOptions& options, int maxResults, QJsonArray& results)
{
    QProcess process;
    process.setWorkingDirectory(root);

    QStringList args;
    appendRipgrepCommonArgs(args);
    args << QStringLiteral("--files");

    ///--files 只支持 glob，大小写通过 --glob / --iglob 控制
    const QString glob = QStringLiteral("*%1*").arg(escapeGlob(keyword));
    if(options.caseSensitive)
    {
        args << QStringLiteral("--glob") << glob;
    }
    else
    {
        args << QStringLiteral("--iglob") << glob;
    }

    appendFilterArgs(args, options);
    appendSkipDirArgs(args);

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
bool runRipgrepContent(const QString& root, const QString& keyword,
                       const SearchOptions& options, int maxResults,
                       QJsonArray& results, bool& truncated)
{
    QProcess process;
    process.setWorkingDirectory(root);

    QStringList args;
    appendRipgrepCommonArgs(args);
    args << QStringLiteral("--json")
         << (options.caseSensitive ? QStringLiteral("--case-sensitive")
                                   : QStringLiteral("--ignore-case"));

    if(options.wholeWord)
    {
        args << QStringLiteral("--word-regexp");
    }

    ///非正则模式按字面量匹配；正则模式由 ripgrep 直接解释
    if(! options.regex)
    {
        args << QStringLiteral("--fixed-strings");
    }

    args << QStringLiteral("--max-count") << QString::number(kMaxMatchesPerFile)
         << QStringLiteral("--max-filesize") << QStringLiteral("2M");

    appendFilterArgs(args, options);
    appendSkipDirArgs(args);

    args << QStringLiteral("--") << keyword << QStringLiteral(".");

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

        ///submatch.start/end 是 UTF-8 字节偏移，换算成字符列号与长度
        int column = 1;
        int length = 0;
        const QJsonArray submatches = data.value(QStringLiteral("submatches")).toArray();
        if(! submatches.isEmpty())
        {
            const QJsonObject submatch = submatches.first().toObject();
            const QByteArray utf8 = text.toUtf8();
            const int start = submatch.value(QStringLiteral("start")).toInt();
            const int end = submatch.value(QStringLiteral("end")).toInt();
            column = QString::fromUtf8(utf8.left(start)).size() + 1;
            length = QString::fromUtf8(utf8.mid(start, end - start)).size();
        }

        QJsonObject item;
        item.insert(QStringLiteral("relPath"), rel);
        item.insert(QStringLiteral("line"), data.value(QStringLiteral("line_number")).toInt());
        item.insert(QStringLiteral("column"), column);
        item.insert(QStringLiteral("length"), length);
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
bool searchWithRipgrep(const QString& root, const QString& keyword,
                       const SearchOptions& options, bool byContent,
                       int maxResults, QJsonArray& results, bool& truncated)
{
    if(ripgrepPath().isEmpty())
    {
        return false;
    }

    if(byContent)
    {
        return runRipgrepContent(root, keyword, options, maxResults, results, truncated);
    }

    ///文件名搜索靠 glob 过滤，无法表达正则/全词，交给内置实现
    if(options.regex || options.wholeWord)
    {
        return false;
    }

    return runRipgrepName(root, keyword, options, maxResults, results);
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

    ///重开工程时清掉旧监听，避免句柄残留；列表为空时 removePaths 会打印警告，先判空
    const QStringList oldDirs = m_watcher.directories();
    if(! oldDirs.isEmpty())
    {
        m_watcher.removePaths(oldDirs);
    }
    const QStringList oldFiles = m_watcher.files();
    if(! oldFiles.isEmpty())
    {
        m_watcher.removePaths(oldFiles);
    }
    m_dirSignatures.clear();
    watchDir(m_root);
    return true;
}

void ProjectService::close()
{
    const QStringList oldDirs = m_watcher.directories();
    if(! oldDirs.isEmpty())
    {
        m_watcher.removePaths(oldDirs);
    }
    const QStringList oldFiles = m_watcher.files();
    if(! oldFiles.isEmpty())
    {
        m_watcher.removePaths(oldFiles);
    }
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

QJsonObject ProjectService::listFiles(int maxCount) const
{
    QJsonObject result;

    if(m_root.isEmpty())
    {
        return result;
    }

    ///上限兜底：避免超大工程一次回传过多数据把事件通道堵住
    const int limit = qBound(1, maxCount, 50000);
    QJsonArray files;
    bool truncated = false;

    collectFileEntries(QDir(m_root), QString(), limit, files, truncated);

    result.insert(QStringLiteral("files"), files);
    result.insert(QStringLiteral("truncated"), truncated);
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

bool ProjectService::trashEntry(const QString& relPath, bool permanent, QString& absPath, QString& error)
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
    ///带 FOF_ALLOWUNDO 才进回收站；完全删除时不带该标志
    op.fFlags = FOF_NOCONFIRMATION | FOF_SILENT | FOF_NOERRORUI;
    if(! permanent)
    {
        op.fFlags |= FOF_ALLOWUNDO;
    }

    const int rc = SHFileOperationW(&op);
    if(rc != 0 || op.fAnyOperationsAborted)
    {
        error = QStringLiteral("删除失败（错误码 %1）").arg(rc);
        return false;
    }
    return true;
#else
    ///完全删除：文件和目录都直接移除，不进回收站
    if(permanent)
    {
        const bool removed = QFileInfo(absPath).isDir()
            ? QDir(absPath).removeRecursively()
            : QFile::remove(absPath);

        if(! removed)
        {
            error = QStringLiteral("删除失败: %1").arg(relPath);
            return false;
        }
        return true;
    }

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

namespace
{
///复制目标已存在时追加 (1)(2)… 生成不冲突的路径
QString uniqueCopyTarget(const QString& dirPath, const QString& name, bool isDir)
{
    QString target = QDir(dirPath).filePath(name);
    if(! QFileInfo::exists(target))
    {
        return target;
    }

    ///文件夹保留完整名字，文件只对最后一级扩展名做拆分
    QString base = name;
    QString suffix;
    if(! isDir)
    {
        const int dot = name.lastIndexOf(QLatin1Char('.'));
        if(dot > 0)
        {
            base = name.left(dot);
            suffix = name.mid(dot);
        }
    }

    for(int index = 1; index < 1000; ++index)
    {
        const QString candidate = QStringLiteral("%1 (%2)%3").arg(base).arg(index).arg(suffix);
        const QString path = QDir(dirPath).filePath(candidate);
        if(! QFileInfo::exists(path))
        {
            return path;
        }
    }

    return QDir(dirPath).filePath(QStringLiteral("%1 (copy)%2").arg(base, suffix));
}

///递归复制文件或文件夹；符号链接跳过，避免循环
bool copyRecursively(const QString& source, const QString& target, QString& error)
{
    const QFileInfo info(source);
    if(info.isDir())
    {
        if(! QDir().mkpath(target))
        {
            error = QStringLiteral("创建目录失败：%1").arg(QDir::toNativeSeparators(target));
            return false;
        }

        const QFileInfoList children = QDir(source).entryInfoList(
            QDir::AllEntries | QDir::NoDotAndDotDot | QDir::NoSymLinks | QDir::Hidden);
        for(const QFileInfo& child : children)
        {
            const QString childTarget = QDir(target).filePath(child.fileName());
            if(! copyRecursively(child.absoluteFilePath(), childTarget, error))
            {
                return false;
            }
        }
        return true;
    }

    if(! QFile::copy(source, target))
    {
        error = QStringLiteral("复制失败：%1").arg(QDir::toNativeSeparators(source));
        return false;
    }
    return true;
}
}

bool ProjectService::copyInto(const QString& relDir, const QStringList& sources, bool overwrite,
                              QJsonArray& entries, QJsonArray& failures, QString& error)
{
    if(m_root.isEmpty())
    {
        error = QStringLiteral("尚未打开工程");
        return false;
    }

    QString absDir;
    if(! toAbsolute(relDir, absDir) || ! QFileInfo(absDir).isDir())
    {
        error = QStringLiteral("目标目录不在工程内: %1").arg(relDir);
        return false;
    }

    for(const QString& source : sources)
    {
        const QFileInfo info(source);
        QJsonObject failure;
        failure.insert(QStringLiteral("path"), QDir::fromNativeSeparators(source));

        if(! info.exists())
        {
            failure.insert(QStringLiteral("message"), QStringLiteral("文件不存在"));
            failures.append(failure);
            continue;
        }

        if(! info.isFile() && ! info.isDir())
        {
            failure.insert(QStringLiteral("message"), QStringLiteral("不是文件或文件夹"));
            failures.append(failure);
            continue;
        }

        const QString sourcePath = QDir::cleanPath(info.absoluteFilePath());
        const QString name = info.fileName();
        const QString target = overwrite
            ? QDir(absDir).filePath(name)
            : uniqueCopyTarget(absDir, name, info.isDir());
        const QString cleanTarget = QDir::cleanPath(target);

        ///文件夹不能复制到自身内部，否则递归会无限展开；覆盖自身也会先删掉源
        if(cleanTarget == sourcePath
            || (info.isDir()
                && cleanTarget.startsWith(sourcePath + QLatin1Char('/'))))
        {
            failure.insert(QStringLiteral("message"), QStringLiteral("不能复制到自身内部"));
            failures.append(failure);
            continue;
        }

        ///覆盖目录前会先删除目标，若源位于该目录内会连源一起删除
        if(overwrite && sourcePath.startsWith(cleanTarget + QLatin1Char('/')))
        {
            failure.insert(QStringLiteral("message"),
                           QStringLiteral("不能覆盖源文件所在的目录"));
            failures.append(failure);
            continue;
        }

        ///覆盖模式：先删除已存在的同名项，再按其原名复制
        if(overwrite && QFileInfo::exists(cleanTarget))
        {
            const bool removed = QFileInfo(cleanTarget).isDir()
                ? QDir(cleanTarget).removeRecursively()
                : QFile::remove(cleanTarget);
            if(! removed)
            {
                failure.insert(QStringLiteral("message"),
                               QStringLiteral("无法覆盖已存在的项：%1").arg(name));
                failures.append(failure);
                continue;
            }
        }

        QString copyError;
        if(! copyRecursively(sourcePath, cleanTarget, copyError))
        {
            failure.insert(QStringLiteral("message"), copyError);
            failures.append(failure);
            continue;
        }

        QJsonObject entry;
        entry.insert(QStringLiteral("relPath"), toRelative(cleanTarget));
        entry.insert(QStringLiteral("name"), QFileInfo(cleanTarget).fileName());
        entry.insert(QStringLiteral("isDir"), info.isDir());
        entries.append(entry);
    }

    return true;
}

QJsonObject ProjectService::search(const QString& query, const QString& mode,
                                   const SearchOptions& options, int maxResults,
                                   QString& error)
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

    ///先校验正则，避免 ripgrep 与内置实现给出不一致的错误信息
    bool regexValid = false;
    const QRegularExpression matcher = buildSearchRegex(keyword, options, &regexValid);
    if(! regexValid)
    {
        error = QStringLiteral("正则表达式无效：%1").arg(matcher.errorString());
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
        && searchWithRipgrep(m_root, keyword, options, byContent, maxResults,
                             results, truncated);

    if(! usedRipgrep)
    {
        results = QJsonArray();
        truncated = false;
        searchDir(QDir(m_root), QString(), keyword, options, byContent, maxResults, results);
        truncated = results.size() >= maxResults;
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
    reply.insert(QStringLiteral("elapsedMs"), static_cast<double>(timer.elapsed()));
    return reply;
}

QJsonObject ProjectService::replace(const QString& query, const QString& replacement,
                                    const SearchOptions& options, const QString& relPath,
                                    int line, int column,
                                    const QHash<QString, QString>& openFiles, QString& error)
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

    bool regexValid = false;
    const QRegularExpression matcher = buildSearchRegex(keyword, options, &regexValid);
    if(! regexValid)
    {
        error = QStringLiteral("正则表达式无效：%1").arg(matcher.errorString());
        return QJsonObject();
    }

    ///line > 0 表示只替换一处；relPath 为空表示整个工程
    const bool single = line > 0;
    const QString target = relPath.trimmed();

    QStringList files;
    if(! target.isEmpty())
    {
        QString absPath;
        if(! toAbsolute(target, absPath) || ! QFileInfo(absPath).isFile())
        {
            error = QStringLiteral("文件不在工程内: %1").arg(target);
            return QJsonObject();
        }

        files.append(absPath);
    }
    else
    {
        collectFilesForReplace(QDir(m_root), QString(), options, files);
    }

    int filesChanged = 0;
    int replacements = 0;
    QJsonArray changed;

    for(const QString& absPath : files)
    {
        const QFileInfo info(absPath);
        const QHash<QString, QString>::const_iterator openIt =
            openFiles.constFind(QDir::fromNativeSeparators(info.absoluteFilePath()));
        const bool deferred = (openIt != openFiles.constEnd());

        if(! deferred && info.size() > kMaxSearchFileSize)
        {
            continue;
        }

        FileData data;
        QString readError;
        if(deferred)
        {
            ///已打开文档：以编辑器缓冲区内容为基准，替换结果不落盘
            data.content = openIt.value();
        }
        else if(! FileService::read(absPath, &data, readError))
        {
            continue;
        }

        const QStringList lines = data.content.split(QLatin1Char('\n'));
        QStringList updated = lines;
        int fileCount = 0;

        for(int index = 0; index < lines.size(); ++index)
        {
            const QString& source = lines.at(index);

            ///单处替换：只处理指定行，并优先命中指定列
            if(single)
            {
                if(index + 1 != line)
                {
                    continue;
                }

                QRegularExpressionMatchIterator iterator = matcher.globalMatch(source);
                while(iterator.hasNext())
                {
                    const QRegularExpressionMatch match = iterator.next();
                    if(match.capturedLength() == 0)
                    {
                        continue;
                    }

                    if(column > 0 && match.capturedStart() + 1 != column)
                    {
                        continue;
                    }

                    QString replaced = source;
                    replaced.replace(match.capturedStart(), match.capturedLength(),
                                     expandReplacement(match, replacement, options.regex));
                    updated[index] = replaced;
                    fileCount = 1;
                    break;
                }

                break;
            }

            QRegularExpressionMatchIterator iterator = matcher.globalMatch(source);
            QVector<QRegularExpressionMatch> matches;
            while(iterator.hasNext())
            {
                const QRegularExpressionMatch match = iterator.next();
                if(match.capturedLength() > 0)
                {
                    matches.append(match);
                }
            }

            if(matches.isEmpty())
            {
                continue;
            }

            ///从右往左替换，避免前一次替换改变后续命中的偏移
            QString replaced = source;
            for(int pos = matches.size() - 1; pos >= 0; --pos)
            {
                const QRegularExpressionMatch& match = matches.at(pos);
                replaced.replace(match.capturedStart(), match.capturedLength(),
                                 expandReplacement(match, replacement, options.regex));
                ++fileCount;
            }

            updated[index] = replaced;
        }

        if(fileCount == 0)
        {
            continue;
        }

        FileData out;
        out.content = updated.join(QLatin1Char('\n'));
        out.encoding = data.encoding;
        out.eol = data.eol;

        QJsonObject entry;
        entry.insert(QStringLiteral("relPath"), toRelative(absPath));
        entry.insert(QStringLiteral("replacements"), fileCount);

        if(deferred)
        {
            ///已打开文档由前端更新缓冲区并标记未保存，这里只回传替换后的内容
            entry.insert(QStringLiteral("path"),
                         QDir::fromNativeSeparators(info.absoluteFilePath()));
            entry.insert(QStringLiteral("content"), out.content);
        }
        else
        {
            FileData written;
            QString writeError;
            if(! FileService::write(absPath, &out, &written, writeError))
            {
                error = writeError;
                return QJsonObject();
            }

            watchFile(absPath);
        }

        ++filesChanged;
        replacements += fileCount;
        changed.append(entry);
    }

    QJsonObject reply;
    reply.insert(QStringLiteral("filesChanged"), filesChanged);
    reply.insert(QStringLiteral("replacements"), replacements);
    reply.insert(QStringLiteral("files"), changed);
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
