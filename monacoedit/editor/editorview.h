#ifndef EDITORVIEW_H
#define EDITORVIEW_H

#include <xhcefview.h>
#include <xhcefmanager.h>

#include "projectservice.h"
#include "runservice.h"
#include "luaservice/languageservice.h"

class FileData;
class QDragEnterEvent;
class QDragLeaveEvent;
class QDropEvent;

///Monaco 编辑器视图：接管 cefQuery 的业务分发，并把文件/编辑状态同步给宿主窗口
class EditorView : public XHCefView
{
    Q_OBJECT
public:
    explicit EditorView(QWidget* parent = nullptr,
                        const QString& initUrl = QString(),
                        bool urlToFolder = true,
                        bool useSoftWare = true,
                        bool useOpenGLWindow = false);

    ///创建视图的唯一入口：注册创建回调后由 manager 创建
    ///（manager 负责把视图注册进视图表，鼠标/键盘事件与退出解绑才有效）
    static EditorView* create(QWidget* parent = nullptr,
                              const QString& initUrl = QString(),
                              bool urlToFolder = true);

    ///读取文件并推送给前端显示
    bool loadFile(const QString& path, QString* error = nullptr);

    QString currentFilePath() const { return m_path; }
    QString encoding() const { return m_encoding; }
    QString eol() const { return m_eol; }
    bool isDirty() const { return m_dirty; }

    ///由菜单触发：让前端把当前内容提交回来保存
    void requestSave();
    void requestSaveAs();

    ///把一条日志推给前端输出面板
    void appendLogLine(const QString& level, const QString& time, const QString& text);

    ///由菜单触发：弹出目录选择框并把工程根推给前端
    void openProjectDialog();

    ///按绝对路径打开工程（最近工程与启动恢复用）
    bool openProjectPath(const QString& root, QString& error);

    ///关闭当前工程：清空监听与树，并取消启动自动恢复
    void closeProject();

    ///启动时恢复上次打开的工程；目录已失效则静默跳过
    void restoreLastProject();

    ///最近打开过的工程根目录（最新的在前）
    QStringList recentProjects() const;

    ///从最近工程列表移除（目录已失效时调用）
    void forgetProject(const QString& root);

    ///清空最近工程记录
    void clearRecentProjects();

signals:
    void documentStateChanged(const QString& path, bool dirty);
    void projectOpened(const QString& root);
    void projectClosed();
    void cursorMoved(int line, int column);

protected:
    void queryExec(const QString& queryName,
                   qint64 queryId,
                   bool persistent,
                   const QVariantList& paramList) override;
    void queryCanceled(qint64 queryId) override;

