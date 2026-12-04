#ifndef EDITORVIEW_H
#define EDITORVIEW_H

#include <xhcefview.h>
#include <xhcefmanager.h>

class FileData;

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

signals:
    void documentStateChanged(const QString& path, bool dirty);
    void cursorMoved(int line, int column);

protected:
    void queryExec(const QString& queryName,
                   qint64 queryId,
                   bool persistent,
                   const QVariantList& paramList) override;
    void queryCanceled(qint64 queryId) override;

private:
    void handleOpenDialog(qint64 queryId, bool persistent);
    void handleSave(qint64 queryId, bool persistent, const QVariantMap& param);
    void handleSaveAs(qint64 queryId, bool persistent, const QVariantMap& param);
    void handleDirty(qint64 queryId, bool persistent, const QVariantMap& param);
    void handleCursor(qint64 queryId, bool persistent, const QVariantMap& param);
    void handleReady(qint64 queryId, bool persistent);
    void handleEventListen(qint64 queryId, bool persistent);

    ///把磁盘内容读入当前状态，不做前端通知
    bool readIntoState(const QString& path, FileData* out, QString& error);

    void replyOk(qint64 queryId, bool persistent, const QJsonObject& result);
    void replyFail(qint64 queryId, bool persistent,
                   const QString& code, const QString& message);

    ///向前端推送事件；前端未就绪时先缓存
    void pushEvent(const QString& type, const QJsonObject& data);
    void flushPendingEvents();

private:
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
