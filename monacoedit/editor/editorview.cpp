#include "editorview.h"

#include "protocol.h"

#include "fileservice.h"
#include "filedata.h"

#include <QFileDialog>
#include <QMessageBox>
#include <QDir>
#include <QFile>
#include <QFileInfo>
#include <QHash>
#include <QJsonArray>
#include <QJsonDocument>
#include <QMimeData>
#include <QDragEnterEvent>
#include <QDragLeaveEvent>
#include <QDropEvent>
#include <QProcess>
#include <QDesktopServices>
#include <QUrl>
#include <QSettings>
#include <QSysInfo>
#include <QCoreApplication>

#ifdef Q_OS_WIN
#ifndef NOMINMAX
#define NOMINMAX
#endif
#include <windows.h>
#endif


namespace
{
    QString toCompactJson(const QJsonObject& obj)
    {
        return QString::fromUtf8(QJsonDocument(obj).toJson(QJsonDocument::Compact));
    }

    ///外部文件拖入的路径注入脚本：渲染进程的 DataTransfer 只有文件名，
    ///绝对路径由宿主从 QMimeData 取出后写入 window.__externalDragFiles
    QString externalDragPathsScript(const QMimeData* mimeData)
    {
        if(! mimeData || ! mimeData->hasUrls())
        {
            return QString();
        }

        QJsonArray files;
        for(const QUrl& url : mimeData->urls())
        {
            if(url.isLocalFile())
            {
                files.append(QDir::fromNativeSeparators(url.toLocalFile()));
            }
        }

        if(files.isEmpty())
        {
            return QString();
        }

        return QStringLiteral("window.__externalDragFiles = %1;")
            .arg(QString::fromUtf8(QJsonDocument(files).toJson(QJsonDocument::Compact)));
    }

    ///最近工程记录存放在 %APPDATA%/monacoedit/monacoedit.ini
    const int kMaxRecentProjects = 8;

    ///图片预览上限：超过后不加载，避免 base64 撑爆前端内存
    const qint64 kMaxImageSize = 32LL * 1024 * 1024;

#ifdef Q_OS_WIN
    ///读取 PE 版本资源里的 FileVersion
    ///libcef.dll 形如 101.0.18+g367b4a0+chromium-101.0.4951.67
    QString fileVersionString(const QString& path)
    {
        const QString nativePath = QDir::toNativeSeparators(path);
        DWORD handle = 0;
        const DWORD size =
            GetFileVersionInfoSizeW(reinterpret_cast<LPCWSTR>(nativePath.utf16()), &handle);
        if(size == 0)
        {
            return QString();
        }

        QByteArray buffer(static_cast<int>(size), '\0');
        if(! GetFileVersionInfoW(reinterpret_cast<LPCWSTR>(nativePath.utf16()), 0, size,
                                 buffer.data()))
        {
            return QString();
        }

        ///版本资源按语言/代码页分组，取第一组查询 FileVersion
        struct Translation
        {
            WORD language;
            WORD codepage;
        };

        Translation* translation = nullptr;
        UINT translationSize = 0;
        if(! VerQueryValueW(buffer.data(), L"\\VarFileInfo\\Translation",
                            reinterpret_cast<LPVOID*>(&translation), &translationSize)
           || translationSize < sizeof(Translation))
        {
            return QString();
        }

        const QString query = QStringLiteral("\\StringFileInfo\\%1%2\\FileVersion")
            .arg(translation->language, 4, 16, QLatin1Char('0'))
            .arg(translation->codepage, 4, 16, QLatin1Char('0'));

        wchar_t* value = nullptr;
        UINT valueSize = 0;
        if(! VerQueryValueW(buffer.data(), reinterpret_cast<LPCWSTR>(query.utf16()),
                            reinterpret_cast<LPVOID*>(&value), &valueSize)
           || valueSize == 0)
        {
            return QString();
        }

        return QString::fromWCharArray(value);
    }
#endif

    ///libcef.dll 的完整版本串（取不到返回空）
    QString cefVersionRaw()
    {
#ifdef Q_OS_WIN
        return fileVersionString(
            QDir(QCoreApplication::applicationDirPath()).filePath(QStringLiteral("libcef.dll")));
#else
        return QString();
#endif
    }

    ///CEF 框架版本：完整版本串中第一个 "+" 之前的部分（如 101.0.18）
    QString cefVersion()
    {
        return cefVersionRaw().section(QLatin1Char('+'), 0, 0);
    }

    ///Chromium 内核版本：完整版本串中 chromium- 之后的部分
    QString chromiumVersion()
    {
        const QString raw = cefVersionRaw();
        const int index = raw.indexOf(QStringLiteral("chromium-"));
        return index < 0 ? QString() : raw.mid(index + 9);
    }

    ///图片扩展名 → MIME；不支持的格式返回空
    QString imageMimeForPath(const QString& path)
    {
        static const QHash<QString, QString> kMimes = {
            {QStringLiteral("png"),  QStringLiteral("image/png")},
            {QStringLiteral("jpg"),  QStringLiteral("image/jpeg")},
            {QStringLiteral("jpeg"), QStringLiteral("image/jpeg")},
            {QStringLiteral("gif"),  QStringLiteral("image/gif")},
            {QStringLiteral("webp"), QStringLiteral("image/webp")},
            {QStringLiteral("bmp"),  QStringLiteral("image/bmp")},
            {QStringLiteral("svg"),  QStringLiteral("image/svg+xml")},
            {QStringLiteral("ico"),  QStringLiteral("image/x-icon")},
        };

        return kMimes.value(QFileInfo(path).suffix().toLower());
    }

    ///读取图片并构造前端预览数据（base64 data 部分）
    bool readImagePayload(const QString& path, QJsonObject* payload, QString& error)
    {
        const QString mime = imageMimeForPath(path);
        if(mime.isEmpty())
        {
            error = QStringLiteral("不支持的图片格式");
            return false;
        }

        const QFileInfo info(path);
        if(info.size() > kMaxImageSize)
        {
            error = QStringLiteral("图片过大（超过 32MB）");
            return false;
        }

        QFile file(path);
        if(! file.open(QIODevice::ReadOnly))
        {
            error = QStringLiteral("无法读取图片：%1").arg(file.errorString());
            return false;
        }

        const QByteArray raw = file.readAll();

        payload->insert(QStringLiteral("path"), info.absoluteFilePath());
        payload->insert(QStringLiteral("image"), true);
        payload->insert(QStringLiteral("mime"), mime);
        payload->insert(QStringLiteral("data"), QString::fromLatin1(raw.toBase64()));
        payload->insert(QStringLiteral("size"), QJsonValue(info.size()));
        payload->insert(QStringLiteral("mtime"), QJsonValue(info.lastModified().toMSecsSinceEpoch()));
        return true;
    }

