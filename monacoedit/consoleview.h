#ifndef CONSOLEVIEW_H
#define CONSOLEVIEW_H

#include <QObject>
#include <QStringList>
#include <QVector>

///程序输出收集器：接管 Qt 日志与页面 console，通过信号交给前端输出面板展示
class ConsoleView : public QObject
{
    Q_OBJECT

public:
    explicit ConsoleView(QObject* parent = nullptr);
    ~ConsoleView() override;

    ///尽早在 main() 中调用，CEF 初始化阶段的日志也能被收集
    static void installMessageHandler();

    ///连接好 logLine 之后调用，补发创建收集器之前缓存的日志
    void flushBacklog();

    void appendLine(const QString& text);

    ///level: debug / info / warn / error / fatal；time 为 HH:mm:ss
    void appendLog(const QString& level, const QString& time, const QString& text);

    void appendJavaScriptLog(int level, const QString& message,
                             const QString& source, int line);

signals:
    void logLine(const QString& level, const QString& time, const QString& text);

private:
    ///创建时接管的启动日志，等外部连接信号后再补发
    QVector<QStringList> m_backlog;
};

#endif // CONSOLEVIEW_H
