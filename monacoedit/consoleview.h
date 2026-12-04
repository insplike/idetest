#ifndef CONSOLEVIEW_H
#define CONSOLEVIEW_H

#include <QDockWidget>

class QPlainTextEdit;

///程序输出视图：独立 Dock，接收 Qt 日志与前端 console 输出
class ConsoleView : public QDockWidget
{
    Q_OBJECT

public:
    explicit ConsoleView(QWidget* parent = nullptr);
    ~ConsoleView() override;

    ///安装 Qt 日志转发到输出视图，可重复调用（仅第一次生效）
    ///需尽早调用（QApplication 之前），以便捕获 CEF 初始化阶段的日志
    static void installMessageHandler();

public slots:
    ///追加一行输出，自动加时间戳
    void appendLine(const QString& text);

    ///追加前端 console 消息，level 对应 cef_log_severity_t
    void appendJavaScriptLog(int level, const QString& message,
                             const QString& source, int line);

private:
    QPlainTextEdit* m_output = nullptr;
};

#endif // CONSOLEVIEW_H
