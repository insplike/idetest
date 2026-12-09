///轻量模态框：CEF 下 window.prompt/confirm 可能被拦截，统一用 DOM 实现
function openModal({ title, message, input, details })
{
    return new Promise((resolve) =>
    {
        const overlay = document.createElement('div');
        overlay.className = 'modal-overlay';

        const panel = document.createElement('div');
        panel.className = 'modal-panel';
        overlay.appendChild(panel);

        const heading = document.createElement('div');
        heading.className = 'modal-title';
        heading.textContent = title || '';
        panel.appendChild(heading);

        if(message !== undefined)
        {
            const text = document.createElement('div');
            text.className = 'modal-message';
            text.textContent = message;
            panel.appendChild(text);
        }

        let inputElement = null;
        if(input)
        {
            inputElement = document.createElement('input');
            inputElement.className = 'modal-input';
            inputElement.type = 'text';
            inputElement.value = input.value || '';
            panel.appendChild(inputElement);
        }

        ///多行“标签 - 值”信息（关于对话框）
        if(Array.isArray(details) && details.length > 0)
        {
            const list = document.createElement('div');
            list.className = 'modal-details';

            details.forEach((row) =>
            {
                const line = document.createElement('div');
                line.className = 'modal-detail-row';

                const label = document.createElement('span');
                label.className = 'modal-detail-label';
                label.textContent = row.label || '';

                const value = document.createElement('span');
                value.className = 'modal-detail-value';
                value.textContent = row.value || '';

                line.appendChild(label);
                line.appendChild(value);
                list.appendChild(line);
            });

            panel.appendChild(list);
        }

        const actions = document.createElement('div');
        actions.className = 'modal-actions';
        panel.appendChild(actions);

        const cancel = document.createElement('button');
        cancel.className = 'modal-cancel';
        cancel.type = 'button';
        cancel.textContent = '取消';
        ///纯信息展示没有“取消”语义
        cancel.style.display = details ? 'none' : '';
        actions.appendChild(cancel);

        const ok = document.createElement('button');
        ok.className = 'modal-ok';
        ok.type = 'button';
        ok.textContent = '确定';
        actions.appendChild(ok);

        function finish(result)
        {
            document.removeEventListener('keydown', onKey);
            overlay.remove();
            resolve(result);
        }

        function onKey(event)
        {
            if(event.key === 'Escape')
            {
                finish(null);
            }
            else if(event.key === 'Enter')
            {
                ok.click();
            }
        }

        cancel.addEventListener('click', () => finish(null));
        ok.addEventListener('click', () =>
        {
            finish(inputElement ? inputElement.value.trim() : true);
        });
        ///只允许通过按钮或 Esc 关闭：点击遮罩（例如切回编辑器）不应误关提示框
        document.addEventListener('keydown', onKey);

        document.body.appendChild(overlay);

        if(inputElement)
        {
            inputElement.focus();
            inputElement.select();
        }
        else
        {
            ok.focus();
        }
    });
}

///文本输入：确认返回去首尾空格的字符串，取消返回 null
export function promptText({ title = '', message, value = '' })
{
    return openModal({ title, message, input: { value } })
        .then((result) => (typeof result === 'string' ? result : null));
}

///确认框：确认返回 true
export function confirmAction({ title = '确认', message = '' })
{
    return openModal({ title, message }).then((result) => result === true);
}

///提示框：只有一个确定按钮
export function alertMessage({ title = '提示', message = '' })
{
    return openModal({ title, message });
}

///信息框：以“标签 - 值”多行形式展示（关于对话框使用）
export function alertDetails({ title = '关于', details = [] })
{
    return openModal({ title, details });
}
