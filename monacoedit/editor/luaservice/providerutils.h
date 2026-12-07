#ifndef LUA_PROVIDERUTILS_H
#define LUA_PROVIDERUTILS_H

#include <QJsonObject>
#include <QString>
#include <QStringList>

#include "declcollector.h"

namespace lua
{

class Document;
class ProjectIndex;

struct Position;
struct Token;

QJsonObject positionToJson(int line, int character);
QJsonObject rangeToJson(int startLine, int startCharacter, int endLine, int endCharacter);
QJsonObject rangeToJson(const Range& range);
QJsonObject rangeToJson(const Token& token);

bool contains(const Range& range, const Position& position);

bool isFunctionKind(const Decl& decl);
QString parameterLabel(const Decl& decl, int index);
QString functionLabel(const Decl& decl);

bool findVisibleLocal(const Document& document, const Position& position,
                      const QString& name, Decl* out);
bool findDocumentGlobal(const Document& document, const QString& name, Decl* out);
bool findClass(const Document& document, const ProjectIndex& index, const QString& name,
               ClassDef* out);
bool findMemberInDocument(const Document& document, const QString& owner, const QString& name,
                          Decl* out);
bool resolveChain(const Document& document, const ProjectIndex& index,
                  const Position& position, const QString& chain, Decl* out);

int tokenIndexAt(const Document& document, int offset);
QStringList chainAt(const Document& document, int index);

} // namespace lua

#endif // LUA_PROVIDERUTILS_H
