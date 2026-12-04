#include "consoleview.h"

#include <QCoreApplication>
#include <QFontDatabase>
#include <QMutex>
#include <QMutexLocker>
#include <QPlainTextEdit>
#include <QPointer>
#include <QTime>

namespace {

///输出框，只在 GUI 线程访问
QPointer<QPlainTextEdit> g_output;

///视图创建之前（如 CEF 初始化阶段）的日志先缓存，等视图就绪后再补进去
QMutex g_backlogMutex;
QStringList g_backlog;
const int kBacklogLimit = 2000;
const int kOutputBlockLimit = 5000;

QtMessageHandler g_prevHandler = nullptr;
bool g_handlerInstalled = false;

QString messageLevelName(QtMsgType type)
{
    switch (type)
    {
    case QtDebugMsg:    return QStringLiteral("DEBUG");
    case QtInfoMsg:     return QStringLiteral("INFO");
    case QtWarningMsg:  return QStringLiteral("WARN");
    case QtCriticalMsg: return QStringLiteral("ERROR");
    case QtFatalMsg:    return QStringLiteral("FATAL");
    }

    return QStringLiteral("LOG");
}

QString formatOutputLine(const QString& level, const QString& text)
{
    return QStringLiteral("%1 [%2] %3")
        .arg(QTime::currentTime().toString(QStringLiteral("HH:mm:ss")), level, text);
}

///缓存有上限，避免长时间无界面时无限增长
void appendToBacklog(const QString& line)
{
    QMutexLocker locker(&g_backlogMutex);
    if(g_backlog.size() >= kBacklogLimit)
    {
        g_backlog.removeFirst();
    }
    g_backlog.append(line);
}

///把日志投递到 GUI 线程；输出视图未就绪时先入缓存
void postToOutput(const QString& line)
{
    ///QApplication 尚未创建（CEF 初始化阶段）时无法跨线程投递
    if(! QCoreApplication::instance())
    {
        appendToBacklog(line);
        return;
    }

    QMetaObject::invokeMethod(qApp, [line]()
    {
        if(g_output)
        {
            g_output->appendPlainText(line);
            return;
        }

        appendToBacklog(line);
    }, Qt::QueuedConnection);
}

///转发 Qt 日志（含 CEF 线程的 qDebug/qWarning），同时保留原处理器
void outputMessageHandler(QtMsgType type, const QMessageLogContext& context, const QString& msg)
{
    postToOutput(formatOutputLine(messageLevelName(type), msg));

    if(g_prevHandler)
    {
        g_prevHandler(type, context, msg);
    }
}

} // namespace

ConsoleView::ConsoleView(QWidget* parent)
    : QDockWidget(QStringLiteral("输出"), parent)
{
    setObjectName(QStringLiteral("outputDock"));

    m_output = new QPlainTextEdit(this);
    m_output->setReadOnly(true);
    m_output->setMaximumBlockCount(kOutputBlockLimit);
    m_output->setLineWrapMode(QPlainTextEdit::NoWrap);
    m_output->setTextInteractionFlags(Qt::TextSelectableByMouse | Qt::TextSelectableByKeyboard);
    m_output->setFont(QFontDatabase::systemFont(QFontDatabase::FixedFont));
    setWidget(m_output);

    g_output = m_output;
    appendLine(QStringLiteral("程序输出视图已就绪"));

    ///补回视图创建之前缓存的日志
    QStringList backlog;
    {
        QMutexLocker locker(&g_backlogMutex);
        backlog.swap(g_backlog);
    }
    for(const QString& line : backlog)
    {
        m_output->appendPlainText(line);
    }
}

ConsoleView::~ConsoleView()
{
    ///输出框即将销毁，之后不要再往里写
    g_output = nullptr;

    ///恢复原有日志处理器（g_prevHandler 为空表示恢复 Qt 默认处理器）
    if(g_handlerInstalled)
    {
        qInstallMessageHandler(g_prevHandler);
        g_prevHandler = nullptr;
        g_handlerInstalled = false;
    }
}

void ConsoleView::installMessageHandler()
{
    if(g_handlerInstalled)
    {
        return;
    }

    g_handlerInstalled = true;
    g_prevHandler = qInstallMessageHandler(outputMessageHandler);
}

void ConsoleView::appendLine(const QString& text)
{
    if(! m_output)
    {
        return;
    }

    m_output->appendPlainText(
        QStringLiteral("%1 %2")
            .arg(QTime::currentTime().toString(QStringLiteral("HH:mm:ss")), text));
}

void ConsoleView::appendJavaScriptLog(int level, const QString& message,
                                      const QString& source, int line)
{
    ///level 对应 cef_log_severity_t：0/1 调试、2 信息、3 警告、4 错误、5 致命
    QString levelName = QStringLiteral("JS-DEBUG");
    switch(level)
    {
    case 2:  levelName = QStringLiteral("JS-INFO");  break;
    case 3:  levelName = QStringLiteral("JS-WARN");  break;
    case 4:  levelName = QStringLiteral("JS-ERROR"); break;
    case 5:  levelName = QStringLiteral("JS-FATAL"); break;
    default: break;
    }

    appendLine(QStringLiteral("[%1] %2:%3 %4")
                   .arg(levelName, source).arg(line).arg(message));
}
