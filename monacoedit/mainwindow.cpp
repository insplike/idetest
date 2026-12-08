#include "mainwindow.h"

#include "consoleview.h"
#include "editorview.h"
#include "protocol.h"

#include <QAction>
#include <QCloseEvent>
#include <QDir>
#include <QFileDialog>
#include <QFileInfo>
#include <QLabel>
#include <QMenu>
#include <QMenuBar>
#include <QMessageBox>
#include <QSettings>
#include <QStatusBar>

#include <xhcefmanager.h>

MainWindow::MainWindow(QWidget* parent)
    : QMainWindow(parent)
{
    ///程序输出收集器：日志通过事件转发到前端输出面板
    m_console = new ConsoleView(this);

    ///开发期可通过环境变量指向 vite dev server，获得 HMR
    QString url = Proto::LocalUrl;
    bool urlToFolder = true;
    const QString devUrl = qEnvironmentVariable("MONACOEDIT_DEV_URL");
    if(! devUrl.isEmpty())
    {
        url = devUrl;
        urlToFolder = false;
        qInfo() << "使用开发地址:" << devUrl;
    }

    m_view = EditorView::create(this, url, urlToFolder);
    setCentralWidget(m_view);

    createMenus();

    m_pathLabel = new QLabel(this);
    m_encodingLabel = new QLabel(this);
    m_positionLabel = new QLabel(this);
    m_positionLabel->setMinimumWidth(140);
    statusBar()->addWidget(m_pathLabel, 1);
    statusBar()->addPermanentWidget(m_encodingLabel);
    statusBar()->addPermanentWidget(m_positionLabel);

    connect(m_view, &EditorView::documentStateChanged,
            this, [this](const QString& path, bool dirty)
    {
        updateDocumentState(path, dirty);

        if(! dirty && m_closeAfterSave)
        {
            m_closeAfterSave = false;
            close();
        }
    });

    connect(m_view, &EditorView::projectOpened, this, [this](const QString& root)
    {
        m_projectName = QFileInfo(root).fileName();
        m_closeProjectAction->setEnabled(true);
        statusBar()->showMessage(QStringLiteral("已打开工程: %1").arg(root), 5000);
        updateTitle();
    });

    connect(m_view, &EditorView::projectClosed, this, [this]()
    {
        m_projectName.clear();
        m_closeProjectAction->setEnabled(false);
        statusBar()->showMessage(QStringLiteral("已关闭目录"), 5000);
        updateTitle();
    });

    connect(m_view, &EditorView::cursorMoved, this, [this](int line, int column)
    {
        m_positionLabel->setText(QStringLiteral("行 %1, 列 %2").arg(line).arg(column));
    });

    connect(m_view, &XHCefView::loadError, this, [this](const XHCefView::LoadError& error)
    {
        statusBar()->showMessage(QStringLiteral("页面加载失败: %1 (%2)")
                                     .arg(error.errorText).arg(error.failedUrl), 10000);
        qWarning() << "page load error:" << error.errorCode << error.errorText << error.failedUrl;
    });

    connect(m_view, &XHCefView::consoleLog,
            m_console, &ConsoleView::appendJavaScriptLog);

    ///Qt 日志与页面 console -> 前端输出面板
    connect(m_console, &ConsoleView::logLine,
            m_view, &EditorView::appendLogLine);

    ///补发启动阶段（连接前）缓存的日志
    m_console->flushBacklog();

    resize(1200, 800);

    ///启动后自动恢复上次打开的工程（前端未就绪时事件会缓存，就绪后补发）
    m_view->restoreLastProject();

    updateTitle();
}

void MainWindow::createMenus()
{
    QAction* openAction = new QAction(QStringLiteral("打开文件(&O)..."), this);
    openAction->setShortcut(QKeySequence::Open);

    QAction* saveAction = new QAction(QStringLiteral("保存(&S)"), this);
    saveAction->setShortcut(QKeySequence::Save);

    QAction* saveAsAction = new QAction(QStringLiteral("另存为(&A)..."), this);
    saveAsAction->setShortcut(QKeySequence::SaveAs);

    QAction* openProjectAction = new QAction(QStringLiteral("打开文件夹(&F)..."), this);
    openProjectAction->setShortcut(QKeySequence(QStringLiteral("Ctrl+K, Ctrl+O")));

    ///关闭工程：未打开工程时不可用
    m_closeProjectAction = new QAction(QStringLiteral("关闭目录(&C)"), this);
    m_closeProjectAction->setEnabled(false);

    QAction* exitAction = new QAction(QStringLiteral("退出(&X)"), this);
    exitAction->setShortcut(QKeySequence::Quit);

    QMenu* fileMenu = menuBar()->addMenu(QStringLiteral("文件(&F)"));
    fileMenu->addAction(openAction);
    fileMenu->addAction(openProjectAction);
    fileMenu->addAction(m_closeProjectAction);

    ///最近工程：内容在展开时重建，避免启动时读取配置
    m_recentMenu = fileMenu->addMenu(QStringLiteral("最近工程(&R)"));
    connect(m_recentMenu, &QMenu::aboutToShow, this, &MainWindow::rebuildRecentMenu);

    fileMenu->addSeparator();
    fileMenu->addAction(saveAction);
    fileMenu->addAction(saveAsAction);
    fileMenu->addSeparator();
    fileMenu->addAction(exitAction);

    connect(openProjectAction, &QAction::triggered, this, &MainWindow::openProject);
    connect(m_closeProjectAction, &QAction::triggered, m_view, &EditorView::closeProject);
    connect(openAction, &QAction::triggered, this, &MainWindow::openFile);
    connect(saveAction, &QAction::triggered, this, &MainWindow::saveFile);
    connect(saveAsAction, &QAction::triggered, this, &MainWindow::saveFileAs);
    connect(exitAction, &QAction::triggered, this, &QWidget::close);

    ///文件/视图菜单改由前端绘制，这里隐藏原生菜单栏；
    ///把动作挂到窗口上，保证 Ctrl+O / Ctrl+S 等快捷键仍然生效
    addAction(openAction);
    addAction(openProjectAction);
    addAction(saveAction);
    addAction(saveAsAction);
    addAction(exitAction);
    menuBar()->hide();
}

