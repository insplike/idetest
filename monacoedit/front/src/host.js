///宿主通信层：cefQuery 请求/应答封装 + 宿主事件订阅
///协议：window.cefQuery({ request: JSON.stringify({ methodname, params: [{ seq, ... }] }) })
///应答：{ ok: true, result } / { ok: false, error: { code, message } }

const listeners = new Set();
let querySeq = 0;
let eventQueryId = null;
let retryTimer = null;

///宿主调用失败（业务错误或通道错误），code 与 C++ 侧保持一致
export class HostError extends Error
{
    constructor(message, code)
    {
        super(message);
        this.name = 'HostError';
        this.code = code;
    }
}

export function isHostAvailable()
{
    return typeof window.cefQuery === 'function';
}

///发起一次普通请求（非持久），返回 result 对象
export function request(methodname, params = {})
{
    return new Promise((resolve, reject) =>
    {
        if(! isHostAvailable())
        {
            reject(new HostError('宿主 cefQuery 不可用（请通过 C++ 宿主打开页面）', 'E_NO_HOST'));
            return;
        }

        const seq = ++querySeq;
        window.cefQuery({
            request: JSON.stringify({ methodname, params: [{ seq, ...params }] }),
            onSuccess: (response) =>
            {
                let body = null;
                try
                {
                    body = JSON.parse(response);
                }
                catch(error)
                {
                    reject(new HostError(`应答不是合法 JSON: ${response}`, 'E_BAD_RESPONSE'));
                    return;
                }

                if(body && body.ok)
                {
                    resolve(body.result || {});
                    return;
                }

                const detail = (body && body.error) || {};
                reject(new HostError(detail.message || '请求失败', detail.code || 'E_FAIL'));
            },
            onFailure: (code, message) =>
            {
                reject(new HostError(message || 'cefQuery 调用失败', `E_QUERY_${code}`));
            },
        });
    });
}

///订阅宿主推送事件；事件为持久查询，每个事件回一次 onSuccess
export function listenEvents(handler)
{
    listeners.add(handler);
    ensureEventChannel();
}

function dispatchEvent(event)
{
    listeners.forEach((handler) =>
    {
        try
        {
            handler(event);
        }
        catch(error)
        {
            console.error('事件处理失败', error);
        }
    });
}

function ensureEventChannel()
{
    if(eventQueryId !== null || ! isHostAvailable() || listeners.size === 0)
    {
        return;
    }

    const seq = ++querySeq;
    eventQueryId = seq;

    window.cefQuery({
        request: JSON.stringify({ methodname: 'event.listen', params: [{ seq }] }),
        persistent: true,
        onSuccess: (response) =>
        {
            let body = null;
            try
            {
                body = JSON.parse(response);
            }
            catch(error)
            {
                console.error('事件通道应答不是合法 JSON', response);
                return;
            }

            if(body && body.type)
            {
                dispatchEvent(body);
            }
        },
        onFailure: (code, message) =>
        {
            console.warn('事件通道断开', code, message);
            eventQueryId = null;
            scheduleReconnect();
        },
    });
}

function scheduleReconnect()
{
    if(retryTimer !== null || listeners.size === 0)
    {
        return;
    }

    retryTimer = setTimeout(() =>
    {
        retryTimer = null;
        ensureEventChannel();
    }, 1000);
}
