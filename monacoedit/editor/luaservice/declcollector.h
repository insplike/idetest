#ifndef LUA_DECLCOLLECTOR_H
#define LUA_DECLCOLLECTOR_H

#include <QHash>
#include <QString>
#include <QStringList>
#include <QVector>

#include "luatoken.h"

namespace lua
{

struct Range
{
    int startLine = 0;
    int startCharacter = 0;
    int endLine = 0;
    int endCharacter = 0;
};

struct Decl
{
    QString name;
    QString kind;          ///< local/param/function/method/field/global/for/require
    QString path;          ///< 工程索引中的声明所在文件；单文件模型为空
    Range range;           ///< 声明整体范围
    Range nameRange;       ///< 名字本身的范围
    QString typeName;
    QString doc;
    QString owner;         ///< 表/类名（成员声明）
    QStringList params;
    QStringList paramTypes;
    QVector<QString> returns;
    QVector<Decl> members;

    bool isMember() const { return ! owner.isEmpty(); }
};

struct Scope
{
    Range range;
    int parent = -1;
    int depth = 0;
    QHash<QString, Decl> vars;
};

struct ClassDef
{
    QString name;
    QString parent;
    QString doc;
    QVector<Decl> fields;
};

///单文件解析结果
struct FileModel
{
    QVector<Decl> decls;      ///< 展平的声明（含成员，owner 非空）
    QVector<Scope> scopes;    ///< 作用域树（0 为文件作用域）
    QVector<ClassDef> classes;
    QStringList requires;
};

///宽容的声明收集：坏 token 直接跳过，不追求语法正确性
class DeclCollector
{
public:
    FileModel collect(const QVector<Token>& tokens, int textLength) const;
};

} // namespace lua

#endif // LUA_DECLCOLLECTOR_H
