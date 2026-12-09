#include "runservice.h"

#include <QCoreApplication>
#include <QDir>
#include <QFile>
#include <QFileInfo>
#include <QJsonArray>
#include <QJsonDocument>
#include <QJsonObject>
#include <QProcess>
#include <QStandardPaths>
#include <QTextCodec>
#include <QTimer>
#include <QVector>

namespace
{
    ///把进程输出解码成文本：优先 UTF-8，出现非法字节时按本地代码页兜底
    QString decodeOutput(const QByteArray& bytes)
    {
        QTextCodec* utf8 = QTextCodec::codecForName("UTF-8");
        QTextCodec::ConverterState state;
        const QString text = utf8->toUnicode(bytes.constData(), bytes.size(), &state);

        if(state.invalidChars > 0)
        {
            return QString::fromLocal8Bit(bytes);
        }

        return text;
    }

    ///工程根下的 launch.json 路径
    QString launchJsonPath(const QString& projectRoot)
    {
        return projectRoot.isEmpty() ? QString() : QDir(projectRoot).filePath(QStringLiteral("launch.json"));
    }

    ///VS Code 风格变量替换：支持当前文件与工程路径相关的常用变量
    QString expandVariables(const QString& text, const QString& scriptPath, const QString& projectRoot)
    {
        if(text.isEmpty())
        {
            return text;
        }

        const QFileInfo scriptInfo(scriptPath);
        QString resolved = text;
        resolved.replace(QStringLiteral("${file}"),
                         QDir::fromNativeSeparators(scriptInfo.absoluteFilePath()));
        resolved.replace(QStringLiteral("${fileDirname}"),
                         QDir::fromNativeSeparators(scriptInfo.absolutePath()));
        resolved.replace(QStringLiteral("${workspaceFolder}"),
                         QDir::fromNativeSeparators(QFileInfo(projectRoot).absoluteFilePath()));
        resolved.replace(QStringLiteral("${workspaceFolderBasename}"), QFileInfo(projectRoot).fileName());
        resolved.replace(QStringLiteral("${appDir}"),
                         QDir::fromNativeSeparators(QCoreApplication::applicationDirPath()));
        return resolved;
    }

    ///launch.json 中的一条启动配置
    struct LaunchConfiguration
    {
        QString name;
        QString type;
        QString request;
        QString program;
        QString interpreter;
        QStringList args;
        QString cwd;
    };

    ///解析工程根 launch.json；文件不存在不算错误（exists 回传 false）
    bool readLaunchConfigurations(const QString& projectRoot,
                                  QVector<LaunchConfiguration>* configs,
                                  bool* exists, QString& error)
    {
        configs->clear();
        if(exists)
        {
            *exists = false;
        }

        const QString path = launchJsonPath(projectRoot);
        if(path.isEmpty())
        {
            return true;
        }

        QFile file(path);
        if(! file.exists())
        {
            return true;
        }

        if(exists)
        {
            *exists = true;
        }

        if(! file.open(QIODevice::ReadOnly) || file.size() > 1024 * 1024)
        {
            error = QStringLiteral("无法读取 launch.json：%1").arg(QDir::toNativeSeparators(path));
            return false;
        }

        const QByteArray raw = file.readAll();
        QJsonParseError parseError;
        const QJsonDocument doc = QJsonDocument::fromJson(raw, &parseError);
        if(parseError.error != QJsonParseError::NoError || ! doc.isObject())
        {
            const int line = raw.left(parseError.offset).count('\n') + 1;
            error = QStringLiteral("launch.json 格式错误：%1（第 %2 行）")
                        .arg(QDir::toNativeSeparators(path))
                        .arg(line);
            return false;
        }

        const QJsonArray array = doc.object().value(QStringLiteral("configurations")).toArray();
        for(const QJsonValue& item : array)
        {
            if(! item.isObject())
            {
                continue;
            }

            const QJsonObject entry = item.toObject();
            LaunchConfiguration config;
            config.name = entry.value(QStringLiteral("name")).toString();
            config.type = entry.value(QStringLiteral("type")).toString();
            config.request = entry.value(QStringLiteral("request")).toString();
            config.program = entry.value(QStringLiteral("program")).toString();
            config.interpreter = entry.value(QStringLiteral("interpreter")).toString();
            config.cwd = entry.value(QStringLiteral("cwd")).toString();

            const QJsonArray argsArray = entry.value(QStringLiteral("args")).toArray();
            for(const QJsonValue& arg : argsArray)
            {
                if(arg.isString())
                {
                    config.args.append(arg.toString());
                }
            }

            if(config.name.isEmpty())
            {
                config.name = QStringLiteral("未命名配置");
            }

            configs->append(config);
        }

        return true;
    }