    ///二进制等不可编辑文件的返回数据：前端只建标签并显示提示
    QJsonObject makeBinaryPayload(const QString& path)
    {
        const QFileInfo info(path);
        QJsonObject payload;
        payload.insert(QStringLiteral("path"), info.absoluteFilePath());
        payload.insert(QStringLiteral("binary"), true);
        payload.insert(QStringLiteral("size"), QJsonValue(info.size()));
        payload.insert(QStringLiteral("mtime"), QJsonValue(info.lastModified().toMSecsSinceEpoch()));
        payload.insert(QStringLiteral("message"), QStringLiteral("不支持编辑二进制文件"));
        return payload;
    }

    ///从 query 参数里解析搜索/替换的匹配选项
    ProjectService::SearchOptions searchOptions(const QVariantMap& param)
    {
        ProjectService::SearchOptions options;

        const QVariantMap map = param.value(QStringLiteral("options")).toMap();
        options.caseSensitive = map.value(QStringLiteral("caseSensitive")).toBool();
        options.wholeWord = map.value(QStringLiteral("wholeWord")).toBool();
        options.regex = map.value(QStringLiteral("regex")).toBool();
        options.include = map.value(QStringLiteral("include")).toString();
        options.exclude = map.value(QStringLiteral("exclude")).toString();
        return options;
    }
}

