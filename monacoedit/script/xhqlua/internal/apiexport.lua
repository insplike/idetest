
relativePath = "../"; 	--相对路径头 运行期
package.path = package.path .. ";" .. relativePath .. "lua/package/public/?.lua"; 		--公共函数包加载

-- 输出位置：.monacoedit/lua-api 直属 *.lua 会被编辑器索引，raw 子目录不会
local apiDir = '.monacoedit/lua-api'
local rawApiPath = apiDir .. '/raw/xhqlua_method.lua'  -- 第 1 步：generateLuaApi 的原始输出
local stubPath = apiDir .. '/xhqlua.lua'               -- 第 2 步：转成的带注解存根

local out = {
    '-- 由 xhapp.generateLuaApi() 生成输出后转换而来，仅供编辑器补全索引，不参与运行',
    '-- 方法用短类名声明（XHLabel:method），与 local x = XHLabel:XHLabel(...) 的推断类型一致',
    '-- 参数类型来自 QMetaMethod 签名；Qt5 元对象没有参数名，这里用 arg1..argN 占位',
}

local compile = load or loadstring

-- 需要遍历的全局对象：name 为 Lua 全局变量名，className 为 API 树里对应的类
-- 找不到对应类时仍生成空声明，保证补全不出错
local globalObjects = {
    { name = 'xhapp', className = 'XHQLuaInterpreterAppliaction' },
    { name = 'context', className = 'XHQLuaGuiContext' },
    { name = 'httpHandler' },
    { name = 'requestObject' },
    { name = 'responseObject' },
}

-- 已是 Lua 类型名时直接沿用（xhqlua 表里 connect(table, string, function) 这类签名）
local luaTypes = {
    ['table'] = true, ['function'] = true, string = true, number = true,
    boolean = true, any = true, userdata = true,
}

-- 第 1 步：调用 xhapp.generateLuaApi() 生成原始 API 输出（"return {...}" 源码）
-- 绑定层可能暴露成点调用或冒号调用，两种都试
local function generateApiSource()
    if type(xhapp) ~= 'table' and type(xhapp) ~= 'userdata' then
        return nil, '当前环境没有 xhapp，无法调用 generateLuaApi'
    end

    local attempts = {
        function() return xhapp.generateLuaApi() end,
        function() return xhapp:generateLuaApi() end,
    }
    local lastError

    for _, call in ipairs(attempts) do
        local ok, text = pcall(call)

        if ok and type(text) == 'string' and text ~= '' then
            return text
        end

        lastError = ok and '返回内容为空' or text
    end

    return nil, '调用 generateLuaApi 失败：' .. tostring(lastError)
end

-- 第 2 步：把生成的源码转为 API 表
local function toApi(source)
    local chunk, err = compile(source, 'xhqlua_method')

    if not chunk then
        return nil, '解析 generateLuaApi 输出失败：' .. tostring(err)
    end

    local ok, tree = pcall(chunk)

    if not ok or type(tree) ~= 'table' then
        return nil, 'generateLuaApi 输出不是表：' .. tostring(tree)
    end

    return tree
end

