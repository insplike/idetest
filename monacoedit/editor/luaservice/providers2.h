#ifndef LUA_PROVIDERS2_H
#define LUA_PROVIDERS2_H

#include <QHash>
#include <QJsonArray>
#include <QJsonObject>

#include "document.h"

namespace lua
{

class ProjectIndex;

///阶段二：定义跳转 / 文档符号 / 重命名 / 格式化
QJsonObject provideDefinition(const Document& document, const ProjectIndex& index,
                              const QJsonObject& params);
QJsonArray provideDocumentSymbol(const Document& document, const QJsonObject& params);
QJsonObject providePrepareRename(const Document& document, const ProjectIndex& index,
                                 const QJsonObject& params);
QJsonObject provideRename(const Document& document, const ProjectIndex& index,
                          const QJsonObject& params,
                          const QHash<QString, Document>& documents);
QJsonArray provideFormatting(const Document& document, const QJsonObject& params);

} // namespace lua

#endif // LUA_PROVIDERS2_H
