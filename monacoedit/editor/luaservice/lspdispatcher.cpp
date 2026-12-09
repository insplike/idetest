#include "lspdispatcher.h"

#include "../filedata.h"
#include "../fileservice.h"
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

///按行号/列号在当前文本中取偏移（用于增量变更；文本以 \n 为主，兼容 \r\n）
int offsetInText(const QString& text, int line, int character)
{
    if(line < 0)
    {
        return 0;
    }

    const int n = text.size();
    int currentLine = 0;
    int lineStart = 0;
    int i = 0;
    while(i < n && currentLine < line)
    {
        const QChar ch = text.at(i);
        if(ch == QLatin1Char('\r'))
        {
            if(i + 1 < n && text.at(i + 1) == QLatin1Char('\n'))
            {
                ++i;
            }
            ++currentLine;
            lineStart = i + 1;
        }
        else if(ch == QLatin1Char('\n'))
        {
            ++currentLine;
            lineStart = i + 1;
        }
        ++i;
    }

    if(currentLine < line)
    {
        return n;
    }

    return qBound(lineStart, lineStart + qMax(0, character), n);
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
    ///2 = 增量同步；无 range 的 contentChange 仍按全量处理，兼容前端兜底
    sync.insert(QStringLiteral("change"), 2);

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

        QString text;
        if(textDocument.contains(QStringLiteral("text")))
        {
            text = textDocument.value(QStringLiteral("text")).toString();
        }
        else if(! opened.path.isEmpty())
        {
            ///前端对大文件不再携带全文：由宿主按与编辑器一致的解码规则读盘
            FileData data;
            QString error;
            const bool force = textDocument.value(QStringLiteral("force")).toBool();
            if(FileService::read(opened.path, &data, error, force))
            {
                text = data.content;
            }
            else
            {
                qWarning("LSP didOpen 读盘失败：%s", qPrintable(error));
            }
        }

        opened.setContent(text, textDocument.value(QStringLiteral("version")).toInt());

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
                QString text = it->text;

                ///逐条应用：带 range 的按行列替换，无 range 的视为全量
                for(const QJsonValue& value : changes)
                {
                    const QJsonObject change = value.toObject();
                    const QString changeText = change.value(QStringLiteral("text")).toString();
                    const QJsonObject range = change.value(QStringLiteral("range")).toObject();

                    if(range.isEmpty())
                    {
                        text = changeText;
                        continue;
                    }

                    const QJsonObject start = range.value(QStringLiteral("start")).toObject();
                    const QJsonObject end = range.value(QStringLiteral("end")).toObject();

                    const int startOffset = offsetInText(
                        text, start.value(QStringLiteral("line")).toInt(),
                        start.value(QStringLiteral("character")).toInt());
                    const int endOffset = offsetInText(
                        text, end.value(QStringLiteral("line")).toInt(),
                        end.value(QStringLiteral("character")).toInt());

                    const int from = qMin(startOffset, endOffset);
                    const int length = qMax(0, qMax(startOffset, endOffset) - from);
                    text.replace(from, length, changeText);
                }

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