-- 取出 API 树里所有类节点：xhqlua.childs 下 type 非 function 且带 childs 的节点
local function collectClasses(node)
    local result = {}

    for name, child in pairs(node.childs or {}) do
        if type(name) == 'string' and type(child) == 'table'
            and child.type ~= 'function' and type(child.childs) == 'table' then
            result[#result + 1] = { name = name, childs = child.childs }
        end
    end

    table.sort(result, function(a, b) return a.name < b.name end)
    return result
end

-- 按顶层逗号切分，跳过 QMap<QString, QVariant> 这类模板参数里的逗号
local function splitTopLevel(text)
    local items = {}
    local depth = 0
    local start = 1

    for index = 1, #text do
        local ch = text:sub(index, index)

        if ch == '<' then
            depth = depth + 1
        elseif ch == '>' then
            depth = depth - 1
        elseif ch == ',' and depth == 0 then
            items[#items + 1] = text:sub(start, index - 1)
            start = index + 1
        end
    end

    items[#items + 1] = text:sub(start)

    local trimmed = {}

    for _, item in ipairs(items) do
        local cleaned = item:gsub('^%s+', ''):gsub('%s+$', '')

        if cleaned ~= '' then
            trimmed[#trimmed + 1] = cleaned
        end
    end

    return trimmed
end

-- QMetaMethod 签名 "setEnabled(bool)" → 方法名 + 参数类型数组
local function splitSignature(signature)
    local name, argText = tostring(signature):match('^([%w_]+)%s*%((.*)%)$')

    if not name then
        return tostring(signature), {}
    end

    return name, splitTopLevel(argText)
end

-- Qt 类型 → LuaDoc 类型：只做保守映射，认不出的给 any
local function luaDocType(qtType)
    local text = tostring(qtType):gsub('const%s+', ''):gsub('%s+', '')
    local isPointer = text:find('%*') ~= nil
    local t = text:gsub('%*', '')

    if t == '' or t == 'void' then
        return nil
    end

    if luaTypes[t] then
        return t
    end

    if t == 'bool' then
        return 'boolean'
    end

    if t:match('^q?u?int') or t:match('^q?u?long') or t:match('^q?u?short') or t:match('^q?u?char')
        or t == 'float' or t == 'double' or t == 'qreal' or t == 'qsizetype' or t == 'qfloat16' then
        return 'number'
    end

    -- 列表/关联容器映射为 Lua 表
    if t:match('^QStringList') or t:match('^QList') or t:match('^QVector')
        or t:match('^QMap') or t:match('^QHash') then
        return 'table'
    end

    if t:match('^QString') or t:match('^QByteArray') or t:match('^QChar')
        or t:match('^QLatin1String') then
        return 'string'
    end

    if t == 'QVariant' then
        return 'any'
    end

    -- Qt 枚举（Qt::Alignment 等）在 Lua 侧按数值传入
    if t:find('::', 1, true) then
        return 'number'
    end

    if isPointer or t:match('^Q') then
        return 'userdata'
    end

    return 'any'
end

-- 解析 "(QObject*)" 之类的返回类型串
local function parseReturns(returns)
    local text = tostring(returns or ''):match('^%((.*)%)$') or ''
    local result = {}

    for _, item in ipairs(splitTopLevel(text)) do
        local mapped = luaDocType(item)

        if mapped then
            result[#result + 1] = mapped
        end
    end

    return result
end

-- 同一方法名的多个重载按名字归并
local function collectMethods(childs)
    local methods = {}

    for key, info in pairs(childs or {}) do
        if type(info) == 'table' and info.type == 'function' then
            local name, paramTypes = splitSignature(key)
            local signatureText = tostring(key)

            -- 部分键只有方法名（如 ["tr"]），参数从 info.args 里取
            if type(info.args) == 'string' and info.args:find('%(') then
                local argText = info.args:match('^%((.*)%)$')

                if argText then
                    paramTypes = splitTopLevel(argText)
                    signatureText = name .. info.args
                end
            end

            local entry = methods[name]

            if not entry then
                entry = { name = name, overloads = {} }
                methods[name] = entry
            end

            entry.overloads[#entry.overloads + 1] = {
                signature = signatureText,
                paramTypes = paramTypes,
                returns = parseReturns(info.returns),
            }
        end
    end

    return methods
end

local function sortedKeys(tbl)
    local keys = {}

    for key in pairs(tbl) do
        keys[#keys + 1] = key
    end

    table.sort(keys)
    return keys
end

-- 输出单个方法：owner 为补全前缀（类名或全局对象名），separator 为 ':' 或 '.'
local function emitMethod(owner, separator, name, entry)
    local overloads = entry.overloads

    -- 重载取参数最多的一个生成声明，其余写进说明
    local chosen = overloads[1]

    for _, item in ipairs(overloads) do
        if #item.paramTypes > #chosen.paramTypes then
            chosen = item
        end
    end

    local signatures = {}

    for _, item in ipairs(overloads) do
        signatures[#signatures + 1] = item.signature
    end

    table.sort(signatures)

    out[#out + 1] = ('--- %s%s%s'):format(owner, separator, chosen.signature)

    if #signatures > 1 then
        out[#out + 1] = ('--- 重载：%s'):format(table.concat(signatures, '、'))
    end

    local paramNames = {}

    for index, qtType in ipairs(chosen.paramTypes) do
        local paramName = 'arg' .. index
        paramNames[#paramNames + 1] = paramName
        out[#out + 1] = ('---@param %s %s'):format(paramName, luaDocType(qtType) or 'any')
    end

    for _, returnType in ipairs(chosen.returns) do
        out[#out + 1] = ('---@return %s'):format(returnType)
    end

    if #paramNames > 0 then
        out[#out + 1] = ('function %s%s%s(%s) end'):format(
            owner, separator, name, table.concat(paramNames, ', '))
    else
        out[#out + 1] = ('function %s%s%s() end'):format(owner, separator, name)
    end
end

-- 全局表 xhqlua 上的函数（connect/disconnect/tr 等，点调用）
local function emitXhqluaTable(root)
    local methods = collectMethods(root.childs)
    local names = sortedKeys(methods)

    out[#out + 1] = ''
    out[#out + 1] = ('-- 全局表 xhqlua：共 %d 个函数'):format(#names)
    out[#out + 1] = '---@class xhqlua'
    out[#out + 1] = 'xhqlua = xhqlua or {}'

    for _, name in ipairs(names) do
        emitMethod('xhqlua', '.', name, methods[name])
    end
end

-- 全局对象（xhapp/context 等）：类型取自 API 树中的类，取不到就置空
local function emitGlobalObjects(classMap)
    for _, global in ipairs(globalObjects) do
        local childs = global.className and classMap[global.className] or nil
        local methods = childs and collectMethods(childs) or {}
        local names = sortedKeys(methods)

        out[#out + 1] = ''

        if #names > 0 then
            out[#out + 1] = ('-- 全局对象 %s：共 %d 个方法（含继承）'):format(global.name, #names)
            out[#out + 1] = ('---@class %s'):format(global.name)
            out[#out + 1] = ('%s = %s or {}'):format(global.name, global.name)

            for _, name in ipairs(names) do
                emitMethod(global.name, ':', name, methods[name])
            end
        else
            out[#out + 1] = ('-- 全局对象 %s：未取到类型信息，置空'):format(global.name)
            out[#out + 1] = ('---@class %s'):format(global.name)
            out[#out + 1] = ('%s = %s or {}'):format(global.name, global.name)
        end
    end
end

-- 用 API 表生成带注解的存根：xhqlua 表 → 全局对象 → 控件类
local function emitAnnotatedApi(tree)
    local root = tree.xhqlua or tree
    local classList = collectClasses(root)

    if #classList == 0 then
        error('API 表中没有找到任何类节点', 0)
    end

    -- 类名 → childs，供全局对象查类型
    local classMap = {}
    local objectClassNames = {}

    for _, classInfo in ipairs(classList) do
        classMap[classInfo.name] = classInfo.childs
    end

    for _, global in ipairs(globalObjects) do
        if global.className then
            objectClassNames[global.className] = true
        end
    end

    emitXhqluaTable(root)
    emitGlobalObjects(classMap)

    for _, classInfo in ipairs(classList) do
        -- 作为全局对象类型导出的类不再重复声明
        if not objectClassNames[classInfo.name] then
            local shortName = classInfo.name
            local methods = collectMethods(classInfo.childs)
            local names = sortedKeys(methods)

            if #names > 0 then
                out[#out + 1] = ''
                out[#out + 1] = ('-- 共 %d 个方法（含继承），参数类型来自元对象签名'):format(#names)
                out[#out + 1] = ('--- %s 类（由 generateLuaApi 输出转换，仅用于补全）'):format(shortName)
                out[#out + 1] = ('---@class %s'):format(shortName)
                out[#out + 1] = ('%s = %s or {}'):format(shortName, shortName)

                for _, name in ipairs(names) do
                    emitMethod(shortName, ':', name, methods[name])
                end
            end
        end
    end
end

-- 目录不存在时创建：Windows 用 mkdir，macOS/Linux 用 mkdir -p，都能一次建出多级目录
local function writeFile(path, text)
    local file = io.open(path, 'w')

    if not file then
        local outDir = path:match('^(.+)[/\\][^/\\]+$')

        if outDir and outDir ~= '' then
            if package.config:sub(1, 1) == '\\' then
                os.execute(('mkdir "%s" 2>nul'):format((outDir:gsub('/', '\\'))))
            else
                os.execute(('mkdir -p "%s" 2>/dev/null'):format(outDir))
            end

            file = io.open(path, 'w')
        end
    end

    if not file then
        return false
    end

    file:write(text)
    file:close()
    return true
end

-- 流程：generateLuaApi 生成输出 → 落盘原始 API → 转成 API 表 → 生成带注解存根
-- 任一步失败直接报错，不做兜底
local function main()
    local source, sourceError = generateApiSource()

    if not source then
        error(sourceError, 0)
    end

    if not writeFile(rawApiPath, source) then
        error('原始 API 写入失败：' .. rawApiPath, 0)
    end

    print('已生成原始 API：' .. rawApiPath)

    local apiTree, apiError = toApi(source)

    if not apiTree then
        error(apiError, 0)
    end

    emitAnnotatedApi(apiTree)

    if not writeFile(stubPath, table.concat(out, '\n')) then
        error('存根写入失败：' .. stubPath, 0)
    end

    print(('已导出 %d 行到 %s'):format(#out, stubPath))
end

main()
