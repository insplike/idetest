#include "lspdispatcher.h"

#include "languageservice.h"
#include "providers.h"
#include "providers2.h"

#include <QDir>
#include <QJsonArray>
#include <QJsonDocument>
#include <QMutexLocker>
#include <QUrl>

namespace lua
{

namespace
{

QJsonObject makeResponse(const QJsonValue& id, const QJsonValue& result)
{
    QJsonObject response;
    response.insert(QStringLiteral("jsonrpc"), QStringLiteral("2.0"));
    response.insert(QStringLiteral("id"), id);
    response.insert(QStringLiteral("result"), result);
    return response;
}

///语言 API 存根目录：全局 <exe>/lua-api 或工程 .monacoedit/lua-api
bool isApiStubPath(const QString& path)
{
    const QString normalized = QDir::fromNativeSeparators(path);
    return normalized.contains(QStringLiteral("/lua-api/"), Qt::CaseInsensitive);
}

} // namespace

LspDispatcher::LspDispatcher(LanguageService* service)
    : m_service(service)
{
}

QJsonObject LspDispatcher::capabilities() const
{
    QJsonObject sync;
    sync.insert(QStringLiteral("openClose"), true);
    sync.insert(QStringLiteral("change"), 1);

    QJsonObject save;
    save.insert(QStringLiteral("includeText"), false);

    QJsonObject completion;
    completion.insert(QStringLiteral("triggerCharacters"),
                      QJsonArray{ QStringLiteral("."), QStringLiteral(":") });

    QJsonObject signature;
    signature.insert(QStringLiteral("triggerCharacters"),
                     QJsonArray{ QStringLiteral("("), QStringLiteral(",") });

    QJsonObject rename;
    rename.insert(QStringLiteral("prepareProvider"), true);

    QJsonObject capabilitiesObject;
    capabilitiesObject.insert(QStringLiteral("textDocumentSync"), sync);
    capabilitiesObject.insert(QStringLiteral("completionProvider"), completion);
    capabilitiesObject.insert(QStringLiteral("hoverProvider"), true);
    capabilitiesObject.insert(QStringLiteral("signatureHelpProvider"), signature);
    capabilitiesObject.insert(QStringLiteral("definitionProvider"), true);
    capabilitiesObject.insert(QStringLiteral("documentSymbolProvider"), true);
    capabilitiesObject.insert(QStringLiteral("renameProvider"), rename);
    capabilitiesObject.insert(QStringLiteral("documentFormattingProvider"), true);
    return capabilitiesObject;
}

QJsonObject LspDispatcher::errorResponse(const QJsonValue& id, int code,
                                         const QString& message) const
{
    QJsonObject error;
    error.insert(QStringLiteral("code"), code);
    error.insert(QStringLiteral("message"), message);

    QJsonObject response;
    response.insert(QStringLiteral("jsonrpc"), QStringLiteral("2.0"));
    response.insert(QStringLiteral("id"), id);
    response.insert(QStringLiteral("error"), error);
    return response;
}

QJsonObject LspDispatcher::handle(const QString& json)
{
    QJsonParseError parseError;
    const QJsonDocument document = QJsonDocument::fromJson(json.toUtf8(), &parseError);
    if(parseError.error != QJsonParseError::NoError || ! document.isObject())
    {
        return errorResponse(QJsonValue(QJsonValue::Null), -32700,
                             QStringLiteral("JSON 解析失败：%1").arg(parseError.errorString()));
    }

    const QJsonObject message = document.object();
    const bool hasId = message.contains(QStringLiteral("id"));
    const QJsonValue id = hasId ? message.value(QStringLiteral("id"))
                                : QJsonValue(QJsonValue::Null);
    const QString method = message.value(QStringLiteral("method")).toString();
    const QJsonObject params = message.value(QStringLiteral("params")).toObject();

    QMutexLocker locker(&m_service->m_mutex);

    if(method == QLatin1String("initialize"))
    {
        QString root = params.value(QStringLiteral("rootPath")).toString();
        if(root.isEmpty())
        {
            const QString rootUri = params.value(QStringLiteral("rootUri")).toString();
            if(! rootUri.isEmpty())
            {
                root = QUrl(rootUri).toLocalFile();
            }
        }

        if(root != m_service->m_root || ! m_service->m_indexBuilt)
        {
            m_service->m_root = root;
            m_service->rebuildIndex();
        }

        QJsonObject serverInfo;
        serverInfo.insert(QStringLiteral("name"), QStringLiteral("monaco-lua-lsp"));
        serverInfo.insert(QStringLiteral("version"), QStringLiteral("0.1"));

        QJsonObject result;
        result.insert(QStringLiteral("capabilities"), capabilities());
        result.insert(QStringLiteral("serverInfo"), serverInfo);
        return hasId ? makeResponse(id, result) : QJsonObject();
    }

    if(method == QLatin1String("initialized") || method == QLatin1String("exit")
        || method == QLatin1String("workspace/didChangeConfiguration"))
    {
        return QJsonObject();
    }

    if(method == QLatin1String("shutdown"))
    {
        return hasId ? makeResponse(id, QJsonValue(QJsonValue::Null)) : QJsonObject();
    }

    if(method == QLatin1String("textDocument/didOpen"))
    {
        const QJsonObject textDocument = params.value(QStringLiteral("textDocument")).toObject();
        const QString uri = textDocument.value(QStringLiteral("uri")).toString();

        Document opened;
        opened.uri = uri;
        opened.path = QUrl(uri).toLocalFile();
        opened.setContent(textDocument.value(QStringLiteral("text")).toString(),
                          textDocument.value(QStringLiteral("version")).toInt());

        m_service->m_documents.insert(uri, opened);
        m_service->publishDiagnostics(m_service->m_documents[uri]);

        return hasId ? makeResponse(id, QJsonValue(QJsonValue::Null)) : QJsonObject();
    }

    if(method == QLatin1String("textDocument/didChange"))
    {
        const QJsonObject textDocument = params.value(QStringLiteral("textDocument")).toObject();
        const QString uri = textDocument.value(QStringLiteral("uri")).toString();

        const auto it = m_service->m_documents.find(uri);
        if(it != m_service->m_documents.end())
        {
            const QJsonArray changes = params.value(QStringLiteral("contentChanges")).toArray();
            if(! changes.isEmpty())
            {
                const QString text = changes.last().toObject()
                                         .value(QStringLiteral("text")).toString();
                const int version = textDocument.value(QStringLiteral("version"))
                                        .toInt(it->version + 1);
                it->setContent(text, version);
                m_service->publishDiagnostics(it.value());
            }
        }

        return hasId ? makeResponse(id, QJsonValue(QJsonValue::Null)) : QJsonObject();
    }

    if(method == QLatin1String("textDocument/didSave"))
    {
        const QJsonObject textDocument = params.value(QStringLiteral("textDocument")).toObject();
        const QString uri = textDocument.value(QStringLiteral("uri")).toString();

        const auto it = m_service->m_documents.find(uri);
        if(it != m_service->m_documents.end())
        {
            if(params.contains(QStringLiteral("text")))
            {
                it->setContent(params.value(QStringLiteral("text")).toString(), it->version + 1);
            }
            m_service->publishDiagnostics(it.value());

            ///存根保存后立即重建索引，新 API 无需重开工程即可生效
            if(isApiStubPath(it->path))
            {
                m_service->rebuildIndex();
            }
        }

        return hasId ? makeResponse(id, QJsonValue(QJsonValue::Null)) : QJsonObject();
    }

    if(method == QLatin1String("textDocument/didClose"))
    {
        const QJsonObject textDocument = params.value(QStringLiteral("textDocument")).toObject();
        const QString uri = textDocument.value(QStringLiteral("uri")).toString();

        m_service->m_documents.remove(uri);
        m_service->publishEmptyDiagnostics(uri);

        return hasId ? makeResponse(id, QJsonValue(QJsonValue::Null)) : QJsonObject();
    }

    if(method == QLatin1String("textDocument/definition")
        || method == QLatin1String("textDocument/documentSymbol")
        || method == QLatin1String("textDocument/prepareRename")
        || method == QLatin1String("textDocument/rename")
        || method == QLatin1String("textDocument/formatting"))
    {
        if(! hasId)
        {
            return QJsonObject();
        }

        const QString uri = params.value(QStringLiteral("textDocument")).toObject()
                                .value(QStringLiteral("uri")).toString();
        const auto it = m_service->m_documents.constFind(uri);

        QJsonValue result(QJsonValue::Null);
        if(it != m_service->m_documents.constEnd())
        {
            if(method == QLatin1String("textDocument/definition"))
            {
                const QJsonObject location = provideDefinition(it.value(), m_service->m_index,
                                                               params);
                if(! location.isEmpty())
                {
                    result = location;
                }
            }
            else if(method == QLatin1String("textDocument/documentSymbol"))
            {
                result = provideDocumentSymbol(it.value(), params);
            }
            else if(method == QLatin1String("textDocument/prepareRename"))
            {
                const QJsonObject prepared = providePrepareRename(it.value(), m_service->m_index,
                                                                  params);
                if(! prepared.isEmpty())
                {
                    result = prepared;
                }
            }
            else if(method == QLatin1String("textDocument/rename"))
            {
                const QJsonObject edit = provideRename(it.value(), m_service->m_index, params,
                                                       m_service->m_documents);
                if(! edit.isEmpty())
                {
                    result = edit;
                }
            }
            else
            {
                const QJsonArray edits = provideFormatting(it.value(), params);
                if(! edits.isEmpty())
                {
                    result = edits;
                }
            }
        }

        QJsonObject response;
        response.insert(QStringLiteral("jsonrpc"), QStringLiteral("2.0"));
        response.insert(QStringLiteral("id"), id);
        response.insert(QStringLiteral("result"), result);
        return response;
    }

    if(method == QLatin1String("textDocument/completion")
        || method == QLatin1String("textDocument/hover")
        || method == QLatin1String("textDocument/signatureHelp"))
    {
        if(! hasId)
        {
            return QJsonObject();
        }

        const QString uri = params.value(QStringLiteral("textDocument")).toObject()
                                .value(QStringLiteral("uri")).toString();
        const auto it = m_service->m_documents.constFind(uri);
        if(it == m_service->m_documents.constEnd())
        {
            QJsonObject response;
            response.insert(QStringLiteral("jsonrpc"), QStringLiteral("2.0"));
            response.insert(QStringLiteral("id"), id);
            response.insert(QStringLiteral("result"), QJsonValue(QJsonValue::Null));
            return response;
        }

        QJsonObject result;
        if(method == QLatin1String("textDocument/completion"))
        {
            result = provideCompletion(it.value(), m_service->m_index, params);
        }
        else if(method == QLatin1String("textDocument/hover"))
        {
            result = provideHover(it.value(), m_service->m_index, params);
        }
        else
        {
            result = provideSignatureHelp(it.value(), m_service->m_index, params);
        }

        QJsonObject response;
        response.insert(QStringLiteral("jsonrpc"), QStringLiteral("2.0"));
        response.insert(QStringLiteral("id"), id);
        response.insert(QStringLiteral("result"), result.isEmpty()
                                                      ? QJsonValue(QJsonValue::Null)
                                                      : QJsonValue(result));
        return response;
    }

    if(! hasId)
    {
        return QJsonObject();
    }

    return errorResponse(id, -32601,
                         QStringLiteral("不支持的方法：%1").arg(method));
}

} // namespace lua
