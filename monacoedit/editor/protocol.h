#ifndef PROTOCOL_H
#define PROTOCOL_H

#include <QString>

///前端(web)与宿主之间的协议常量
///JS -> C++:  window.cefQuery({ request: JSON.stringify({methodname, params:[{...}]}) })
///C++ -> JS:  XHCefView::queryResponse(queryId, persistent, errorCode, json, error)
namespace Proto
{
    ///前端请求的方法名（必须与 registerOnqueryMethod 一致）
    namespace Method
    {
        inline const QString AppReady        = QStringLiteral("app.ready");
        inline const QString FileOpenDialog  = QStringLiteral("file.openDialog");
        inline const QString FileSave        = QStringLiteral("file.save");
        inline const QString FileSaveAs      = QStringLiteral("file.saveAs");
        inline const QString EditorDirty     = QStringLiteral("editor.dirty");
        inline const QString EditorCursor    = QStringLiteral("editor.cursor");
        inline const QString EventListen     = QStringLiteral("event.listen");
    }

    ///宿主推送给前端的事件类型
    namespace Event
    {
        inline const QString FileOpened      = QStringLiteral("file.opened");
        inline const QString CommandSave     = QStringLiteral("command.save");
        inline const QString CommandSaveAs   = QStringLiteral("command.saveAs");
    }

    ///本地页面入口（注册到 http://editor.local）
    inline const QString LocalUrl = QStringLiteral("http://editor.local/index.html");
    inline const QString LocalHost = QStringLiteral("http://editor.local");
    ///本地前端目录（相对进程工作目录）
    inline const QString LocalFolder = QStringLiteral("web");
}

#endif // PROTOCOL_H
