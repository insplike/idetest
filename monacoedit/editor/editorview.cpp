#include "editorview.h"

#include "protocol.h"

#include "fileservice.h"
#include "filedata.h"


namespace
{
    QString toCompactJson(const QJsonObject& obj)
    {
        return QString::fromUtf8(QJsonDocument(obj).toJson(QJsonDocument::Compact));
    }
}

EditorView::EditorView(QWidget* parent, const QString& initUrl, bool urlToFolder,
                       bool useSoftWare, bool useOpenGLWindow)
    : XHCefView(parent, initUrl, urlToFolder, useSoftWare, useOpenGLWindow)
{
    ///未注册的方法会在消息路由层被直接丢弃，前后端都收不到回调
    registerOnqueryMethod(Proto::Method::AppReady);
    registerOnqueryMethod(Proto::Method::FileOpenDialog);
    registerOnqueryMethod(Proto::Method::FileSave);
    registerOnqueryMethod(Proto::Method::FileSaveAs);
    registerOnqueryMethod(Proto::Method::EditorDirty);
    registerOnqueryMethod(Proto::Method::EditorCursor);
    registerOnqueryMethod(Proto::Method::EventListen);
}

EditorView* EditorView::create(QWidget* parent, const QString& initUrl, bool urlToFolder)
{
    ///首次调用时注册创建回调，之后所有视图都由 manager 创建
    static const bool creatorRegistered = []()
    {
        xhCefManager->setViewCreateFunc([](QWidget* viewParent, const QString& url,
                                           bool toFolder, bool useSoftWare,
                                           bool useOpenGLWindow) -> XHCefView*
        {
            return new EditorView(viewParent, url, toFolder, useSoftWare, useOpenGLWindow);
        });
        return true;
    }();
    Q_UNUSED(creatorRegistered);

    return static_cast<EditorView*>(
        xhCefManager->createView(parent, initUrl, urlToFolder));
}

bool EditorView::readIntoState(const QString& path, FileData* out, QString& error)
{
    if(! FileService::read(path, out, error))
    {
        return false;
    }

    m_path = QFileInfo(path).absoluteFilePath();
    m_encoding = out->encoding;
    m_eol = out->eol;
    m_mtime = out->mtime;
    m_dirty = false;
    return true;
}

bool EditorView::loadFile(const QString& path, QString* error)
{
    FileData data;
    QString err;
    if(! readIntoState(path, &data, err))
    {
        if(error)
        {
            *error = err;
        }
        return false;
    }

    emit documentStateChanged(m_path, false);

    QJsonObject payload;
    payload.insert(QStringLiteral("path"), m_path);
    payload.insert(QStringLiteral("content"), data.content);
    payload.insert(QStringLiteral("encoding"), data.encoding);
    payload.insert(QStringLiteral("eol"), data.eol);
    payload.insert(QStringLiteral("mtime"), QJsonValue(data.mtime));
    pushEvent(Proto::Event::FileOpened, payload);
    return true;
}

void EditorView::requestSave()
{
    QJsonObject command;
    command.insert(QStringLiteral("type"), Proto::Event::CommandSave);
    executeJavaScript(QStringLiteral("window.editorHost && window.editorHost.onCommand(%1)")
                          .arg(toCompactJson(command)));
}

void EditorView::requestSaveAs()
{
    QJsonObject command;
    command.insert(QStringLiteral("type"), Proto::Event::CommandSaveAs);
    executeJavaScript(QStringLiteral("window.editorHost && window.editorHost.onCommand(%1)")
                          .arg(toCompactJson(command)));
}

void EditorView::queryExec(const QString& queryName,
                           qint64 queryId,
                           bool persistent,
                           const QVariantList& paramList)
{
    const QVariantMap param = paramList.isEmpty() ? QVariantMap()
                                                  : paramList.first().toMap();

    if(queryName == Proto::Method::AppReady)
    {
        handleReady(queryId, persistent);
    }
    else if(queryName == Proto::Method::FileOpenDialog)
    {
        handleOpenDialog(queryId, persistent);
    }
    else if(queryName == Proto::Method::FileSave)
    {
        handleSave(queryId, persistent, param);
    }
    else if(queryName == Proto::Method::FileSaveAs)
    {
        handleSaveAs(queryId, persistent, param);
    }
    else if(queryName == Proto::Method::EditorDirty)
    {
        handleDirty(queryId, persistent, param);
    }
    else if(queryName == Proto::Method::EditorCursor)
    {
        handleCursor(queryId, persistent, param);
    }
    else if(queryName == Proto::Method::EventListen)
    {
        handleEventListen(queryId, persistent);
    }
    else
    {
        replyFail(queryId, persistent, QStringLiteral("E_UNKNOWN_METHOD"),
                  QStringLiteral("unknown method: %1").arg(queryName));
    }
}

void EditorView::queryCanceled(qint64 queryId)
{
    if(queryId == m_eventQueryId)
    {
        m_eventQueryId = -1;
    }
}

void EditorView::handleReady(qint64 queryId, bool persistent)
{
    m_ready = true;

    QJsonObject result;
    result.insert(QStringLiteral("version"), QStringLiteral("0.1.0"));
    result.insert(QStringLiteral("managerVersion"), xhCefManager->versonString());
    replyOk(queryId, persistent, result);

    flushPendingEvents();
}

