#ifndef LUA_PROVIDERS_H
#define LUA_PROVIDERS_H

#include <QJsonArray>
#include <QJsonObject>

namespace lua
{

class Document;
class ProjectIndex;

///阶段一：补全 / 悬停 / 签名帮助 / 诊断
QJsonObject provideCompletion(const Document& document, const ProjectIndex& index,
                              const QJsonObject& params);
QJsonObject provideHover(const Document& document, const ProjectIndex& index,
                         const QJsonObject& params);
QJsonObject provideSignatureHelp(const Document& document, const ProjectIndex& index,
                                 const QJsonObject& params);

QJsonArray computeDiagnostics(const Document& document);

} // namespace lua

#endif // LUA_PROVIDERS_H
