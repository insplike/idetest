#ifndef LUA_LULEXER_H
#define LUA_LULEXER_H

#include <QString>
#include <QVector>

#include "luatoken.h"

namespace lua
{

///Lua 5.3/5.4 词法器：关键字、名字、数字、短/长字符串、长/短注释、运算符
class Lexer
{
public:
    explicit Lexer(const QString& text);

    QVector<Token> lex() const;

private:
    QString m_text;
};

} // namespace lua

#endif // LUA_LULEXER_H