EditorView::EditorView(QWidget* parent, const QString& initUrl, bool urlToFolder,
                       bool useSoftWare, bool useOpenGLWindow)
    : XHCefView(parent, initUrl, urlToFolder, useSoftWare, useOpenGLWindow)
{
    ///未注册的方法会在消息路由层被直接丢弃，前后端都收不到回调
    registerOnqueryMethod(Proto::Method::AppReady);
    registerOnqueryMethod(Proto::Method::AppInfo);
    registerOnqueryMethod(Proto::Method::FileOpenDialog);
    registerOnqueryMethod(Proto::Method::FileOpenPath);
    registerOnqueryMethod(Proto::Method::FileRead);
    registerOnqueryMethod(Proto::Method::FileReadImage);
    registerOnqueryMethod(Proto::Method::ProjectOpenDialog);
    registerOnqueryMethod(Proto::Method::ProjectInfo);
    registerOnqueryMethod(Proto::Method::ProjectClose);
    registerOnqueryMethod(Proto::Method::ProjectRecentList);
    registerOnqueryMethod(Proto::Method::ProjectRecentOpen);
    registerOnqueryMethod(Proto::Method::ProjectRecentClear);
    registerOnqueryMethod(Proto::Method::DirList);
    registerOnqueryMethod(Proto::Method::FileSave);
    registerOnqueryMethod(Proto::Method::FileSaveAs);
    registerOnqueryMethod(Proto::Method::FileCreate);
    registerOnqueryMethod(Proto::Method::FileRename);
    registerOnqueryMethod(Proto::Method::FileTrash);
    registerOnqueryMethod(Proto::Method::FileCopyInto);
    registerOnqueryMethod(Proto::Method::FileReveal);
    registerOnqueryMethod(Proto::Method::ShellOpenUrl);
    registerOnqueryMethod(Proto::Method::ProjectSearch);
    registerOnqueryMethod(Proto::Method::ProjectFiles);
    registerOnqueryMethod(Proto::Method::ProjectReplace);
    registerOnqueryMethod(Proto::Method::WorkspaceSave);
    registerOnqueryMethod(Proto::Method::EditorDirty);
    registerOnqueryMethod(Proto::Method::EditorActivate);
    registerOnqueryMethod(Proto::Method::EditorCursor);
    registerOnqueryMethod(Proto::Method::EventListen);
    registerOnqueryMethod(Proto::Method::LspMessage);
    registerOnqueryMethod(Proto::Method::LspReloadApi);
    registerOnqueryMethod(Proto::Method::RunStart);
    registerOnqueryMethod(Proto::Method::RunStop);
    registerOnqueryMethod(Proto::Method::RunConfigs);

    ///LSP 主动通知（诊断等）：切回 GUI 线程走统一事件通道，避免与事件缓存竞争
    m_lua.setNotifier([this](const QJsonObject& message)
    {
        const QString json = toCompactJson(message);
        QMetaObject::invokeMethod(this, [this, json]()
        {
            QJsonObject data;
            data.insert(QStringLiteral("json"), json);
            pushEvent(Proto::Event::LspNotification, data);
        }, Qt::QueuedConnection);
    });

    ///工程目录变化 -> 通知前端刷新对应节点
    connect(&m_project, &ProjectService::dirChanged, this, [this](const QString& relPath)
    {
        QJsonObject payload;
        payload.insert(QStringLiteral("relPath"), relPath);
        pushEvent(Proto::Event::DirChanged, payload);
    });

    ///已打开文件被外部修改（或被删除）-> 通知前端决定是否重载
    connect(&m_project, &ProjectService::fileChanged, this, [this](const QString& absPath)
    {
        const QFileInfo info(absPath);
        QJsonObject payload;
        payload.insert(QStringLiteral("path"), QDir::fromNativeSeparators(absPath));
        payload.insert(QStringLiteral("mtime"),
                       info.exists()
                           ? QJsonValue(static_cast<double>(
                                 info.lastModified().toMSecsSinceEpoch()))
                           : QJsonValue(0));
        pushEvent(Proto::Event::FileExternalChanged, payload);
    });

    ///运行事件：开始 / 输出 / 结束都走统一事件通道
    connect(&m_run, &RunService::started, this,
            [this](const QString& path, const QString& interpreter, const QString& cwd)
    {
        QJsonObject payload;
        payload.insert(QStringLiteral("path"), QDir::fromNativeSeparators(path));
        payload.insert(QStringLiteral("interpreter"), interpreter);
        payload.insert(QStringLiteral("cwd"), QDir::fromNativeSeparators(cwd));
        pushEvent(Proto::Event::RunStarted, payload);
    });

    connect(&m_run, &RunService::output, this,
            [this](const QString& stream, const QString& text)
    {
        QJsonObject payload;
        payload.insert(QStringLiteral("stream"), stream);
        payload.insert(QStringLiteral("text"), text);
        pushEvent(Proto::Event::RunOutput, payload);
    });

    connect(&m_run, &RunService::finished, this,
            [this](int code, bool crashed, qint64 durationMs)
    {
        QJsonObject payload;
        payload.insert(QStringLiteral("code"), code);
        payload.insert(QStringLiteral("crashed"), crashed);
        payload.insert(QStringLiteral("durationMs"), QJsonValue(static_cast<double>(durationMs)));
        pushEvent(Proto::Event::RunFinished, payload);
    });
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

///外部文件拖入：强制按“复制”动作处理
///避免按住 Shift 时源程序按“移动”执行，误把文件从原位置搬走
namespace
{
void forceCopyAction(QDropEvent* event)
{
    if(! event || ! event->mimeData() || ! event->mimeData()->hasUrls())
    {
        return;
    }

    event->setDropAction(Qt::CopyAction);
    event->accept();
}
}

///外部文件拖入：在 CEF 转发拖拽事件前把绝对路径写入页面
///（页面 drop 时据此打开文件或复制到工程目录）
void EditorView::dragEnterEvent(QDragEnterEvent* event)
{
    const QString script = externalDragPathsScript(event->mimeData());
    if(! script.isEmpty())
    {
        executeJavaScript(script);
    }

    XHCefView::dragEnterEvent(event);
    forceCopyAction(event);
}

void EditorView::dragLeaveEvent(QDragLeaveEvent* event)
{
    ///离开视图时清空路径与落点高亮，避免残留状态影响后续内部拖拽
    executeJavaScript(QStringLiteral(
        "window.__monacoeditExternalDragReset && window.__monacoeditExternalDragReset();"));

    XHCefView::dragLeaveEvent(event);
}

void EditorView::dropEvent(QDropEvent* event)
{
    ///拖入路径已在 dragEnter 注入；此处仅转发，由页面按落点处理
    XHCefView::dropEvent(event);
    forceCopyAction(event);
}

bool EditorView::readIntoState(const QString& path, FileData* out, QString& error,
                               bool force)
{
    if(! FileService::read(path, out, error, force))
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
    ///图片走只读预览事件，不进入文本编辑流程
    if(! imageMimeForPath(path).isEmpty())
    {
        QJsonObject payload;
        QString imageError;
        if(! readImagePayload(path, &payload, imageError))
        {
            if(error)
            {
                *error = imageError;
            }
            return false;
        }

        m_path = QFileInfo(path).absoluteFilePath();
        m_dirty = false;
        emit documentStateChanged(m_path, false);
        pushEvent(Proto::Event::FileOpened, payload);
        return true;
    }

    ///二进制文件同样开标签，只回传提示数据，不进入文本编辑流程
    if(FileService::isBinaryFile(path))
    {
        m_path = QFileInfo(path).absoluteFilePath();
        m_dirty = false;
        emit documentStateChanged(m_path, false);
        pushEvent(Proto::Event::FileOpened, makeBinaryPayload(path));
        return true;
    }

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

void EditorView::appendLogLine(const QString& level, const QString& time, const QString& text)
{
    QJsonObject payload;
    payload.insert(QStringLiteral("level"), level);
    payload.insert(QStringLiteral("time"), time);
    payload.insert(QStringLiteral("text"), text);
    pushEvent(Proto::Event::LogAppend, payload);
}

bool EditorView::openProjectPath(const QString& root, QString& error)
{
    ///切换工程前先结束正在运行的脚本，避免工作目录悬空
    m_run.stop();

    if(! m_project.open(root, error))
    {
        return false;
    }

    emit projectOpened(m_project.root());
    pushEvent(Proto::Event::ProjectOpened, m_project.describe());
    rememberProject(m_project.root());
    m_lua.openProject(m_project.root());
    return true;
}

void EditorView::closeProject()
{
    m_run.stop();

    if(! m_project.isOpen())
    {
        return;
    }

    m_project.close();
    m_lua.closeProject();

    ///主动关闭后，下次启动不再自动恢复该工程
    QSettings settings(QSettings::IniFormat, QSettings::UserScope,
                       QStringLiteral("monacoedit"), QStringLiteral("monacoedit"));
    settings.remove(QStringLiteral("lastProject"));

    emit projectClosed();
    pushEvent(Proto::Event::ProjectClosed, QJsonObject());
}

void EditorView::restoreLastProject()
{
    QSettings settings(QSettings::IniFormat, QSettings::UserScope,
                       QStringLiteral("monacoedit"), QStringLiteral("monacoedit"));
    const QString last = settings.value(QStringLiteral("lastProject")).toString();

    ///目录被删或移动时不打扰用户，保持空白状态
    if(last.isEmpty() || ! QFileInfo(last).isDir())
    {
        return;
    }

    QString error;
    if(! openProjectPath(last, error))
    {
        qWarning() << "恢复上次工程失败:" << last << error;
    }
}

QStringList EditorView::recentProjects() const
{
    QSettings settings(QSettings::IniFormat, QSettings::UserScope,
                       QStringLiteral("monacoedit"), QStringLiteral("monacoedit"));
    return settings.value(QStringLiteral("recentProjects")).toStringList();
}

void EditorView::forgetProject(const QString& root)
{
    QSettings settings(QSettings::IniFormat, QSettings::UserScope,
                       QStringLiteral("monacoedit"), QStringLiteral("monacoedit"));
    QStringList recent = settings.value(QStringLiteral("recentProjects")).toStringList();
    recent.removeAll(root);
    settings.setValue(QStringLiteral("recentProjects"), recent);

    if(settings.value(QStringLiteral("lastProject")).toString() == root)
    {
        settings.remove(QStringLiteral("lastProject"));
    }
}

void EditorView::clearRecentProjects()
{
    QSettings settings(QSettings::IniFormat, QSettings::UserScope,
                       QStringLiteral("monacoedit"), QStringLiteral("monacoedit"));
    settings.remove(QStringLiteral("recentProjects"));
    settings.remove(QStringLiteral("lastProject"));
}

void EditorView::rememberProject(const QString& root)
{
    const QString canonical = QDir(root).canonicalPath();
    if(canonical.isEmpty())
    {
        return;
    }

    QSettings settings(QSettings::IniFormat, QSettings::UserScope,
                       QStringLiteral("monacoedit"), QStringLiteral("monacoedit"));
    QStringList recent = settings.value(QStringLiteral("recentProjects")).toStringList();
    recent.removeAll(canonical);
    recent.prepend(canonical);
    while(recent.size() > kMaxRecentProjects)
    {
        recent.removeLast();
    }

    settings.setValue(QStringLiteral("recentProjects"), recent);
    settings.setValue(QStringLiteral("lastProject"), canonical);
}

void EditorView::openProjectDialog()
{
    const QString root = QFileDialog::getExistingDirectory(
        this, QStringLiteral("打开工程目录"));

    if(root.isEmpty())
    {
        return;
    }

    QString error;
    if(! openProjectPath(root, error))
    {
        QMessageBox::warning(this, QStringLiteral("打开工程失败"), error);
    }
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
    else if(queryName == Proto::Method::AppInfo)
    {
        handleAppInfo(queryId, persistent);
    }
    else if(queryName == Proto::Method::FileOpenDialog)
    {
        handleOpenDialog(queryId, persistent);
    }
    else if(queryName == Proto::Method::FileOpenPath)
    {
        handleOpenPath(queryId, persistent, param);
    }
    else if(queryName == Proto::Method::FileRead)
    {
        handleFileRead(queryId, persistent, param);
    }
    else if(queryName == Proto::Method::FileReadImage)
    {
        handleReadImage(queryId, persistent, param);
    }
    else if(queryName == Proto::Method::ProjectOpenDialog)
    {
        handleProjectOpenDialog(queryId, persistent);
    }
    else if(queryName == Proto::Method::ProjectInfo)
    {
        handleProjectInfo(queryId, persistent);
    }
    else if(queryName == Proto::Method::ProjectClose)
    {
        handleProjectClose(queryId, persistent);
    }
    else if(queryName == Proto::Method::ProjectRecentList)
    {
        handleRecentList(queryId, persistent);
    }
    else if(queryName == Proto::Method::ProjectRecentOpen)
    {
        handleRecentOpen(queryId, persistent, param);
    }
    else if(queryName == Proto::Method::ProjectRecentClear)
    {
        handleRecentClear(queryId, persistent);
    }
    else if(queryName == Proto::Method::DirList)
    {
        handleDirList(queryId, persistent, param);
    }
    else if(queryName == Proto::Method::FileSave)
    {
        handleSave(queryId, persistent, param);
    }
    else if(queryName == Proto::Method::FileSaveAs)
    {
        handleSaveAs(queryId, persistent, param);
    }
    else if(queryName == Proto::Method::FileCreate)
    {
        handleFileCreate(queryId, persistent, param);
    }
    else if(queryName == Proto::Method::FileRename)
    {
        handleFileRename(queryId, persistent, param);
    }
    else if(queryName == Proto::Method::FileTrash)
    {
        handleFileTrash(queryId, persistent, param);
    }
    else if(queryName == Proto::Method::FileCopyInto)
    {
        handleFileCopyInto(queryId, persistent, param);
    }
    else if(queryName == Proto::Method::FileReveal)
    {
        handleFileReveal(queryId, persistent, param);
    }
    else if(queryName == Proto::Method::ShellOpenUrl)
    {
        handleOpenUrl(queryId, persistent, param);
    }
    else if(queryName == Proto::Method::ProjectSearch)
    {
        handleProjectSearch(queryId, persistent, param);
    }
    else if(queryName == Proto::Method::ProjectFiles)
    {
        handleProjectFiles(queryId, persistent, param);
    }
    else if(queryName == Proto::Method::ProjectReplace)
    {
        handleProjectReplace(queryId, persistent, param);
    }
    else if(queryName == Proto::Method::WorkspaceSave)
    {
        handleWorkspaceSave(queryId, persistent, param);
    }
    else if(queryName == Proto::Method::EditorDirty)
    {
        handleDirty(queryId, persistent, param);
    }
    else if(queryName == Proto::Method::EditorActivate)
    {
        handleActivate(queryId, persistent, param);
    }
    else if(queryName == Proto::Method::EditorCursor)
    {
        handleCursor(queryId, persistent, param);
    }
    else if(queryName == Proto::Method::EventListen)
    {
        handleEventListen(queryId, persistent);
    }
    else if(queryName == Proto::Method::LspMessage)
    {
        handleLspMessage(queryId, persistent, param);
    }
    else if(queryName == Proto::Method::LspReloadApi)
    {
        handleLspReloadApi(queryId, persistent);
    }
    else if(queryName == Proto::Method::RunStart)
    {
        handleRunStart(queryId, persistent, param);
    }
    else if(queryName == Proto::Method::RunStop)
    {
        handleRunStop(queryId, persistent);
    }
    else if(queryName == Proto::Method::RunConfigs)
    {
        handleRunConfigs(queryId, persistent);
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

///应用与依赖库版本：Qt / CEF / Chromium / CEF 管理器 / 系统
void EditorView::handleAppInfo(qint64 queryId, bool persistent)
{
    QJsonObject result;
    result.insert(QStringLiteral("name"), QCoreApplication::applicationName());
    result.insert(QStringLiteral("version"), QCoreApplication::applicationVersion());
    result.insert(QStringLiteral("qtVersion"), QString::fromLatin1(qVersion()));
    result.insert(QStringLiteral("cefVersion"), cefVersion());
    result.insert(QStringLiteral("chromiumVersion"), chromiumVersion());
    result.insert(QStringLiteral("managerVersion"), xhCefManager->versonString());
    result.insert(QStringLiteral("osVersion"), QSysInfo::prettyProductName());
    replyOk(queryId, persistent, result);
}

void EditorView::handleOpenDialog(qint64 queryId, bool persistent)
{
    QSettings settings(QSettings::IniFormat, QSettings::UserScope,
                       QStringLiteral("monacoedit"), QStringLiteral("monacoedit"));

    ///优先回到上次选择文件的位置，失效时退回当前文档目录
    QString startDir = settings.value(QStringLiteral("lastFileDirectory")).toString();
    if(startDir.isEmpty() || ! QFileInfo(startDir).isDir())
    {
        startDir = m_path.isEmpty() ? QString() : QFileInfo(m_path).absolutePath();
    }

    const QString path = QFileDialog::getOpenFileName(
        this, QStringLiteral("打开文件"), startDir,
        QStringLiteral("所有文件 (*.*);;Lua 文件 (*.lua);;文本文件 (*.txt *.md *.json *.js *.ts *.py *.c *.h *.cpp *.hpp)"));

    if(path.isEmpty())
    {
        QJsonObject result;
        result.insert(QStringLiteral("cancel"), true);
        replyOk(queryId, persistent, result);
        return;
    }

    settings.setValue(QStringLiteral("lastFileDirectory"), QFileInfo(path).absolutePath());

    openAbsolutePath(queryId, persistent, path);
}

void EditorView::handleOpenPath(qint64 queryId, bool persistent, const QVariantMap& param)
{
    const QString path = param.value(QStringLiteral("path")).toString();
    const QFileInfo info(path);

    if(path.isEmpty() || ! info.isFile())
    {
        replyFail(queryId, persistent, QStringLiteral("E_NOT_FOUND"),
                  QStringLiteral("文件不存在：%1").arg(path));
        return;
    }

    openAbsolutePath(queryId, persistent, info.absoluteFilePath());
}

///按绝对路径打开文件（文件对话框与最近文件共用），只更新编辑器状态、不修改工程范围
void EditorView::openAbsolutePath(qint64 queryId, bool persistent, const QString& path)
{
    ///图片不按文本读取，直接返回预览数据
    if(! imageMimeForPath(path).isEmpty())
    {
        QJsonObject payload;
        QString error;
        if(! readImagePayload(path, &payload, error))
        {
            replyFail(queryId, persistent, QStringLiteral("E_IMAGE"), error);
            return;
        }

        m_path = QFileInfo(path).absoluteFilePath();
        m_dirty = false;
        emit documentStateChanged(m_path, false);

        replyOk(queryId, persistent, payload);
        return;
    }

    ///二进制文件同样开标签，只回传提示数据
    if(FileService::isBinaryFile(path))
    {
        m_path = QFileInfo(path).absoluteFilePath();
        m_dirty = false;
        emit documentStateChanged(m_path, false);
        replyOk(queryId, persistent, makeBinaryPayload(path));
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

void EditorView::handleProjectOpenDialog(qint64 queryId, bool persistent)
{
    const QString root = QFileDialog::getExistingDirectory(
        this, QStringLiteral("打开工程目录"));

    if(root.isEmpty())
    {
        QJsonObject result;
        result.insert(QStringLiteral("cancel"), true);
        replyOk(queryId, persistent, result);
        return;
    }

    QString error;
    if(! openProjectPath(root, error))
    {
        replyFail(queryId, persistent, QStringLiteral("E_OPEN_PROJECT"), error);
        return;
    }

    replyOk(queryId, persistent, m_project.describe());
}

void EditorView::handleProjectInfo(qint64 queryId, bool persistent)
{
    replyOk(queryId, persistent, m_project.describe());
}

void EditorView::handleProjectClose(qint64 queryId, bool persistent)
{
    if(! m_project.isOpen())
    {
        replyFail(queryId, persistent, QStringLiteral("E_NO_PROJECT"),
                  QStringLiteral("当前没有打开的工程"));
        return;
    }

    ///closeProject 内部会推 project.closed 事件，前端据此清空工程相关状态
    closeProject();
    replyOk(queryId, persistent, QJsonObject());
}

void EditorView::handleRecentList(qint64 queryId, bool persistent)
{
    QJsonArray items;
    for(const QString& root : recentProjects())
    {
        const QFileInfo info(root);
        QJsonObject item;
        item.insert(QStringLiteral("path"), QDir::toNativeSeparators(root));
        item.insert(QStringLiteral("name"), info.fileName());
        ///目录可能已被删除/移动，前端据此置灰
        item.insert(QStringLiteral("exists"), info.isDir());
        items.append(item);
    }

    QJsonObject result;
    result.insert(QStringLiteral("items"), items);
    replyOk(queryId, persistent, result);
}

void EditorView::handleRecentOpen(qint64 queryId, bool persistent, const QVariantMap& param)
{
    const QString root = param.value(QStringLiteral("path")).toString();
    if(root.isEmpty())
    {
        replyFail(queryId, persistent, QStringLiteral("E_PARAM"),
                  QStringLiteral("缺少工程路径"));
        return;
    }

    ///目录已不存在：顺手从最近列表里移除
    if(! QFileInfo(root).isDir())
    {
        forgetProject(root);
        replyFail(queryId, persistent, QStringLiteral("E_NO_DIR"),
                  QStringLiteral("目录不存在：%1").arg(QDir::toNativeSeparators(root)));
        return;
    }

    QString error;
    if(! openProjectPath(root, error))
    {
        replyFail(queryId, persistent, QStringLiteral("E_OPEN_PROJECT"), error);
        return;
    }

    replyOk(queryId, persistent, m_project.describe());
}

void EditorView::handleRecentClear(qint64 queryId, bool persistent)
{
    clearRecentProjects();
    replyOk(queryId, persistent, QJsonObject());
}

void EditorView::handleDirList(qint64 queryId, bool persistent, const QVariantMap& param)
{
    if(! m_project.isOpen())
    {
        replyFail(queryId, persistent, QStringLiteral("E_NO_PROJECT"),
                  QStringLiteral("尚未打开工程"));
        return;
    }

    QString error;
    const QJsonObject result =
        m_project.listDir(param.value(QStringLiteral("relPath")).toString(), error);

    if(result.isEmpty())
    {
        replyFail(queryId, persistent, QStringLiteral("E_LIST"), error);
        return;
    }

    replyOk(queryId, persistent, result);
}

void EditorView::handleFileRead(qint64 queryId, bool persistent, const QVariantMap& param)
{
    if(! m_project.isOpen())
    {
        replyFail(queryId, persistent, QStringLiteral("E_NO_PROJECT"),
                  QStringLiteral("尚未打开工程"));
        return;
    }

    QString absPath;
    const QString absParam = param.value(QStringLiteral("path")).toString();

    if(! absParam.isEmpty())
    {
        ///外部变更重载：前端传绝对路径，同样必须落在工程内
        if(! m_project.contains(absParam, absPath))
        {
            replyFail(queryId, persistent, QStringLiteral("E_OUT_OF_PROJECT"),
                      QStringLiteral("路径不在工程内"));
            return;
        }
    }
    else if(! m_project.toAbsolute(param.value(QStringLiteral("relPath")).toString(), absPath))
    {
        replyFail(queryId, persistent, QStringLiteral("E_OUT_OF_PROJECT"),
                  QStringLiteral("路径不在工程内"));
        return;
    }

    ///前端「仍然打开」时忽略二进制判定，强制按文本解码
    const bool force = param.value(QStringLiteral("force")).toBool();

    ///二进制文件不读内容：返回标签页提示数据
    if(! force && FileService::isBinaryFile(absPath))
    {
        m_path = QFileInfo(absPath).absoluteFilePath();
        m_dirty = false;
        emit documentStateChanged(m_path, false);
        replyOk(queryId, persistent, makeBinaryPayload(absPath));
        return;
    }

    FileData data;
    QString error;
    if(! readIntoState(absPath, &data, error, force))
    {
        replyFail(queryId, persistent, QStringLiteral("E_OPEN"), error);
        return;
    }

    m_project.watchFile(absPath);

    emit documentStateChanged(m_path, false);

    QJsonObject result;
    result.insert(QStringLiteral("path"), m_path);
    result.insert(QStringLiteral("content"), data.content);
    result.insert(QStringLiteral("encoding"), data.encoding);
    result.insert(QStringLiteral("eol"), data.eol);
    result.insert(QStringLiteral("mtime"), QJsonValue(data.mtime));
    replyOk(queryId, persistent, result);
}

void EditorView::handleReadImage(qint64 queryId, bool persistent, const QVariantMap& param)
{
    QString absPath;
    const QString absParam = param.value(QStringLiteral("path")).toString();

    if(! absParam.isEmpty())
    {
        if(! m_project.contains(absParam, absPath))
        {
            replyFail(queryId, persistent, QStringLiteral("E_OUT_OF_PROJECT"),
                      QStringLiteral("路径不在工程内"));
            return;
        }
    }
    else if(! m_project.toAbsolute(param.value(QStringLiteral("relPath")).toString(), absPath))
    {
        replyFail(queryId, persistent, QStringLiteral("E_OUT_OF_PROJECT"),
                  QStringLiteral("路径不在工程内"));
        return;
    }

    QJsonObject payload;
    QString error;
    if(! readImagePayload(absPath, &payload, error))
    {
        replyFail(queryId, persistent, QStringLiteral("E_IMAGE"), error);
        return;
    }

    m_path = QFileInfo(absPath).absoluteFilePath();
    m_dirty = false;
    emit documentStateChanged(m_path, false);

    replyOk(queryId, persistent, payload);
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

    ///保存后的文件也要监听，外部再改动时才能提示
    m_project.watchFile(m_path);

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

void EditorView::handleFileCreate(qint64 queryId, bool persistent, const QVariantMap& param)
{
    if(! m_project.isOpen())
    {
        replyFail(queryId, persistent, QStringLiteral("E_NO_PROJECT"),
                  QStringLiteral("尚未打开工程"));
        return;
    }

    const QString relDir = param.value(QStringLiteral("relDir")).toString();
    const QString name = param.value(QStringLiteral("name")).toString();
    const bool isDir = param.value(QStringLiteral("isDir")).toBool();

    QString absPath;
    QString error;
    if(! m_project.createEntry(relDir, name, isDir, absPath, error))
    {
        replyFail(queryId, persistent, QStringLiteral("E_CREATE"), error);
        return;
    }

    QJsonObject result;
    result.insert(QStringLiteral("relPath"), m_project.toRelative(absPath));
    result.insert(QStringLiteral("path"), QDir::fromNativeSeparators(absPath));
    result.insert(QStringLiteral("isDir"), isDir);
    replyOk(queryId, persistent, result);
}

void EditorView::handleFileRename(qint64 queryId, bool persistent, const QVariantMap& param)
{
    if(! m_project.isOpen())
    {
        replyFail(queryId, persistent, QStringLiteral("E_NO_PROJECT"),
                  QStringLiteral("尚未打开工程"));
        return;
    }

    const QString relPath = param.value(QStringLiteral("relPath")).toString();
    const QString newName = param.value(QStringLiteral("newName")).toString();

    QString oldPath;
    if(! m_project.toAbsolute(relPath, oldPath))
    {
        replyFail(queryId, persistent, QStringLiteral("E_OUT_OF_PROJECT"),
                  QStringLiteral("路径不在工程内"));
        return;
    }

    QString absPath;
    QString error;
    if(! m_project.renameEntry(relPath, newName, absPath, error))
    {
        replyFail(queryId, persistent, QStringLiteral("E_RENAME"), error);
        return;
    }

    QJsonObject result;
    result.insert(QStringLiteral("oldPath"), QDir::fromNativeSeparators(oldPath));
    result.insert(QStringLiteral("path"), QDir::fromNativeSeparators(absPath));
    result.insert(QStringLiteral("relPath"), m_project.toRelative(absPath));
    result.insert(QStringLiteral("oldRelPath"), relPath);
    replyOk(queryId, persistent, result);
}

void EditorView::handleFileTrash(qint64 queryId, bool persistent, const QVariantMap& param)
{
    if(! m_project.isOpen())
    {
        replyFail(queryId, persistent, QStringLiteral("E_NO_PROJECT"),
                  QStringLiteral("尚未打开工程"));
        return;
    }

    const QString relPath = param.value(QStringLiteral("relPath")).toString();
    ///permanent 为 true 表示完全删除（不放入回收站）
    const bool permanent = param.value(QStringLiteral("permanent")).toBool();

    QString absPath;
    QString error;
    if(! m_project.trashEntry(relPath, permanent, absPath, error))
    {
        replyFail(queryId, persistent, QStringLiteral("E_TRASH"), error);
        return;
    }

    QJsonObject result;
    result.insert(QStringLiteral("relPath"), relPath);
    result.insert(QStringLiteral("path"), QDir::fromNativeSeparators(absPath));
    replyOk(queryId, persistent, result);
}

void EditorView::handleFileCopyInto(qint64 queryId, bool persistent, const QVariantMap& param)
{
    if(! m_project.isOpen())
    {
        replyFail(queryId, persistent, QStringLiteral("E_NO_PROJECT"),
                  QStringLiteral("尚未打开工程"));
        return;
    }

    const QString relDir = param.value(QStringLiteral("dirRelPath")).toString();

    QStringList sources;
    for(const QVariant& item : param.value(QStringLiteral("paths")).toList())
    {
        const QString path = item.toString();
        if(! path.isEmpty())
        {
            sources.append(path);
        }
    }

    if(sources.isEmpty())
    {
        replyFail(queryId, persistent, QStringLiteral("E_PARAM"),
                  QStringLiteral("没有可复制的文件"));
        return;
    }

    QJsonArray entries;
    QJsonArray failures;
    QString error;
    const bool overwrite = param.value(QStringLiteral("overwrite")).toBool();
    if(! m_project.copyInto(relDir, sources, overwrite, entries, failures, error))
    {
        replyFail(queryId, persistent, QStringLiteral("E_COPY"), error);
        return;
    }

    QJsonObject result;
    result.insert(QStringLiteral("entries"), entries);
    result.insert(QStringLiteral("failures"), failures);
    replyOk(queryId, persistent, result);
}

void EditorView::handleFileReveal(qint64 queryId, bool persistent, const QVariantMap& param)
{
    if(! m_project.isOpen())
    {
        replyFail(queryId, persistent, QStringLiteral("E_NO_PROJECT"),
                  QStringLiteral("尚未打开工程"));
        return;
    }

    QString absPath;
    if(! m_project.toAbsolute(param.value(QStringLiteral("relPath")).toString(), absPath))
    {
        replyFail(queryId, persistent, QStringLiteral("E_OUT_OF_PROJECT"),
                  QStringLiteral("路径不在工程内"));
        return;
    }

#ifdef Q_OS_WIN
    const bool ok = QProcess::startDetached(
        QStringLiteral("explorer.exe"),
        {QStringLiteral("/select,"), QDir::toNativeSeparators(absPath)});
#else
    const bool ok = QProcess::startDetached(QStringLiteral("xdg-open"),
                                            {QFileInfo(absPath).absolutePath()});
#endif

    if(! ok)
    {
        replyFail(queryId, persistent, QStringLiteral("E_REVEAL"),
                  QStringLiteral("无法打开资源管理器"));
        return;
    }

    replyOk(queryId, persistent, QJsonObject());
}

void EditorView::handleOpenUrl(qint64 queryId, bool persistent, const QVariantMap& param)
{
    const QUrl url(param.value(QStringLiteral("url")).toString());
    const QString scheme = url.scheme().toLower();

    if(! url.isValid()
        || (scheme != QStringLiteral("http")
            && scheme != QStringLiteral("https")
            && scheme != QStringLiteral("mailto")))
    {
        replyFail(queryId, persistent, QStringLiteral("E_URL"),
                  QStringLiteral("不支持的链接：%1").arg(url.toString()));
        return;
    }

    if(! QDesktopServices::openUrl(url))
    {
        replyFail(queryId, persistent, QStringLiteral("E_OPEN_URL"),
                  QStringLiteral("无法用系统浏览器打开链接"));
        return;
    }

    replyOk(queryId, persistent, QJsonObject());
}

void EditorView::handleProjectSearch(qint64 queryId, bool persistent, const QVariantMap& param)
{
    if(! m_project.isOpen())
    {
        replyFail(queryId, persistent, QStringLiteral("E_NO_PROJECT"),
                  QStringLiteral("尚未打开工程"));
        return;
    }

    const QString query = param.value(QStringLiteral("query")).toString();
    const QString mode = param.value(QStringLiteral("mode"), QStringLiteral("content")).toString();
    const int maxResults = param.value(QStringLiteral("maxResults"), 400).toInt();

    QString error;
    const QJsonObject result = m_project.search(query, mode, searchOptions(param), maxResults, error);

    if(result.isEmpty())
    {
        replyFail(queryId, persistent, QStringLiteral("E_SEARCH"), error);
        return;
    }

    replyOk(queryId, persistent, result);
}

void EditorView::handleProjectFiles(qint64 queryId, bool persistent, const QVariantMap& param)
{
    if(! m_project.isOpen())
    {
        replyFail(queryId, persistent, QStringLiteral("E_NO_PROJECT"),
                  QStringLiteral("尚未打开工程"));
        return;
    }

    const int maxCount = param.value(QStringLiteral("maxCount"), 20000).toInt();
    replyOk(queryId, persistent, m_project.listFiles(maxCount));
}

void EditorView::handleProjectReplace(qint64 queryId, bool persistent, const QVariantMap& param)
{
    if(! m_project.isOpen())
    {
        replyFail(queryId, persistent, QStringLiteral("E_NO_PROJECT"),
                  QStringLiteral("尚未打开工程"));
        return;
    }

    const QString query = param.value(QStringLiteral("query")).toString();
    const QString replacement = param.value(QStringLiteral("replacement")).toString();
    const QString relPath = param.value(QStringLiteral("relPath")).toString();
    const int line = param.value(QStringLiteral("line"), 0).toInt();
    const int column = param.value(QStringLiteral("column"), 0).toInt();

    ///前端已打开文档的快照：这些文件只回传替换结果，不写盘
    QHash<QString, QString> openFiles;
    const QVariantList openList = param.value(QStringLiteral("openFiles")).toList();
    for(const QVariant& value : openList)
    {
        const QVariantMap file = value.toMap();
        const QString path = file.value(QStringLiteral("path")).toString();
        if(path.isEmpty())
        {
            continue;
        }

        openFiles.insert(QDir::fromNativeSeparators(path),
                         file.value(QStringLiteral("content")).toString());
    }

    QString error;
    const QJsonObject result = m_project.replace(query, replacement, searchOptions(param),
                                                 relPath, line, column, openFiles, error);

    if(result.isEmpty())
    {
        replyFail(queryId, persistent, QStringLiteral("E_REPLACE"), error);
        return;
    }

    ///磁盘内容已变化，通知前端刷新已打开的标签；带 content 的是未落盘的内存修改，跳过
    const QJsonArray changed = result.value(QStringLiteral("files")).toArray();
    for(const QJsonValue& value : changed)
    {
        const QJsonObject entry = value.toObject();
        if(entry.contains(QStringLiteral("content")))
        {
            continue;
        }

        const QString rel = entry.value(QStringLiteral("relPath")).toString();
        QString absPath;
        if(rel.isEmpty() || ! m_project.toAbsolute(rel, absPath))
        {
            continue;
        }

        const QFileInfo info(absPath);
        QJsonObject payload;
        payload.insert(QStringLiteral("path"), QDir::fromNativeSeparators(absPath));
        payload.insert(QStringLiteral("mtime"),
                       info.exists()
                           ? QJsonValue(static_cast<double>(
                                 info.lastModified().toMSecsSinceEpoch()))
                           : QJsonValue(0));
        pushEvent(Proto::Event::FileExternalChanged, payload);
    }

    replyOk(queryId, persistent, result);
}

void EditorView::handleWorkspaceSave(qint64 queryId, bool persistent, const QVariantMap& param)
{
    if(! m_project.isOpen())
    {
        replyFail(queryId, persistent, QStringLiteral("E_NO_PROJECT"),
                  QStringLiteral("尚未打开工程"));
        return;
    }

    ///先读取现有配置，保留用户手写字段；只覆盖前端管理的状态
    QJsonObject state = m_project.loadWorkspace();
    const QJsonObject input = QJsonObject::fromVariantMap(param);

    ///路径统一换算成工程内相对路径，工程整体搬迁后仍能恢复
    ///单个标签：绝对路径转相对路径，不在工程内的丢弃（返回空对象）
    const auto convertTab = [this](const QJsonObject& inputTab) -> QJsonObject
    {
        QJsonObject tab = inputTab;
        QString absPath;
        if(! m_project.contains(tab.value(QStringLiteral("path")).toString(), absPath))
        {
            return QJsonObject();
        }

        const QString relPath = m_project.toRelative(absPath);
        if(relPath.isEmpty())
        {
            return QJsonObject();
        }

        tab.remove(QStringLiteral("path"));
        tab.insert(QStringLiteral("relPath"), relPath);
        return tab;
    };

    ///活动文件路径同样换算；无法换算时返回空串
    const auto convertActive = [this](const QString& active) -> QString
    {
        if(active.isEmpty())
        {
            return QString();
        }

        QString absActive;
        if(! m_project.contains(active, absActive))
        {
            return QString();
        }

        return m_project.toRelative(absActive);
    };

    QJsonArray tabs;
    const QJsonArray inputTabs = input.value(QStringLiteral("tabs")).toArray();
    for(const QJsonValue& value : inputTabs)
    {
        if(! value.isObject())
        {
            continue;
        }

        const QJsonObject tab = convertTab(value.toObject());
        if(! tab.isEmpty())
        {
            tabs.append(tab);
        }
    }

    state.insert(QStringLiteral("tabs"), tabs);
    state.insert(QStringLiteral("version"), 1);

    const QString active = convertActive(input.value(QStringLiteral("active")).toString());
    if(active.isEmpty())
    {
        state.remove(QStringLiteral("active"));
    }
    else
    {
        state.insert(QStringLiteral("active"), active);
    }

    ///分屏编辑组：每组独立保存相对路径标签与活动文件
    if(input.contains(QStringLiteral("groups")))
    {
        QJsonArray groups;
        const QJsonArray inputGroups = input.value(QStringLiteral("groups")).toArray();
        for(const QJsonValue& value : inputGroups)
        {
            if(! value.isObject())
            {
                continue;
            }

            const QJsonObject inputGroup = value.toObject();
            QJsonArray groupTabs;
            for(const QJsonValue& tabValue : inputGroup.value(QStringLiteral("tabs")).toArray())
            {
                if(! tabValue.isObject())
                {
                    continue;
                }

                const QJsonObject tab = convertTab(tabValue.toObject());
                if(! tab.isEmpty())
                {
                    groupTabs.append(tab);
                }
            }

            QJsonObject group;
            group.insert(QStringLiteral("tabs"), groupTabs);
            group.insert(QStringLiteral("active"),
                         convertActive(inputGroup.value(QStringLiteral("active")).toString()));
            groups.append(group);
        }

        state.insert(QStringLiteral("groups"), groups);
    }
    else
    {
        state.remove(QStringLiteral("groups"));
    }

    ///拆分方向与活动组序号：方向非法时视为未拆分
    const QString layout = input.value(QStringLiteral("layout")).toString();
    if(layout == QStringLiteral("left") || layout == QStringLiteral("right")
        || layout == QStringLiteral("up") || layout == QStringLiteral("down"))
    {
        state.insert(QStringLiteral("layout"), layout);
    }
    else
    {
        state.remove(QStringLiteral("layout"));
    }

    ///嵌套布局树：前端按原样保存，恢复时据此重建任意层级的拆分与比例
    const QJsonValue layoutTree = input.value(QStringLiteral("layoutTree"));
    if(layoutTree.isObject())
    {
        state.insert(QStringLiteral("layoutTree"), layoutTree);
    }
    else
    {
        state.remove(QStringLiteral("layoutTree"));
    }

    if(input.contains(QStringLiteral("activeGroup")))
    {
        state.insert(QStringLiteral("activeGroup"), input.value(QStringLiteral("activeGroup")).toInt());
    }
    else
    {
        state.remove(QStringLiteral("activeGroup"));
    }

    if(input.contains(QStringLiteral("sidebar")))
    {
        state.insert(QStringLiteral("sidebar"), input.value(QStringLiteral("sidebar")));
    }

    QString error;
    if(! m_project.saveWorkspace(state, error))
    {
        replyFail(queryId, persistent, QStringLiteral("E_WORKSPACE"), error);
        return;
    }

    replyOk(queryId, persistent, QJsonObject());
}

void EditorView::handleActivate(qint64 queryId, bool persistent, const QVariantMap& param)
{
    m_path = param.value(QStringLiteral("path")).toString();

    if(param.contains(QStringLiteral("encoding")))
    {
        m_encoding = param.value(QStringLiteral("encoding")).toString();
    }

    if(param.contains(QStringLiteral("eol")))
    {
        m_eol = param.value(QStringLiteral("eol")).toString();
    }

    m_dirty = param.value(QStringLiteral("dirty")).toBool();
    emit documentStateChanged(m_path, m_dirty);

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

void EditorView::handleLspMessage(qint64 queryId, bool persistent, const QVariantMap& param)
{
    const QString json = param.value(QStringLiteral("json")).toString();
    const QJsonObject response = m_lua.handleMessage(json);

    if(response.isEmpty())
    {
        ///通知类报文没有响应，只确认已接收
        QJsonObject result;
        result.insert(QStringLiteral("accepted"), true);
        replyOk(queryId, persistent, result);
        return;
    }

    QJsonObject result;
    result.insert(QStringLiteral("json"), toCompactJson(response));
    replyOk(queryId, persistent, result);
}

void EditorView::handleLspReloadApi(qint64 queryId, bool persistent)
{
    m_lua.reloadApi();

    QJsonObject result;
    result.insert(QStringLiteral("reloaded"), true);
    replyOk(queryId, persistent, result);
}

void EditorView::handleRunStart(qint64 queryId, bool persistent, const QVariantMap& param)
{
    const QString path = param.value(QStringLiteral("path")).toString();
    if(path.isEmpty())
    {
        replyFail(queryId, persistent, QStringLiteral("E_NO_FILE"),
                  QStringLiteral("缺少文件路径"));
        return;
    }

    const QString projectRoot = m_project.isOpen() ? m_project.root() : QString();
    const QString name = param.value(QStringLiteral("name")).toString();

    ///按扩展名确定语言，缺少 launch.json 配置时用于兜底查找解释器
    const QString language = QFileInfo(path).suffix().toLower();
    if(language.isEmpty())
    {
        replyFail(queryId, persistent, QStringLiteral("E_UNSUPPORTED"),
                  QStringLiteral("无法根据扩展名确定运行方式"));
        return;
    }

    QString interpreter;
    RunService::StartError errorCode = RunService::StartError::None;
    QString error;

    if(! m_run.start(path, projectRoot, language, name, &interpreter, &errorCode, error))
    {
        QString code = QStringLiteral("E_FAIL");
        if(errorCode == RunService::StartError::NoFile)
        {
            code = QStringLiteral("E_NO_FILE");
        }
        else if(errorCode == RunService::StartError::NoInterpreter)
        {
            code = QStringLiteral("E_NO_INTERPRETER");
        }
        else if(errorCode == RunService::StartError::NoConfig)
        {
            code = QStringLiteral("E_NO_CONFIG");
        }

        replyFail(queryId, persistent, code, error);
        return;
    }

    QJsonObject result;
    result.insert(QStringLiteral("started"), true);
    result.insert(QStringLiteral("interpreter"), interpreter);
    replyOk(queryId, persistent, result);
}

void EditorView::handleRunConfigs(qint64 queryId, bool persistent)
{
    const QString projectRoot = m_project.isOpen() ? m_project.root() : QString();

    bool exists = false;
    QString error;
    const QJsonArray configs = m_run.configs(projectRoot, &exists, error);

    if(! error.isEmpty())
    {
        replyFail(queryId, persistent, QStringLiteral("E_FAIL"), error);
        return;
    }

    QJsonObject result;
    result.insert(QStringLiteral("exists"), exists);
    result.insert(QStringLiteral("configs"), configs);

    if(! projectRoot.isEmpty())
    {
        result.insert(QStringLiteral("path"),
                      QDir::fromNativeSeparators(QDir(projectRoot).filePath(QStringLiteral("launch.json"))));
    }

    replyOk(queryId, persistent, result);
}

void EditorView::handleRunStop(qint64 queryId, bool persistent)
{
    const bool wasRunning = m_run.isRunning();
    m_run.stop();

    QJsonObject result;
    result.insert(QStringLiteral("stopped"), wasRunning);
    replyOk(queryId, persistent, result);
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