    ///应用目录（lua/lua.exe、lua.exe）与 PATH（lua.exe / lua5x）中查找 Lua 解释器
    QString findFallbackInterpreter(const QString& language)
    {
        ///目前只有 Lua 有内置查找规则；其它语言需要在工作区配置里显式指定
        if(language != QStringLiteral("lua"))
        {
            return QString();
        }

        const QString appDir = QCoreApplication::applicationDirPath();
        const QStringList local = {
            QDir(appDir).filePath(QStringLiteral("lua/lua.exe")),
            QDir(appDir).filePath(QStringLiteral("lua.exe")),
        };

        for(const QString& candidate : local)
        {
            if(QFileInfo(candidate).isFile())
            {
                return QFileInfo(candidate).absoluteFilePath();
            }
        }

        const QStringList names = {
            QStringLiteral("lua.exe"),
            QStringLiteral("lua54"),
            QStringLiteral("lua53"),
            QStringLiteral("lua52"),
            QStringLiteral("lua51"),
        };

        for(const QString& name : names)
        {
            const QString found = QStandardPaths::findExecutable(name);
            if(! found.isEmpty())
            {
                return found;
            }
        }

        return QString();
    }
}

RunService::RunService(QObject* parent)
    : QObject(parent)
{
}

RunService::~RunService()
{
    if(m_process)
    {
        disconnect(m_process, nullptr, this, nullptr);
        m_process->kill();
        m_process->waitForFinished(1000);
        m_process = nullptr;
    }
}

QJsonArray RunService::configs(const QString& projectRoot, bool* exists, QString& error) const
{
    QVector<LaunchConfiguration> configurations;
    if(! readLaunchConfigurations(projectRoot, &configurations, exists, error))
    {
        return QJsonArray();
    }

    QJsonArray array;
    for(const LaunchConfiguration& config : configurations)
    {
        QJsonObject entry;
        entry.insert(QStringLiteral("name"), config.name);
        entry.insert(QStringLiteral("type"), config.type);
        entry.insert(QStringLiteral("request"), config.request);
        entry.insert(QStringLiteral("program"), config.program);
        entry.insert(QStringLiteral("interpreter"), config.interpreter);
        entry.insert(QStringLiteral("cwd"), config.cwd);

        QJsonArray args;
        for(const QString& arg : config.args)
        {
            args.append(arg);
        }
        entry.insert(QStringLiteral("args"), args);

        array.append(entry);
    }

    return array;
}

