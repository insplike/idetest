#include "mainwindow.h"

#include "consoleview.h"
#include "editorview.h"
#include "protocol.h"

#include <QAction>
#include <QCloseEvent>
#include <QFileDialog>
#include <QFileInfo>
#include <QLabel>
#include <QMenuBar>
#include <QMessageBox>
#include <QStatusBar>

#include <xhcefmanager.h>

MainWindow::MainWindow(QWidget* parent)
    : QMainWindow(parent)
{
    ///程序输出视图：独立 Dock，Qt 日志转发封装在 ConsoleView 内部
    m_console = new ConsoleView(this);
    addDockWidget(Qt::BottomDockWidgetArea, m_console);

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

    resize(1200, 800);
    updateTitle();
}

void MainWindow::createMenus()
{
    QAction* openAction = new QAction(QStringLiteral("打开(&O)..."), this);
    openAction->setShortcut(QKeySequence::Open);

    QAction* saveAction = new QAction(QStringLiteral("保存(&S)"), this);
    saveAction->setShortcut(QKeySequence::Save);

    QAction* saveAsAction = new QAction(QStringLiteral("另存为(&A)..."), this);
    saveAsAction->setShortcut(QKeySequence::SaveAs);

    QAction* exitAction = new QAction(QStringLiteral("退出(&X)"), this);
    exitAction->setShortcut(QKeySequence::Quit);

    QMenu* fileMenu = menuBar()->addMenu(QStringLiteral("文件(&F)"));
    fileMenu->addAction(openAction);
    fileMenu->addSeparator();
    fileMenu->addAction(saveAction);
    fileMenu->addAction(saveAsAction);
    fileMenu->addSeparator();
    fileMenu->addAction(exitAction);

    ///视图菜单：输出面板显隐（勾选项由 QDockWidget 自动维护）
    QMenu* viewMenu = menuBar()->addMenu(QStringLiteral("视图(&V)"));
    viewMenu->addAction(m_console->toggleViewAction());

    connect(openAction, &QAction::triggered, this, &MainWindow::openFile);
    connect(saveAction, &QAction::triggered, this, &MainWindow::saveFile);
    connect(saveAsAction, &QAction::triggered, this, &MainWindow::saveFileAs);
    connect(exitAction, &QAction::triggered, this, &QWidget::close);
}

void MainWindow::openFile()
{
    const QString path = QFileDialog::getOpenFileName(
        this, QStringLiteral("打开 Lua 文件"),
        m_view->currentFilePath().isEmpty()
            ? QString()
            : QFileInfo(m_view->currentFilePath()).absolutePath(),
        QStringLiteral("Lua 文件 (*.lua);;所有文件 (*.*)"));

    if(path.isEmpty())
    {
        return;
    }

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

    setWindowTitle(QStringLiteral("%1%2 - Monaco Lua Editor")
                       .arg(m_view->isDirty() ? QStringLiteral("* ") : QString(), name));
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
