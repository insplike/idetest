///输出面板：接收宿主日志与运行输出，双通道（输出 / 运行）共享展示设置
const STORAGE_KEY = 'monacoedit.output';
const MAX_LINES = 5000;

const DEFAULTS = {
    fontSize: 13,
    wrap: false,
    timestamp: true,
    level: 'all',
    height: 200,
    channel: 'output',
};

///级别过滤：all 全部，info 信息及以上，warn 警告及以上，error 仅错误
const LEVEL_RANK = { debug: 0, info: 1, warn: 2, error: 3, fatal: 4 };

export function createOutputPanel(root)
{
    let settings = loadSettings();
    let activeChannel = settings.channel === 'run' ? 'run' : 'output';

    ///查询关键词：小写保存，做不区分大小写的包含匹配（不持久化）
    ///查询只高亮、不过滤，保留全部输出，可上一个/下一个跳转
    let searchQuery = '';
    let searchTimer = 0;
    ///当前通道的命中片段（mark）与当前定位下标
    let matchEls = [];
    let matchIndex = -1;

    root.innerHTML = ''
        + '<div class="output-resizer"></div>'
        + '<div class="output-header">'
        + '  <button class="output-channel" data-channel="output" type="button">输出</button>'
        + '  <button class="output-channel" data-channel="run" type="button">运行</button>'
        + '  <span class="output-spacer"></span>'
        + '  <input class="output-search" type="text" placeholder="输出查询" spellcheck="false" />'
        + '  <button class="output-btn output-nav" data-action="prev" title="上一个匹配 (Shift+Enter)">&uarr;</button>'
        + '  <button class="output-btn output-nav" data-action="next" title="下一个匹配 (Enter)">&darr;</button>'
        + '  <span class="output-search-count" title="当前 / 匹配总数"></span>'
        + '  <button class="output-btn" data-action="clear" title="清空当前通道">清空</button>'
        + '  <button class="output-btn" data-action="settings" title="输出设置">设置</button>'
        + '  <button class="output-btn" data-action="close" title="关闭面板">&times;</button>'
        + '</div>'
        + '<div class="output-lines" data-channel="output"></div>'
        + '<div class="output-lines hidden" data-channel="run"></div>'
        + '<div class="output-settings" hidden>'
        + '  <div class="output-setting-row"><label class="output-setting-label" for="output-font-size">字号</label>'
        + '    <select class="output-select" id="output-font-size" data-setting="fontSize">'
        + '      <option value="12">12</option><option value="13">13</option>'
        + '      <option value="14">14</option><option value="16">16</option>'
        + '    </select></div>'
        + '  <label><input type="checkbox" data-setting="wrap" />自动换行</label>'
        + '  <label><input type="checkbox" data-setting="timestamp" />显示时间戳</label>'
        + '  <div class="output-setting-row"><label class="output-setting-label" for="output-level">级别</label>'
        + '    <select class="output-select" id="output-level" data-setting="level">'
        + '      <option value="all">全部</option><option value="info">信息及以上</option>'
        + '      <option value="warn">警告及以上</option><option value="error">仅错误</option>'
        + '    </select></div>'
        + '</div>';

    ///两个通道各自维护记录与容器：隐藏通道继续缓存，切回来能看到完整历史
    const channels = {
        output: {
            records: [],
            el: root.querySelector('.output-lines[data-channel="output"]'),
        },
        run: {
            records: [],
            el: root.querySelector('.output-lines[data-channel="run"]'),
        },
    };

    const channelButtons = Array.from(root.querySelectorAll('.output-channel'));
    const settingsEl = root.querySelector('.output-settings');
    const resizerEl = root.querySelector('.output-resizer');
    const searchInput = root.querySelector('.output-search');
    const searchCountEl = root.querySelector('.output-search-count');
    const prevBtn = root.querySelector('.output-nav[data-action="prev"]');
    const nextBtn = root.querySelector('.output-nav[data-action="next"]');

    function applySettings()
    {
        for(const channel of Object.values(channels))
        {
            channel.el.style.fontSize = `${settings.fontSize}px`;
            channel.el.classList.toggle('wrap', settings.wrap);
        }

        root.style.height = `${settings.height}px`;

        for(const input of settingsEl.querySelectorAll('input[data-setting]'))
        {
            input.checked = !! settings[input.dataset.setting];
        }

        for(const select of settingsEl.querySelectorAll('select[data-setting]'))
        {
            select.value = String(settings[select.dataset.setting]);
        }

        syncChannelButtons();
    }

    function syncChannelButtons()
    {
        for(const button of channelButtons)
        {
            button.classList.toggle('active', button.dataset.channel === activeChannel);
        }

        for(const [name, channel] of Object.entries(channels))
        {
            channel.el.classList.toggle('hidden', name !== activeChannel);
        }
    }

    function saveSettings()
    {
        try
        {
            localStorage.setItem(STORAGE_KEY, JSON.stringify(settings));
        }
        catch(error)
        {
            /* 存储不可用时仅本次会话生效 */
        }
    }

    function loadSettings()
    {
        try
        {
            const saved = JSON.parse(localStorage.getItem(STORAGE_KEY) || '{}');
            return { ...DEFAULTS, ...saved };
        }
        catch(error)
        {
            return { ...DEFAULTS };
        }
    }

    function passesFilter(level)
    {
        if(settings.level === 'all')
        {
            return true;
        }

        return (LEVEL_RANK[level] ?? 1) >= LEVEL_RANK[settings.level];
    }

    ///收集当前通道里的命中片段（按 DOM 顺序），用于计数与上一个/下一个跳转
    ///reset 为真时定位到首个命中；否则尽量保留当前下标
    function refreshMatches(reset)
    {
        const el = channels[activeChannel].el;
        matchEls = searchQuery ? Array.from(el.querySelectorAll('mark.output-hit')) : [];

        if(reset || matchIndex >= matchEls.length)
        {
            matchIndex = matchEls.length ? 0 : -1;
        }

        updateMatchState();

        if(reset && matchIndex >= 0)
        {
            focusMatch(false);
        }
    }

    ///刷新计数文案与上一个/下一个按钮可用状态，并标记当前命中
    function updateMatchState()
    {
        for(let i = 0; i < matchEls.length; i++)
        {
            matchEls[i].classList.toggle('active', i === matchIndex);
        }

        if(! searchQuery)
        {
            searchCountEl.textContent = '';
        }
        else if(matchEls.length === 0)
        {
            searchCountEl.textContent = '0/0';
        }
        else
        {
            searchCountEl.textContent = `${matchIndex + 1}/${matchEls.length}`;
        }

        const disabled = matchEls.length === 0;
        if(prevBtn)
        {
            prevBtn.disabled = disabled;
        }
        if(nextBtn)
        {
            nextBtn.disabled = disabled;
        }
    }

    ///把当前命中滚动到面板可视区中间
    function focusMatch(smooth)
    {
        const mark = matchEls[matchIndex];
        if(! mark)
        {
            return;
        }

        mark.scrollIntoView({ block: 'center', inline: 'nearest', behavior: smooth ? 'smooth' : 'auto' });
    }

    ///上一个/下一个：越界时环绕
    function stepMatch(delta)
    {
        if(matchEls.length === 0)
        {
            return;
        }

        matchIndex = (matchIndex + delta + matchEls.length) % matchEls.length;
        updateMatchState();
        focusMatch(true);
    }

    function renderLine(name, data, atBottom)
    {
        const el = channels[name].el;
        const line = document.createElement('div');
        line.className = `output-line level-${data.level || 'info'}`;

        if(settings.timestamp && data.time)
        {
            const time = document.createElement('span');
            time.className = 'output-time';
            time.textContent = data.time;
            line.appendChild(time);
        }

        const text = document.createElement('span');

        ///有检索词时把命中片段包成 mark，便于快速定位
        if(searchQuery)
        {
            const source = data.text || '';
            const lower = source.toLowerCase();
            let from = 0;
            let index = lower.indexOf(searchQuery);

            while(index !== -1)
            {
                if(index > from)
                {
                    text.appendChild(document.createTextNode(source.slice(from, index)));
                }

                const hit = document.createElement('mark');
                hit.className = 'output-hit';
                hit.textContent = source.slice(index, index + searchQuery.length);
                text.appendChild(hit);

                from = index + searchQuery.length;
                index = lower.indexOf(searchQuery, from);
            }

            if(from < source.length)
            {
                text.appendChild(document.createTextNode(source.slice(from)));
            }
        }
        else
        {
            text.textContent = data.text || '';
        }

        line.appendChild(text);

        el.appendChild(line);

        if(atBottom)
        {
            el.scrollTop = el.scrollHeight;
        }
    }

    function appendTo(name, data)
    {
        if(! data)
        {
            return;
        }

        const channel = channels[name];

        ///所有级别都保留在记录里，切换过滤级别时才能重新显示
        channel.records.push(data);
        while(channel.records.length > MAX_LINES)
        {
            channel.records.shift();
        }

        if(! passesFilter(data.level))
        {
            return;
        }

        ///只有停在底部时才自动跟随，避免打断向上翻阅
        const atBottom = channel.el.scrollHeight - channel.el.scrollTop
            - channel.el.clientHeight < 40;

        ///记录溢出时同步移除最早的可见行
        while(channel.el.childElementCount >= MAX_LINES)
        {
            channel.el.removeChild(channel.el.firstElementChild);
        }

        renderLine(name, data, atBottom);

        ///流式新增输出时若有关键词，同步刷新命中集合（保留当前定位）
        if(searchQuery)
        {
            refreshMatches(false);
        }
    }

    ///按当前级别过滤重绘指定通道（不传则两个通道都重绘），查询只高亮不过滤
    function rerender(name)
    {
        const names = name ? [name] : Object.keys(channels);

        for(const key of names)
        {
            const channel = channels[key];
            channel.el.innerHTML = '';

            for(const record of channel.records)
            {
                if(passesFilter(record.level))
                {
                    renderLine(key, record, false);
                }
            }

            channel.el.scrollTop = channel.el.scrollHeight;
        }
    }

    ///切换到指定通道（面板保持当前显隐状态）
    function switchChannel(name)
    {
        activeChannel = name === 'run' ? 'run' : 'output';
        settings.channel = activeChannel;
        saveSettings();
        syncChannelButtons();
        refreshMatches(true);

        ///有查询时停在首个命中，否则回到底部跟随最新输出
        if(! searchQuery)
        {
            channels[activeChannel].el.scrollTop = channels[activeChannel].el.scrollHeight;
        }
    }

    ///展开面板并切到指定通道（运行开始时用）
    function show(name)
    {
        if(name)
        {
            switchChannel(name);
        }

        root.hidden = false;
        settingsEl.hidden = true;
        channels[activeChannel].el.scrollTop = channels[activeChannel].el.scrollHeight;
    }

    ///日志通道（宿主 log.append）
    function append(data)
    {
        appendTo('output', data);
    }

    ///运行通道：单条记录
    function appendRun(data)
    {
        appendTo('run', data);
    }

    ///运行通道：把宿主推送的一段文本按行拆成多条记录，stderr 标红
    function appendRunLines(stream, text)
    {
        const level = stream === 'stderr' ? 'error' : 'info';
        const parts = String(text ?? '').split(/\r?\n/);

        if(parts.length > 1 && parts[parts.length - 1] === '')
        {
            parts.pop();
        }

        for(const part of parts)
        {
            appendTo('run', { level, text: part });
        }
    }

    ///清空指定通道（默认当前通道）
    function clear(name)
    {
        const target = channels[name] || channels[activeChannel];
        target.records.length = 0;
        target.el.innerHTML = '';
        refreshMatches(true);
    }

    function toggle(force, channel)
    {
        const hidden = typeof force === 'boolean' ? force : ! root.hidden;

        if(channel)
        {
            switchChannel(channel);
        }

        root.hidden = hidden;
        settingsEl.hidden = true;

        if(! hidden)
        {
            channels[activeChannel].el.scrollTop = channels[activeChannel].el.scrollHeight;
        }
    }

    root.querySelector('.output-header').addEventListener('click', (event) =>
    {
        const dataset = event.target.dataset || {};

        if(dataset.channel)
        {
            switchChannel(dataset.channel);
            return;
        }

        const action = dataset.action;
        if(action === 'clear')
        {
            clear();
        }
        else if(action === 'prev')
        {
            stepMatch(-1);
        }
        else if(action === 'next')
        {
            stepMatch(1);
        }
        else if(action === 'settings')
        {
            settingsEl.hidden = ! settingsEl.hidden;
        }
        else if(action === 'close')
        {
            toggle(true);
        }
    });

    ///查询输入：短延迟合并连续按键，避免逐键重绘大量历史记录
    searchInput.addEventListener('input', () =>
    {
        window.clearTimeout(searchTimer);
        searchTimer = window.setTimeout(() =>
        {
            searchQuery = searchInput.value.trim().toLowerCase();
            rerender();
            ///重绘后命中集合已变，定位到首个命中
            refreshMatches(true);
        }, 120);
    });

    ///回车下一个、Shift+回车上一个、Esc 清空并退出查询
    searchInput.addEventListener('keydown', (event) =>
    {
        if(event.key === 'Enter')
        {
            event.preventDefault();
            event.stopPropagation();
            stepMatch(event.shiftKey ? -1 : 1);
            return;
        }

        if(event.key !== 'Escape')
        {
            return;
        }

        event.stopPropagation();
        window.clearTimeout(searchTimer);
        searchInput.value = '';
        searchQuery = '';
        rerender();
        refreshMatches(true);
        searchInput.blur();
    });

    ///复选框：自动换行 / 时间戳；下拉：字号 / 级别
    settingsEl.addEventListener('change', (event) =>
    {
        const input = event.target;
        const key = input.dataset.setting;
        if(! key)
        {
            return;
        }

        if(input.tagName === 'SELECT')
        {
            settings[key] = key === 'fontSize' ? Number(input.value) : input.value;
            saveSettings();
            applySettings();

            ///级别变化后重新过滤已有记录
            if(key === 'level')
            {
                rerender();
                refreshMatches(false);
            }
            return;
        }

        if(input.type !== 'checkbox')
        {
            return;
        }

        settings[key] = input.checked;
        saveSettings();
        applySettings();

        ///时间戳显隐后历史记录需要重绘
        if(key === 'timestamp')
        {
            rerender();
            refreshMatches(false);
        }
    });

    ///上下拖拽调整面板高度：限制在 80px 到窗口 70% 之间，松手后记住高度
    let dragStartY = 0;
    let dragStartHeight = 0;
    let resizing = false;

    resizerEl.addEventListener('mousedown', (event) =>
    {
        resizing = true;
        dragStartY = event.clientY;
        dragStartHeight = root.offsetHeight;
        document.body.classList.add('resizing-v');
        event.preventDefault();
    });

    document.addEventListener('mousemove', (event) =>
    {
        if(! resizing)
        {
            return;
        }

        const next = dragStartHeight - (event.clientY - dragStartY);
        const max = Math.max(120, Math.round(window.innerHeight * 0.7));
        root.style.height = `${Math.min(Math.max(next, 80), max)}px`;
    });

    document.addEventListener('mouseup', () =>
    {
        if(! resizing)
        {
            return;
        }

        resizing = false;
        document.body.classList.remove('resizing-v');
        settings.height = root.offsetHeight;
        saveSettings();
    });

    applySettings();

    ///初始无查询时把上一个/下一个置为不可用
    updateMatchState();

    return {
        append,
        appendRun,
        appendRunLines,
        show,
        clear,
        toggle,
        isVisible: () => ! root.hidden,
        activeChannel: () => activeChannel,
    };
}
