#include "mainwindow.h"
#include "consoleview.h"
#include "protocol.h"

#include <xhcefmanager.h>

#include <QApplication>
#include <QDebug>
#include <QDir>
#include <QIcon>
#include <QMessageBox>

int main(int argc, char* argv[])
{
    ///尽早接管日志，CEF 初始化阶段（含失败原因）的输出也能进入程序输出视图
    ConsoleView::installMessageHandler();

    ///开启 Qt 高 DPI 缩放，必须在 QApplication 构造前设置；
    ///进程 DPI 感知由 Qt 在构造时设置，CEF 初始化时继承，页面按真实缩放比渲染
    QCoreApplication::setAttribute(Qt::AA_EnableHighDpiScaling, true);
    QCoreApplication::setAttribute(Qt::AA_UseHighDpiPixmaps, true);

    ///cef 要先构建（与进程同生命周期），初始化失败或处于子进程时直接退出
    XHCefManager cefManager;

    QApplication app(argc, argv);
    QCoreApplication::setApplicationName(QStringLiteral("monacoedit"));
    QCoreApplication::setApplicationVersion(QStringLiteral("0.1.0"));
    ///窗口/任务栏图标，图标文件编译进资源（resources.qrc）
    app.setWindowIcon(QIcon(QStringLiteral(":/icon.ico")));

    ///资源映射使用的目录是相对路径，先固定工作目录到 exe 所在目录
    QDir::setCurrent(QCoreApplication::applicationDirPath());

    const QString appDir = QCoreApplication::applicationDirPath();

    ///CEF 运行时（libcef.dll / *.pak / locales / 子进程）与 exe 同目录
    cefManager.setCefAppWorkDir(appDir);
    cefManager.setCefChildProcessAppPath(appDir + QStringLiteral("/xhcefsubprocess.exe"));

    if(! cefManager.managerProcessInit())
    {
        QMessageBox::critical(nullptr, QStringLiteral("初始化失败"),
                              QStringLiteral("CEF 初始化失败: %1").arg(cefManager.errorString()));
        return 1;
    }

    ///OpenGL 不可用时库内部会自动降级为 CPU 渲染
    cefManager.checkOpenGLInitSuccess();

    if(! cefManager.startLoop())
    {
        QMessageBox::critical(nullptr, QStringLiteral("初始化失败"),
                              QStringLiteral("CEF 事件循环启动失败: %1").arg(cefManager.errorString()));
        return 1;
    }

    ///把 http://editor.local 映射到工作目录下的 web/（vite 构建产物）
    if(! cefManager.registerHostNameToFolder(Proto::LocalHost, Proto::LocalFolder))
    {
        qWarning() << "registerHostNameToFolder failed, 缺少 web 目录:" << Proto::LocalFolder;
    }

    ///CEF 的退出在 MainWindow::closeEvent 中完成（同 xhcefexample）
    MainWindow window;
    window.show();

    qInfo() << "Monaco Lua Editor 启动完成";
    return app.exec();
}
