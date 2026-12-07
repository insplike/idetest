#include "languageservice.h"

#include "lspdispatcher.h"
#include "providers.h"

#include <QCoreApplication>
#include <QDir>
#include <QJsonArray>
#include <QUrl>

namespace lua
{

LanguageService::LanguageService() = default;

void LanguageService::setNotifier(Notify notify)
{
    QMutexLocker locker(&m_mutex);
    m_notify = std::move(notify);
}

void LanguageService::openProject(const QString& root)
{
    QMutexLocker locker(&m_mutex);
    m_root = root;
    rebuildIndex();
}

void LanguageService::closeProject()
{
    QMutexLocker locker(&m_mutex);
    m_root.clear();
    rebuildIndex();

    ///工程关闭后清掉旧诊断，但保留已打开文档的编辑能力
    for(const Document& document : m_documents)
    {
        publishEmptyDiagnostics(document.uri);
    }
}

void LanguageService::reloadApi()
{
    QMutexLocker locker(&m_mutex);
    rebuildIndex();
    notifyMethod(QStringLiteral("lua/apiReloaded"), QJsonObject());
}

void LanguageService::rebuildIndex()
{
    const QString apiDir = QDir(QCoreApplication::applicationDirPath())
                               .filePath(QStringLiteral("lua-api"));
    m_index.rebuild(m_root, apiDir);
    m_indexBuilt = true;
}

void LanguageService::notifyMethod(const QString& method, const QJsonObject& params)
{
    if(! m_notify)
    {
        return;
    }

    QJsonObject message;
    message.insert(QStringLiteral("jsonrpc"), QStringLiteral("2.0"));
    message.insert(QStringLiteral("method"), method);
    message.insert(QStringLiteral("params"), params);
    m_notify(message);
}

void LanguageService::publishDiagnostics(const Document& document)
{
    QJsonObject params;
    params.insert(QStringLiteral("uri"), document.uri);
    params.insert(QStringLiteral("diagnostics"), computeDiagnostics(document));
    notifyMethod(QStringLiteral("textDocument/publishDiagnostics"), params);
}

void LanguageService::publishEmptyDiagnostics(const QString& uri)
{
    QJsonObject params;
    params.insert(QStringLiteral("uri"), uri);
    params.insert(QStringLiteral("diagnostics"), QJsonArray());
    notifyMethod(QStringLiteral("textDocument/publishDiagnostics"), params);
}

QJsonObject LanguageService::handleMessage(const QString& json)
{
    LspDispatcher dispatcher(this);
    return dispatcher.handle(json);
}

} // namespace lua