    ///外部文件拖入：渲染进程只能拿到文件名，宿主把绝对路径注入页面，
    ///由页面按落点决定“编辑区打开 / 工程区复制”
    void dragEnterEvent(QDragEnterEvent* event) override;
    void dragLeaveEvent(QDragLeaveEvent* event) override;
    void dropEvent(QDropEvent* event) override;

private:
    void handleOpenDialog(qint64 queryId, bool persistent);
    ///按绝对路径打开任意文件（最近文件）
    void handleOpenPath(qint64 queryId, bool persistent, const QVariantMap& param);
    void openAbsolutePath(qint64 queryId, bool persistent, const QString& path);
    void handleProjectOpenDialog(qint64 queryId, bool persistent);
    void handleProjectInfo(qint64 queryId, bool persistent);
    ///关闭当前工程
    void handleProjectClose(qint64 queryId, bool persistent);
    ///最近工程：列表 / 打开 / 清空
    void handleRecentList(qint64 queryId, bool persistent);
    void handleRecentOpen(qint64 queryId, bool persistent, const QVariantMap& param);
    void handleRecentClear(qint64 queryId, bool persistent);
    void handleDirList(qint64 queryId, bool persistent, const QVariantMap& param);
    void handleFileRead(qint64 queryId, bool persistent, const QVariantMap& param);
    ///读取图片供前端只读预览
    void handleReadImage(qint64 queryId, bool persistent, const QVariantMap& param);
    void handleFileCreate(qint64 queryId, bool persistent, const QVariantMap& param);
    void handleFileRename(qint64 queryId, bool persistent, const QVariantMap& param);
    void handleFileTrash(qint64 queryId, bool persistent, const QVariantMap& param);
    ///把外部拖入的文件/文件夹复制到工程内指定目录
    void handleFileCopyInto(qint64 queryId, bool persistent, const QVariantMap& param);
    void handleFileReveal(qint64 queryId, bool persistent, const QVariantMap& param);
    ///交给系统默认浏览器打开外部链接
    void handleOpenUrl(qint64 queryId, bool persistent, const QVariantMap& param);
    ///全局搜索（文件名/内容）
    void handleProjectSearch(qint64 queryId, bool persistent, const QVariantMap& param);
    ///快速打开：返回工程内全部文件列表
    void handleProjectFiles(qint64 queryId, bool persistent, const QVariantMap& param);
    ///全局替换（全部替换 / 单处替换）
    void handleProjectReplace(qint64 queryId, bool persistent, const QVariantMap& param);
    ///保存工作区状态到工程根下 .monacoedit.json
    void handleWorkspaceSave(qint64 queryId, bool persistent, const QVariantMap& param);
    ///切换活动文档时同步路径/编码/换行/脏标记，用于标题栏与状态栏
    void handleActivate(qint64 queryId, bool persistent, const QVariantMap& param);
    void handleSave(qint64 queryId, bool persistent, const QVariantMap& param);
    void handleSaveAs(qint64 queryId, bool persistent, const QVariantMap& param);
    void handleDirty(qint64 queryId, bool persistent, const QVariantMap& param);
    void handleCursor(qint64 queryId, bool persistent, const QVariantMap& param);
    ///LSP JSON-RPC 报文入口：有响应时回传 json，通知类只回 accepted
    void handleLspMessage(qint64 queryId, bool persistent, const QVariantMap& param);
    ///重新扫描语言 API 存根
    void handleLspReloadApi(qint64 queryId, bool persistent);
    ///运行当前文件
    void handleRunStart(qint64 queryId, bool persistent, const QVariantMap& param);
    ///读取 launch.json 的启动配置列表
    void handleRunConfigs(qint64 queryId, bool persistent);
    ///停止正在运行的进程
    void handleRunStop(qint64 queryId, bool persistent);
    void handleReady(qint64 queryId, bool persistent);
    ///应用与依赖库版本（关于对话框）
    void handleAppInfo(qint64 queryId, bool persistent);
    void handleEventListen(qint64 queryId, bool persistent);

    ///把磁盘内容读入当前状态，不做前端通知
    bool readIntoState(const QString& path, FileData* out, QString& error,
                       bool force = false);

    ///记录最近工程（去重、上限 8 个），并记住为上次工程
    void rememberProject(const QString& root);

    void replyOk(qint64 queryId, bool persistent, const QJsonObject& result);
    void replyFail(qint64 queryId, bool persistent,
                   const QString& code, const QString& message);

    ///向前端推送事件；前端未就绪时先缓存
    void pushEvent(const QString& type, const QJsonObject& data);
    void flushPendingEvents();

private:
    ProjectService m_project;
    RunService m_run;
    lua::LanguageService m_lua;
    QString m_path;
    QString m_encoding = QStringLiteral("utf-8");
    QString m_eol = QStringLiteral("lf");
    qint64  m_mtime = 0;
    bool    m_dirty = false;
    bool    m_ready = false;

    ///持久查询通道（event.listen）的 queryId，-1 表示前端尚未订阅
    qint64  m_eventQueryId = -1;
    QVector<QJsonObject> m_pendingEvents;
};

#endif // EDITORVIEW_H
