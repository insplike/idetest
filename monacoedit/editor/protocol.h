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
        ///应用与依赖库版本（关于对话框使用）
        inline const QString AppInfo         = QStringLiteral("app.info");
        inline const QString FileOpenDialog  = QStringLiteral("file.openDialog");
        ///按绝对路径打开任意文件（最近文件使用，不受工程范围限制）
        inline const QString FileOpenPath    = QStringLiteral("file.openPath");
        ///按工程内相对路径读取文件（M0 文件树使用）
        inline const QString FileRead        = QStringLiteral("file.read");
        ///按工程内相对路径读取图片（base64，供只读预览）
        inline const QString FileReadImage   = QStringLiteral("file.readImage");
        ///弹出目录选择框并把工程根推给前端
        inline const QString ProjectOpenDialog = QStringLiteral("project.openDialog");
        ///最近工程列表（最新在前）
        inline const QString ProjectRecentList = QStringLiteral("project.recentList");
        ///按绝对路径打开最近工程
        inline const QString ProjectRecentOpen = QStringLiteral("project.recentOpen");
        ///清空最近工程记录
        inline const QString ProjectRecentClear = QStringLiteral("project.recentClear");
        ///列出工程内某一层的子项（懒加载）
        inline const QString DirList         = QStringLiteral("dir.list");
        ///查询当前工程信息（前端刷新时恢复文件树）
        inline const QString ProjectInfo     = QStringLiteral("project.info");
        ///关闭当前工程（前端文件树工具栏使用）
        inline const QString ProjectClose    = QStringLiteral("project.close");
        inline const QString FileSave        = QStringLiteral("file.save");
        inline const QString FileSaveAs      = QStringLiteral("file.saveAs");
        ///工程内新建文件或文件夹
        inline const QString FileCreate      = QStringLiteral("file.create");
        ///工程内重命名
        inline const QString FileRename      = QStringLiteral("file.rename");
        ///工程内删除（进回收站）
        inline const QString FileTrash       = QStringLiteral("file.trash");
        ///把外部文件/文件夹复制到工程内指定目录
        inline const QString FileCopyInto    = QStringLiteral("file.copyInto");
        ///在系统资源管理器中定位
        inline const QString FileReveal      = QStringLiteral("file.reveal");
        ///用系统默认浏览器打开外部链接（页面内链接不在 CEF 里跳转）
        inline const QString ShellOpenUrl    = QStringLiteral("shell.openUrl");
        ///全局搜索：mode = name | content
        inline const QString ProjectSearch   = QStringLiteral("project.search");
        ///快速打开：一次返回工程内全部文件的相对路径（前端本地过滤）
        inline const QString ProjectFiles    = QStringLiteral("project.files");
        ///全局替换：relPath 为空时替换整个工程，line > 0 时只替换该行指定列
        inline const QString ProjectReplace  = QStringLiteral("project.replace");
        ///保存工作区状态（.monacoedit.json）
        inline const QString WorkspaceSave   = QStringLiteral("workspace.save");
        inline const QString EditorDirty     = QStringLiteral("editor.dirty");
        inline const QString EditorActivate  = QStringLiteral("editor.activate");
        inline const QString EditorCursor    = QStringLiteral("editor.cursor");
        inline const QString EventListen     = QStringLiteral("event.listen");
        ///LSP 报文通道：params:[{ json:"<JSON-RPC 报文>" }]
        inline const QString LspMessage      = QStringLiteral("lsp.message");
        ///重新扫描语言 API 存根
        inline const QString LspReloadApi    = QStringLiteral("lsp.reloadApi");
        ///运行当前文件：params:[{ path, name }]（name 为 launch.json 中的配置名）
        inline const QString RunStart        = QStringLiteral("run.start");
        ///停止正在运行的进程
        inline const QString RunStop         = QStringLiteral("run.stop");
        ///读取工程根 launch.json 的启动配置列表
        inline const QString RunConfigs      = QStringLiteral("run.configs");
    }

    ///宿主推送给前端的事件类型
    namespace Event
    {
        inline const QString ProjectOpened   = QStringLiteral("project.opened");
        ///工程被关闭（前端清空文件树）
        inline const QString ProjectClosed   = QStringLiteral("project.closed");
        inline const QString FileOpened      = QStringLiteral("file.opened");
        inline const QString CommandSave     = QStringLiteral("command.save");
        inline const QString CommandSaveAs   = QStringLiteral("command.saveAs");
        ///工程内某目录内容发生变化（新建/删除/重命名/外部改动）
        inline const QString DirChanged      = QStringLiteral("dir.changed");
        ///已打开的工程文件被外部修改（含删除）
        inline const QString FileExternalChanged = QStringLiteral("file.externalChanged");
        ///输出面板日志：{ level, time, text }
        inline const QString LogAppend       = QStringLiteral("log.append");
        ///LSP 服务器主动通知：{ json }
        inline const QString LspNotification = QStringLiteral("lsp.notification");
        ///脚本开始运行：{ path, interpreter, cwd }
        inline const QString RunStarted      = QStringLiteral("run.started");
        ///运行输出：{ stream: "stdout" | "stderr", text }
        inline const QString RunOutput       = QStringLiteral("run.output");
        ///运行结束：{ code, crashed, durationMs }
        inline const QString RunFinished     = QStringLiteral("run.finished");
    }

    ///本地页面入口（注册到 http://editor.local）
    inline const QString LocalUrl = QStringLiteral("http://editor.local/index.html");
    inline const QString LocalHost = QStringLiteral("http://editor.local");
    ///本地前端目录（相对进程工作目录）
    inline const QString LocalFolder = QStringLiteral("web");
}

#endif // PROTOCOL_H
