#ifndef PROJECTSERVICE_H
#define PROJECTSERVICE_H

#include <QtCore>
#include <QFileSystemWatcher>

///工程根管理：持有工程目录、做路径越界校验、提供工程内文件操作与变更监听
class ProjectService : public QObject
{
    Q_OBJECT

public:
    explicit ProjectService(QObject* parent = nullptr);

    ///打开工程根目录；成功后 root() 为规范化后的绝对路径
    bool open(const QString& root, QString& error);
    void close();

    bool isOpen() const { return ! m_root.isEmpty(); }
    QString root() const { return m_root; }
    QString name() const;

    ///工程信息（root/name），用于回传给前端
    QJsonObject describe() const;

    ///列出 relPath 对应的单层子项；失败返回空对象并写入 error
    QJsonObject listDir(const QString& relPath, QString& error);

    ///把工程内相对路径解析为绝对路径；越界时返回 false
    bool toAbsolute(const QString& relPath, QString& absPath) const;

    ///校验一个绝对路径是否位于工程内（文件被外部修改后重载时用）
    bool contains(const QString& path, QString& absPath) const;

    ///绝对路径转工程内相对路径；不在工程内时返回空串
    QString toRelative(const QString& absPath) const;

    ///在 relDir 下新建文件或文件夹，成功时回传绝对路径
    bool createEntry(const QString& relDir, const QString& name, bool isDir,
                     QString& absPath, QString& error);

    ///重命名 relPath，成功时回传新的绝对路径
    bool renameEntry(const QString& relPath, const QString& newName,
                     QString& absPath, QString& error);

    ///删除条目：permanent 为 true 时直接删除，否则移入回收站；成功时回传绝对路径
    bool trashEntry(const QString& relPath, bool permanent, QString& absPath, QString& error);

    ///把外部文件/文件夹复制到工程内 relDir 下
    ///overwrite 为 false 时同名自动追加 (1)(2) 序号，为 true 时删除同名项后覆盖
    ///entries 为成功项（relPath/name/isDir），failures 为失败项（path/message）
    bool copyInto(const QString& relDir, const QStringList& sources, bool overwrite,
                  QJsonArray& entries, QJsonArray& failures, QString& error);

    ///搜索/替换的匹配选项
    struct SearchOptions
    {
        bool caseSensitive = false; ///< 区分大小写
        bool wholeWord = false;     ///< 全字匹配
        bool regex = false;         ///< 正则表达式
        QString include;            ///< 包含文件通配符，逗号/空格分隔，空表示不限
        QString exclude;            ///< 排除文件通配符
    };

    ///全局搜索：mode = name（文件名）| content（文件内容）
    QJsonObject search(const QString& query, const QString& mode,
                       const SearchOptions& options, int maxResults, QString& error);

    ///快速打开：递归列出工程内全部文件（跳过 .git 等目录），超过 maxCount 截断
    QJsonObject listFiles(int maxCount) const;

    ///全局替换：relPath 为空时替换整个工程；line > 0 时只替换该行 column 处的一处命中
    ///openFiles 是前端已打开文档的“绝对路径 -> 当前内容”快照：这些文件只回传替换结果、
    ///不写盘，由前端写回编辑器缓冲区并保持未保存状态
    QJsonObject replace(const QString& query, const QString& replacement,
                        const SearchOptions& options, const QString& relPath,
                        int line, int column, const QHash<QString, QString>& openFiles,
                        QString& error);

    ///读取工作区状态（工程根下 .monacoedit.json）；不存在返回空对象
    QJsonObject loadWorkspace() const;
    ///写入工作区状态（原子写入）
    bool saveWorkspace(const QJsonObject& state, QString& error);

    ///监听某个目录（通常由 dir.list 自动触发）
    void watchDir(const QString& absPath);
    ///监听某个文件（打开或保存后调用）
    void watchFile(const QString& absPath);

signals:
    void dirChanged(const QString& relPath);
    void fileChanged(const QString& absPath);

private slots:
    void onDirectoryChanged(const QString& absPath);
    void onFileChanged(const QString& absPath);

private:
    static bool isValidName(const QString& name, QString& error);

    ///目录内容指纹：忽略隐藏的工作区文件，用于过滤自身写入引发的目录变更
    QString dirSignature(const QString& absPath) const;

    QString m_root;
    QFileSystemWatcher m_watcher;
    QHash<QString, QString> m_dirSignatures;
};

#endif // PROJECTSERVICE_H