void MainWindow::openProject()
{
    m_view->openProjectDialog();
}

void MainWindow::rebuildRecentMenu()
{
    m_recentMenu->clear();

    const QStringList recent = m_view->recentProjects();
    if(recent.isEmpty())
    {
        QAction* empty = m_recentMenu->addAction(QStringLiteral("(无记录)"));
        empty->setEnabled(false);
        return;
    }

    for(const QString& root : recent)
    {
        QAction* action = m_recentMenu->addAction(
            QStringLiteral("%1  —  %2")
                .arg(QFileInfo(root).fileName(), QDir::toNativeSeparators(root)));
        action->setToolTip(QDir::toNativeSeparators(root));

        connect(action, &QAction::triggered, this, [this, root]()
        {
            openRecentProject(root);
        });
    }

    m_recentMenu->addSeparator();
    QAction* clearAction = m_recentMenu->addAction(QStringLiteral("清除记录"));
    connect(clearAction, &QAction::triggered, this, [this]()
    {
        m_view->clearRecentProjects();
    });
}

void MainWindow::openRecentProject(const QString& root)
{
    ///目录可能已被删除或移动：提示后从列表移除
    if(! QFileInfo(root).isDir())
    {
        QMessageBox::warning(this, QStringLiteral("打开工程失败"),
                             QStringLiteral("目录不存在：\n%1").arg(QDir::toNativeSeparators(root)));
        m_view->forgetProject(root);
        return;
    }

    QString error;
    if(! m_view->openProjectPath(root, error))
    {
        QMessageBox::warning(this, QStringLiteral("打开工程失败"), error);
    }
}

void MainWindow::openFile()
{
    QSettings settings(QSettings::IniFormat, QSettings::UserScope,
                       QStringLiteral("monacoedit"), QStringLiteral("monacoedit"));

    ///优先回到上次选择文件的位置，失效时退回当前文档目录
    QString startDir = settings.value(QStringLiteral("lastFileDirectory")).toString();
    if(startDir.isEmpty() || ! QFileInfo(startDir).isDir())
    {
        startDir = m_view->currentFilePath().isEmpty()
            ? QString()
            : QFileInfo(m_view->currentFilePath()).absolutePath();
    }

    const QString path = QFileDialog::getOpenFileName(
        this, QStringLiteral("打开文件"), startDir,
        QStringLiteral("所有文件 (*.*);;Lua 文件 (*.lua);;文本文件 (*.txt *.md *.json *.js *.ts *.py *.c *.h *.cpp *.hpp)"));

    if(path.isEmpty())
    {
        return;
    }

    settings.setValue(QStringLiteral("lastFileDirectory"), QFileInfo(path).absolutePath());

    QString error;
    if(! m_view->loadFile(path, &error))
    {
        QMessageBox::warning(this, QStringLiteral("打开失败"), error);
    }
}

void MainWindow::saveFile()
{
    ///编辑器内容以前端为准，这里只发命令，由前端回传内容后走 file.save
    m_view->requestSave();
}

void MainWindow::saveFileAs()
{
    m_view->requestSaveAs();
}

void MainWindow::updateDocumentState(const QString& path, bool dirty)
{
    m_pathLabel->setText(path.isEmpty() ? QStringLiteral("未命名") : path);
    m_encodingLabel->setText(QStringLiteral("%1 / %2")
                                 .arg(m_view->encoding(), m_view->eol().toUpper()));
    Q_UNUSED(dirty);
    updateTitle();
}

void MainWindow::updateTitle()
{
    const QString name = m_view->currentFilePath().isEmpty()
                             ? QStringLiteral("未命名")
                             : QFileInfo(m_view->currentFilePath()).fileName();

    const QString project = m_projectName.isEmpty()
                                ? QString()
                                : m_projectName + QStringLiteral(" - ");
    const QString dirtyMark = m_view->isDirty() ? QStringLiteral("* ") : QString();

    setWindowTitle(QStringLiteral("%1%2%3 - Monaco Lua Editor")
                       .arg(project, dirtyMark, name));
}

void MainWindow::closeEvent(QCloseEvent* event)
{
    if(! m_view->isDirty())
    {
        xhCefManager->quit();
        event->accept();
        return;
    }

    const QMessageBox::StandardButton answer = QMessageBox::warning(
        this, QStringLiteral("未保存的修改"),
        QStringLiteral("当前文件有未保存的修改，是否保存？"),
        QMessageBox::Save | QMessageBox::Discard | QMessageBox::Cancel,
        QMessageBox::Save);

    if(answer == QMessageBox::Save)
    {
        ///保存是异步的：等前端回传 editor.dirty(false) 后再真正关闭
        m_closeAfterSave = true;
        saveFile();
        event->ignore();
    }
    else if(answer == QMessageBox::Discard)
    {
        xhCefManager->quit();
        event->accept();
    }
    else
    {
        event->ignore();
    }
}