bool RunService::start(const QString& scriptPath, const QString& projectRoot,
                       const QString& language, const QString& configName,
                       QString* interpreter, StartError* errorCode, QString& error)
{
    if(errorCode)
    {
        *errorCode = StartError::None;
    }
    error.clear();

    ///运行中再次运行：先停掉旧进程，避免同时跑两份
    if(m_process)
    {
        stop();
    }

    const QFileInfo scriptInfo(scriptPath);
    if(scriptPath.isEmpty() || ! scriptInfo.isFile())
    {
        if(errorCode)
        {
            *errorCode = StartError::NoFile;
        }
        error = QStringLiteral("文件不存在：%1").arg(QDir::toNativeSeparators(scriptPath));
        return false;
    }

    ///优先读取 launch.json；没有配置时按语言兜底查找解释器
    QVector<LaunchConfiguration> configurations;
    bool launchExists = false;
    if(! readLaunchConfigurations(projectRoot, &configurations, &launchExists, error))
    {
        if(errorCode)
        {
            *errorCode = StartError::Failed;
        }
        return false;
    }

    LaunchConfiguration config;
    const bool useConfig = ! configurations.isEmpty();
    if(useConfig)
    {
        if(configName.isEmpty())
        {
            config = configurations.first();
        }
        else
        {
            bool found = false;
            for(const LaunchConfiguration& item : configurations)
            {
                if(item.name == configName)
                {
                    config = item;
                    found = true;
                    break;
                }
            }

            if(! found)
            {
                if(errorCode)
                {
                    *errorCode = StartError::NoConfig;
                }
                error = QStringLiteral("未找到启动配置：%1").arg(configName);
                return false;
            }
        }
    }

    const QString scriptAbsolute = scriptInfo.absoluteFilePath();

    QString program;
    QString entryPath = scriptAbsolute;
    QStringList args;
    QString configuredCwd;

    if(useConfig)
    {
        ///program 缺省时执行当前文件
        const QString programText = expandVariables(config.program, scriptAbsolute, projectRoot);
        if(! programText.isEmpty())
        {
            entryPath = programText;
        }

        const QString interpreterText = expandVariables(config.interpreter, scriptAbsolute, projectRoot);
        if(! interpreterText.isEmpty())
        {
            QString resolved = interpreterText;
            if(QFileInfo(resolved).isRelative() && ! projectRoot.isEmpty())
            {
                resolved = QDir(projectRoot).filePath(resolved);
            }

            ///文件存在就用绝对路径；否则保留原值，后续按命令名到 PATH 里再找
            program = QFileInfo(resolved).isFile() ? QFileInfo(resolved).absoluteFilePath() : interpreterText;
        }

        ///args 放在脚本路径之前，保持 lua 的 -e 这类参数可用
        for(const QString& rawArg : config.args)
        {
            args.append(expandVariables(rawArg, scriptAbsolute, projectRoot));
        }

        configuredCwd = expandVariables(config.cwd, scriptAbsolute, projectRoot);
        if(! configuredCwd.isEmpty())
        {
            if(QFileInfo(configuredCwd).isRelative())
            {
                const QString base = projectRoot.isEmpty() ? scriptInfo.absolutePath() : projectRoot;
                configuredCwd = QDir(base).filePath(configuredCwd);
            }

            configuredCwd = QDir::cleanPath(configuredCwd);
        }
    }

    ///配置里写的可能是命令名（如 lua54），按 PATH 再找一次
    if(! program.isEmpty() && ! QFileInfo(program).isFile())
    {
        const QString found = QStandardPaths::findExecutable(program);
        if(! found.isEmpty())
        {
            program = found;
        }
    }

    ///配置的 type 优先作为语言标识，缺省用入口文件扩展名
    QString runLanguage = language;
    if(useConfig && ! config.type.isEmpty())
    {
        runLanguage = config.type;
    }

    if(program.isEmpty())
    {
        program = findFallbackInterpreter(runLanguage);
    }

    if(program.isEmpty() || ! QFileInfo(program).isFile())
    {
        if(errorCode)
        {
            *errorCode = StartError::NoInterpreter;
        }

        if(runLanguage == QStringLiteral("lua"))
        {
            error = QStringLiteral("未找到 Lua 解释器：请在工程根 launch.json 的配置里填写 interpreter，"
                                   "或把 lua.exe 放到应用目录 lua/");
        }
        else
        {
            error = QStringLiteral("未找到 %1 解释器：请在工程根 launch.json 的配置里填写 interpreter")
                        .arg(runLanguage);
        }
        return false;
    }

    const QFileInfo entryInfo(entryPath);
    if(! entryInfo.isFile())
    {
        if(errorCode)
        {
            *errorCode = StartError::NoFile;
        }
        error = QStringLiteral("入口文件不存在：%1").arg(QDir::toNativeSeparators(entryPath));
        return false;
    }

    ///工作目录：配置优先；否则工程内脚本用工程根（保证 require 相对模块），其它用脚本所在目录
    QString cwd = configuredCwd;
    if(cwd.isEmpty())
    {
        cwd = scriptInfo.absolutePath();
        if(! projectRoot.isEmpty())
        {
            const QString root = QDir(projectRoot).canonicalPath();
            const QString path = scriptInfo.canonicalFilePath();
            if(! root.isEmpty()
               && (path == root || path.startsWith(root + QLatin1Char('/'), Qt::CaseInsensitive)))
            {
                cwd = root;
            }
        }
    }

    QStringList fullArgs = args;
    fullArgs.append(entryInfo.absoluteFilePath());

    QProcess* process = new QProcess(this);
    process->setWorkingDirectory(cwd);

    m_stdoutBuffer.clear();
    m_stderrBuffer.clear();
    m_scriptPath = entryInfo.absoluteFilePath();
    m_interpreter = program;
    m_cwd = cwd;
    m_process = process;

    connect(process, &QProcess::readyReadStandardOutput, this, &RunService::handleStdout);
    connect(process, &QProcess::readyReadStandardError, this, &RunService::handleStderr);

    connect(process, &QProcess::started, this, [this, process]()
    {
        if(process != m_process)
        {
            return;
        }

        emit started(m_scriptPath, m_interpreter, m_cwd);
    });

    connect(process, QOverload<int, QProcess::ExitStatus>::of(&QProcess::finished),
            this, [this, process](int code, QProcess::ExitStatus status)
    {
        if(process != m_process)
        {
            return;
        }

        ///把没有换行结尾的最后一段也推出去
        drainLines(m_stdoutBuffer, false, true);
        drainLines(m_stderrBuffer, true, true);

        const qint64 elapsed = m_timer.isValid() ? m_timer.elapsed() : 0;
        m_process = nullptr;
        process->deleteLater();

        emit finished(code, status == QProcess::CrashExit, elapsed);
    });

    connect(process, &QProcess::errorOccurred, this, [this, process](QProcess::ProcessError errorType)
    {
        if(process != m_process)
        {
            return;
        }

        ///FailedToStart：解释器无法执行，直接收尾并提示
        if(errorType == QProcess::FailedToStart)
        {
            emit output(QStringLiteral("stderr"),
                        QStringLiteral("无法启动解释器：%1").arg(process->errorString()));
            m_process = nullptr;
            process->deleteLater();
            emit finished(-1, true, 0);
        }
    });

    m_timer.start();
    process->start(program, fullArgs);

    if(interpreter)
    {
        *interpreter = program;
    }

    return true;
}

