#include "consoleview.h"

#include <QCoreApplication>
#include <QMutex>
#include <QMutexLocker>
#include <QPointer>
#include <QTime>
#include <QVector>

namespace {

///当前输出收集器，只在 GUI 线程访问
QPointer<ConsoleView> g_console;

struct LogRecord
{
    QString level;
    QString time;
    QString text;
};

///收集器创建之前（如 CEF 初始化阶段）的日志先缓存，等创建后补发
QMutex g_backlogMutex;
QVector<LogRecord> g_backlog;
const int kBacklogLimit = 2000;

QtMessageHandler g_prevHandler = nullptr;
bool g_handlerInstalled = false;

QString messageLevelName(QtMsgType type)
{
    switch (type)
    {
    case QtDebugMsg:    return QStringLiteral("debug");
    case QtInfoMsg:     return QStringLiteral("info");
    case QtWarningMsg:  return QStringLiteral("warn");
    case QtCriticalMsg: return QStringLiteral("error");
    case QtFatalMsg:    return QStringLiteral("fatal");
    }

    return QStringLiteral("info");
}

///缓存有上限，避免长时间无界面时无限增长
void appendToBacklog(const LogRecord& record)
{
    QMutexLocker locker(&g_backlogMutex);
    if(g_backlog.size() >= kBacklogLimit)
    {
        g_backlog.removeFirst();
    }
    g_backlog.append(record);
}

///把日志投递到 GUI 线程；收集器未就绪时先入缓存
void postToOutput(const QString& level, const QString& text)
{
    const QString time = QTime::currentTime().toString(QStringLiteral("HH:mm:ss"));

    ///QApplication 尚未创建（CEF 初始化阶段）时无法跨线程投递
    if(! QCoreApplication::instance())
    {
        appendToBacklog({level, time, text});
        return;
    }

    QMetaObject::invokeMethod(qApp, [level, time, text]()
    {
        if(g_console)
        {
            g_console->appendLog(level, time, text);
            return;
        }

        appendToBacklog({level, time, text});
    }, Qt::QueuedConnection);
}

///转发 Qt 日志（含 CEF 线程的 qDebug/qWarning），同时保留原处理器
void outputMessageHandler(QtMsgType type, const QMessageLogContext& context, const QString& msg)
{
    postToOutput(messageLevelName(type), msg);

    if(g_prevHandler)
    {
        g_prevHandler(type, context, msg);
    }
}

} // namespace

ConsoleView::ConsoleView(QObject* parent)
    : QObject(parent)
{
    g_console = this;

    ///收集器创建前缓存的日志先接过来，等连接好信号再补发（见 flushBacklog）
    QMutexLocker locker(&g_backlogMutex);
    for(const LogRecord& record : g_backlog)
    {
        m_backlog.append(QStringList{record.level, record.time, record.text});
    }
    g_backlog.clear();
}

void ConsoleView::flushBacklog()
{
    const QVector<QStringList> backlog = m_backlog;
    m_backlog.clear();

    for(const QStringList& record : backlog)
    {
        emit logLine(record.value(0), record.value(1), record.value(2));
    }
}

ConsoleView::~ConsoleView()
{
    ///收集器即将销毁，之后不要再往里写
    g_console = nullptr;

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

void ConsoleView::appendLog(const QString& level, const QString& time, const QString& text)
{
    emit logLine(level, time, text);
}

void ConsoleView::appendLine(const QString& text)
{
    emit logLine(QStringLiteral("info"),
                 QTime::currentTime().toString(QStringLiteral("HH:mm:ss")), text);
}

void ConsoleView::appendJavaScriptLog(int level, const QString& message,
                                      const QString& source, int line)
{
    ///level 对应 cef_log_severity_t：0/1 调试、2 信息、3 警告、4 错误、5 致命
    QString levelName = QStringLiteral("debug");
    switch(level)
    {
    case 2:  levelName = QStringLiteral("info");  break;
    case 3:  levelName = QStringLiteral("warn");  break;
    case 4:  levelName = QStringLiteral("error"); break;
    case 5:  levelName = QStringLiteral("fatal"); break;
    default: break;
    }

    emit logLine(levelName,
                 QTime::currentTime().toString(QStringLiteral("HH:mm:ss")),
                 QStringLiteral("[JS] %1:%2 %3").arg(source).arg(line).arg(message));
}
