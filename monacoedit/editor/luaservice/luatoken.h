#ifndef LUA_LUATOKEN_H
#define LUA_LUATOKEN_H

#include <QString>

namespace lua
{

///词法单元类型；注释也保留，供注解（---@class 等）解析
enum class TokenKind
{
    Eof,
    Name,
    Keyword,
    Number,
    String,
    LongString,
    Comment,
    Operator,
    Unknown,
};

///位置与偏移一律使用 UTF-16 单位，和 Monaco 的 Position/Offset 一致
struct Token
{
    TokenKind kind = TokenKind::Unknown;
    QString text;
    int line = 0;        ///< 0-based
    int column = 0;      ///< 0-based
    int offset = 0;      ///< 起始偏移
    int endLine = 0;
    int endColumn = 0;
    int endOffset = 0;   ///< 结束偏移（不含）
    bool unterminated = false;

    bool is(TokenKind k) const { return kind == k; }
    bool isOp(const QString& op) const { return kind == TokenKind::Operator && text == op; }
};

} // namespace lua

#endif // LUA_LUATOKEN_H