void RunService::stop()
{
    if(! m_process)
    {
        return;
    }

    QProcess* process = m_process;
    m_process = nullptr;

    ///主动停止不再转发 finished，由前端根据 run.stop 的应答复位按钮
    disconnect(process, nullptr, this, nullptr);

    ///进程自己结束时释放；2 秒后仍未退出则强杀
    connect(process, QOverload<int, QProcess::ExitStatus>::of(&QProcess::finished),
            process, &QObject::deleteLater);

    process->terminate();

    QTimer::singleShot(2000, process, [process]()
    {
        if(process->state() != QProcess::NotRunning)
        {
            process->kill();
            process->waitForFinished(500);
        }

        ///启动失败时不会触发 finished，这里兜底释放
        if(process->state() == QProcess::NotRunning)
        {
            process->deleteLater();
        }
    });
}

void RunService::handleStdout()
{
    if(! m_process)
    {
        return;
    }

    m_stdoutBuffer += m_process->readAllStandardOutput();
    drainLines(m_stdoutBuffer, false, false);
}

void RunService::handleStderr()
{
    if(! m_process)
    {
        return;
    }

    m_stderrBuffer += m_process->readAllStandardError();
    drainLines(m_stderrBuffer, true, false);
}

void RunService::drainLines(QByteArray& buffer, bool isError, bool flush)
{
    int index = buffer.indexOf('\n');
    while(index >= 0)
    {
        QByteArray line = buffer.left(index);
        buffer.remove(0, index + 1);

        if(line.endsWith('\r'))
        {
            line.chop(1);
        }

        emitLine(line, isError);
        index = buffer.indexOf('\n');
    }

    if(flush && ! buffer.isEmpty())
    {
        QByteArray line = buffer;
        buffer.clear();

        if(line.endsWith('\r'))
        {
            line.chop(1);
        }

        emitLine(line, isError);
    }
}

void RunService::emitLine(const QByteArray& line, bool isError)
{
    emit output(isError ? QStringLiteral("stderr") : QStringLiteral("stdout"),
                decodeOutput(line));
}
