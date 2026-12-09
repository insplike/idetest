///已打开编辑器切换器：点击标签栏右侧按钮，列出全部标签并切换
import { setiGlyphHtml } from './seti.js';
import { detectLanguage } from './language.js';

export function createEditorsPicker(button, { getState, onSelect } = {})
{
    let menu = null;

    function closeMenu()
    {
        if(menu)
        {
            menu.remove();
            menu = null;
        }
    }

    function makeRow(item, active)
    {
        const row = document.createElement('button');
        row.type = 'button';
        row.className = 'breadcrumb-option editor-picker-option';
        row.dataset.id = item.id;
        row.classList.toggle('active', item.id === active);

        const icon = document.createElement('span');
        icon.className = 'tree-item-icon';
        icon.innerHTML = setiGlyphHtml(item.name, detectLanguage(item.name));
        row.appendChild(icon);

        const label = document.createElement('span');
        label.className = 'breadcrumb-option-label';
        label.textContent = item.name;
        row.appendChild(label);

        ///未保存修改的标签标一个点，与标签栏保持一致
        if(item.dirty)
        {
            const dirty = document.createElement('span');
            dirty.className = 'editor-picker-dirty';
            dirty.textContent = '●';
            row.appendChild(dirty);
        }

        if(item.path)
        {
            const pathLabel = document.createElement('span');
            pathLabel.className = 'editor-picker-path';
            pathLabel.textContent = item.path;
            row.appendChild(pathLabel);
        }

        row.addEventListener('click', (event) =>
        {
            event.preventDefault();
            event.stopPropagation();

            if(onSelect)
            {
                onSelect(item.id);
            }

            ///常驻模式：选中后不收起，只刷新高亮，方便连续切换
            refreshActive();
        });

        return row;
    }

    ///同步下拉里当前激活标签的高亮（常驻时不重建列表）
    function refreshActive()
    {
        if(! menu)
        {
            return;
        }

        const state = getState ? getState() : { active: '' };
        menu.querySelectorAll('.editor-picker-option').forEach((row) =>
        {
            row.classList.toggle('active', row.dataset.id === state.active);
        });
    }

    function open()
    {
        ///再次点击按钮时收起
        if(menu)
        {
            closeMenu();
            return;
        }

        const state = getState ? getState() : { tabs: [], active: '' };
        if(! state.tabs || state.tabs.length === 0)
        {
            return;
        }

        const body = document.createElement('div');
        body.className = 'breadcrumb-options';

        state.tabs.forEach((item) =>
        {
            body.appendChild(makeRow(item, state.active));
        });

        menu = document.createElement('div');
        menu.className = 'breadcrumb-menu editor-picker-menu';
        menu.appendChild(body);
        document.body.appendChild(menu);

        ///右对齐按钮下沿，避免超出窗口右侧
        const rect = button.getBoundingClientRect();
        menu.style.right = `${Math.max(4, window.innerWidth - rect.right)}px`;
        menu.style.top = `${Math.min(rect.bottom + 2, window.innerHeight - 40)}px`;
    }

    function onButtonClick(event)
    {
        event.preventDefault();
        event.stopPropagation();
        open();
    }

    function onDocumentMouseDown(event)
    {
        if(menu && ! menu.contains(event.target) && ! button.contains(event.target))
        {
            closeMenu();
        }
    }

    function onDocumentKeyDown(event)
    {
        if(event.key === 'Escape')
        {
            closeMenu();
        }
    }

    button.addEventListener('click', onButtonClick);
    document.addEventListener('mousedown', onDocumentMouseDown);
    document.addEventListener('keydown', onDocumentKeyDown);

    ///销毁：移除按钮与全局监听，并收起菜单（编辑组合并时调用）
    function destroy()
    {
        closeMenu();
        button.removeEventListener('click', onButtonClick);
        document.removeEventListener('mousedown', onDocumentMouseDown);
        document.removeEventListener('keydown', onDocumentKeyDown);
    }

    return { destroy };
}
