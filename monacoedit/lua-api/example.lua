---示例语言 API 存根：放在 <exe>/lua-api/*.lua 或 <工程>/.monacoedit/lua-api/*.lua
---启动与 lsp.reloadApi 时扫描，供补全 / 悬停 / 签名使用

---@class HttpClient
---@field timeout number 超时时间（毫秒）
---@field baseUrl string 请求前缀
local HttpClient = {}

---发起 GET 请求
---@param url string 请求地址
---@param headers table 请求头，可为 nil
---@return string body 响应正文
---@return number status HTTP 状态码
function HttpClient:get(url, headers)
end

---发起 POST 请求
---@param url string 请求地址
---@param body string 请求正文
---@return string response 响应正文
function HttpClient:post(url, body)
end

---输出日志到宿主输出面板
---@param message string 日志内容
---@param level string 级别：info / warn / error
---@return nil
function printLog(message, level)
end

return HttpClient