void EditorView::handleOpenDialog(qint64 queryId, bool persistent)
{
    const QString path = QFileDialog::getOpenFileName(
        this, QStringLiteral("打开 Lua 文件"),
        m_path.isEmpty() ? QString() : QFileInfo(m_path).absolutePath(),
        QStringLiteral("Lua 文件 (*.lua);;所有文件 (*.*)"));

    if(path.isEmpty())
    {
        QJsonObject result;
        result.insert(QStringLiteral("cancel"), true);
        replyOk(queryId, persistent, result);
        return;
    }

    FileData data;
    QString error;
    if(! readIntoState(path, &data, error))
    {
        replyFail(queryId, persistent, QStringLiteral("E_OPEN"), error);
        return;
    }

    emit documentStateChanged(m_path, false);

    QJsonObject result;
    result.insert(QStringLiteral("path"), m_path);
    result.insert(QStringLiteral("content"), data.content);
    result.insert(QStringLiteral("encoding"), data.encoding);
    result.insert(QStringLiteral("eol"), data.eol);
    result.insert(QStringLiteral("mtime"), QJsonValue(data.mtime));
    replyOk(queryId, persistent, result);
}

void EditorView::handleSave(qint64 queryId, bool persistent, const QVariantMap& param)
{
    QString path = param.value(QStringLiteral("path")).toString();
    if(path.isEmpty())
    {
        path = m_path;
    }

    if(path.isEmpty())
    {
        replyFail(queryId, persistent, QStringLiteral("E_NO_PATH"),
                  QStringLiteral("当前文件没有路径，请先另存为"));
        return;
    }

    FileData input;
    input.content = param.value(QStringLiteral("content")).toString();
    input.encoding = param.value(QStringLiteral("encoding"), m_encoding).toString();
    input.eol = param.value(QStringLiteral("eol"), m_eol).toString();

    FileData output;
    QString error;
    if(! FileService::write(path, &input, &output, error))
    {
        replyFail(queryId, persistent, QStringLiteral("E_SAVE"), error);
        return;
    }

    m_path = QFileInfo(path).absoluteFilePath();
    m_encoding = input.encoding;
    m_eol = input.eol;
    m_mtime = output.mtime;
    m_dirty = false;

    emit documentStateChanged(m_path, false);

    QJsonObject result;
    result.insert(QStringLiteral("path"), m_path);
    result.insert(QStringLiteral("mtime"), QJsonValue(output.mtime));
    result.insert(QStringLiteral("size"), QJsonValue(output.size));
    replyOk(queryId, persistent, result);
}

void EditorView::handleSaveAs(qint64 queryId, bool persistent, const QVariantMap& param)
{
    const QString suggested = param.value(QStringLiteral("suggestedName")).toString();
    const QString startPath = m_path.isEmpty()
                                  ? (suggested.isEmpty() ? QString() : suggested)
                                  : m_path;

    const QString path = QFileDialog::getSaveFileName(
        this, QStringLiteral("另存为"), startPath,
        QStringLiteral("Lua 文件 (*.lua);;所有文件 (*.*)"));

    if(path.isEmpty())
    {
        QJsonObject result;
        result.insert(QStringLiteral("cancel"), true);
        replyOk(queryId, persistent, result);
        return;
    }

    QVariantMap saveParam = param;
    saveParam.insert(QStringLiteral("path"), path);
    handleSave(queryId, persistent, saveParam);
}

void EditorView::handleDirty(qint64 queryId, bool persistent, const QVariantMap& param)
{
    const bool dirty = param.value(QStringLiteral("dirty")).toBool();
    if(dirty != m_dirty)
    {
        m_dirty = dirty;
        emit documentStateChanged(m_path, m_dirty);
    }

    replyOk(queryId, persistent, QJsonObject());
}

void EditorView::handleCursor(qint64 queryId, bool persistent, const QVariantMap& param)
{
    const int line = param.value(QStringLiteral("line")).toInt();
    const int column = param.value(QStringLiteral("column")).toInt();
    emit cursorMoved(line, column);

    replyOk(queryId, persistent, QJsonObject());
}

void EditorView::handleEventListen(qint64 queryId, bool persistent)
{
    m_eventQueryId = queryId;

    QJsonObject result;
    result.insert(QStringLiteral("listening"), true);
    replyOk(queryId, persistent, result);

    flushPendingEvents();
}

void EditorView::replyOk(qint64 queryId, bool persistent, const QJsonObject& result)
{
    QJsonObject body;
    body.insert(QStringLiteral("ok"), true);
    body.insert(QStringLiteral("result"), result);
    queryResponse(queryId, persistent, 0, toCompactJson(body), QString());
}

void EditorView::replyFail(qint64 queryId, bool persistent,
                           const QString& code, const QString& message)
{
    QJsonObject error;
    error.insert(QStringLiteral("code"), code);
    error.insert(QStringLiteral("message"), message);

    QJsonObject body;
    body.insert(QStringLiteral("ok"), false);
    body.insert(QStringLiteral("error"), error);
    queryResponse(queryId, persistent, 0, toCompactJson(body), QString());
}

void EditorView::pushEvent(const QString& type, const QJsonObject& data)
{
    QJsonObject event;
    event.insert(QStringLiteral("type"), type);
    event.insert(QStringLiteral("data"), data);

    if(m_eventQueryId < 0 || ! m_ready)
    {
        m_pendingEvents.append(event);
        return;
    }

    queryResponse(m_eventQueryId, true, 0, toCompactJson(event), QString());
}

void EditorView::flushPendingEvents()
{
    if(m_eventQueryId < 0)
    {
        return;
    }

    const QVector<QJsonObject> events = m_pendingEvents;
    m_pendingEvents.clear();

    for(const QJsonObject& event : events)
    {
        queryResponse(m_eventQueryId, true, 0, toCompactJson(event), QString());
    }
}
