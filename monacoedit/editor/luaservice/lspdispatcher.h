#ifndef LUA_LSPDISPATCHER_H
#define LUA_LSPDISPATCHER_H

#include <QJsonObject>
#include <QString>

namespace lua
{

class LanguageService;

///JSON-RPC 2.0 解析与 LSP 方法分发
class LspDispatcher
{
public:
    explicit LspDispatcher(LanguageService* service);

    QJsonObject handle(const QString& json);

private:
    QJsonObject capabilities() const;
    QJsonObject errorResponse(const QJsonValue& id, int code, const QString& message) const;

    LanguageService* m_service = nullptr;
};

} // namespace lua

#endif // LUA_LSPDISPATCHER_H
