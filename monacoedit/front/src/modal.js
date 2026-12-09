///轻量模态框：CEF 下 window.prompt/confirm 可能被拦截，统一用 DOM 实现
function openModal({ title, message, input, details, okText, buttons })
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

        ///自定义按钮组（如删除确认的三个动作）；未提供时使用默认的取消/确定
        const defs = Array.isArray(buttons) && buttons.length > 0
            ? buttons
            : [
                { label: '取消', value: null, kind: 'cancel', hidden: !! details },
                { label: okText || '确定', value: true, kind: 'ok' },
            ];

        const buttonElements = [];

        defs.forEach((def) =>
        {
            const button = document.createElement('button');
            button.type = 'button';
            button.className = def.kind === 'ok' ? 'modal-ok' : (def.kind === 'danger' ? 'modal-danger' : 'modal-cancel');
            button.textContent = def.label || '';
            button.style.display = def.hidden ? 'none' : '';
            button.addEventListener('click', () =>
            {
                finish(inputElement && def.kind === 'ok' ? inputElement.value.trim() : def.value);
            });
            actions.appendChild(button);
            buttonElements.push({ def, button });
        });

        const okEntry = buttonElements.find((item) => item.def.kind === 'ok') || buttonElements[0];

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
            else if(event.key === 'Enter' && okEntry)
            {
                okEntry.button.click();
            }
        }

        ///只允许通过按钮或 Esc 关闭：点击遮罩（例如切回编辑器）不应误关提示框
        document.addEventListener('keydown', onKey);

        document.body.appendChild(overlay);

        if(inputElement)
        {
            inputElement.focus();
            inputElement.select();
        }
        else if(okEntry)
        {
            okEntry.button.focus();
        }
    });
}

///文本输入：确认返回去首尾空格的字符串，取消返回 null
export function promptText({ title = '', message, value = '' })
{
    return openModal({ title, message, input: { value } })
        .then((result) => (typeof result === 'string' ? result : null));
}

///确认框：确认返回 true；okText 可自定义确认按钮文案
export function confirmAction({ title = '确认', message = '', okText = '' })
{
    return openModal({ title, message, okText }).then((result) => result === true);
}

///删除确认框：取消返回 null，“移入回收站”返回 'trash'，“完全删除”返回 'delete'
export function confirmDelete({ title = '删除', message = '' })
{
    return openModal({
        title,
        message,
        buttons: [
            { label: '取消', value: null, kind: 'cancel' },
            { label: '移入回收站', value: 'trash', kind: 'ok' },
            { label: '完全删除', value: 'delete', kind: 'danger' },
        ],
    });
}

///复制冲突确认框：取消返回 null，“保留两者”返回 'keep'，“替换”返回 'replace'
export function confirmReplace({ title = '文件已存在', message = '' })
{
    return openModal({
        title,
        message,
        buttons: [
            { label: '取消', value: null, kind: 'cancel' },
            { label: '保留两者', value: 'keep', kind: 'ok' },
            { label: '替换', value: 'replace', kind: 'danger' },
        ],
    });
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
