#ifndef RUNSERVICE_H
#define RUNSERVICE_H

#include <QObject>
#include <QString>
#include <QStringList>
#include <QByteArray>
#include <QElapsedTimer>
#include <QJsonArray>

class QProcess;

///运行当前脚本：读取工程根 launch.json、解释器查找、进程启停、输出按行推送
class RunService : public QObject
{
    Q_OBJECT
public:
    enum class StartError
    {
        None,
        NoFile,
        NoInterpreter,
        ///指定名称的启动配置不存在
        NoConfig,
        Failed,
    };

    explicit RunService(QObject* parent = nullptr);
    ~RunService() override;

    bool isRunning() const { return m_process != nullptr; }

    ///读取工程根 launch.json 的 configurations，转成前端展示用的数组
    ///exists 回传 launch.json 是否存在；解析失败时返回空数组并填充 error
    QJsonArray configs(const QString& projectRoot, bool* exists, QString& error) const;

    ///启动脚本；已在运行时先停掉旧进程
    ///language：按文件扩展名得到的语言标识（如 lua），缺少配置时用于兜底查找解释器
    ///configName：launch.json 中的配置名；为空时取第一条配置
    ///interpreter 回传实际使用的解释器路径；失败时 errorCode/error 说明原因
    bool start(const QString& scriptPath,
               const QString& projectRoot,
               const QString& language,
               const QString& configName,
               QString* interpreter,
               StartError* errorCode,
               QString& error);

    ///停止：先 terminate，2 秒后仍存活则 kill
    void stop();

signals:
    void started(const QString& path, const QString& interpreter, const QString& cwd);
    void output(const QString& stream, const QString& text);
    void finished(int code, bool crashed, qint64 durationMs);

private:
    void handleStdout();
    void handleStderr();
    ///从缓冲中取出完整行并推送；flush 为 true 时把残余内容也作为最后一行
    void drainLines(QByteArray& buffer, bool isError, bool flush);
    void emitLine(const QByteArray& line, bool isError);

private:
    QProcess* m_process = nullptr;
    QByteArray m_stdoutBuffer;
    QByteArray m_stderrBuffer;
    QString m_scriptPath;
    QString m_interpreter;
    QString m_cwd;
    QElapsedTimer m_timer;
};

#endif // RUNSERVICE_H
