#ifndef LUA_LANGUAGESERVICE_H
#define LUA_LANGUAGESERVICE_H

#include <QHash>
#include <QJsonObject>
#include <QMutex>
#include <QString>

#include <functional>

#include "document.h"
#include "projectindex.h"

namespace lua
{

class LspDispatcher;

///进程内 Lua 语言服务：维护打开的文本文档与工程索引
class LanguageService
{
public:
    using Notify = std::function<void(const QJsonObject&)>;

    LanguageService();

    ///服务器主动通知（publishDiagnostics / lua/apiReloaded）的回调
    void setNotifier(Notify notify);

    void openProject(const QString& root);
    void closeProject();
    void reloadApi();

    ///处理一条 JSON-RPC 报文，返回响应报文；通知类返回空对象
    QJsonObject handleMessage(const QString& json);

private:
    friend class LspDispatcher;

    void rebuildIndex();
    void notifyMethod(const QString& method, const QJsonObject& params);
    void publishDiagnostics(const Document& document);
    void publishEmptyDiagnostics(const QString& uri);

    QMutex m_mutex;
    QHash<QString, Document> m_documents;
    ProjectIndex m_index;
    Notify m_notify;
    QString m_root;
    bool m_indexBuilt = false;
};

} // namespace lua

#endif // LUA_LANGUAGESERVICE_H
