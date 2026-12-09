///设置面板：主题分组下的「颜色主题」入口，点击弹出命令面板式的主题选择列表
import { createQuickPick } from './quickpick.js';

const STORAGE_KEY = 'monacoedit.theme';

///可选主题：id 直接对应 Monaco 内置主题名
const THEMES = [
    { id: 'vs-dark', label: '深色（Default Dark+）', swatch: '#1e1e1e' },
    { id: 'vs', label: '浅色（Default Light+）', swatch: '#ffffff' },
    { id: 'hc-black', label: '高对比（Default High Contrast）', swatch: '#000000' },
];

function themeById(themeId)
{
    return THEMES.find((theme) => theme.id === themeId) || THEMES[0];
}

///读取上次选择的主题，非法值回退深色
export function loadTheme()
{
    const saved = localStorage.getItem(STORAGE_KEY);
    return THEMES.some((theme) => theme.id === saved) ? saved : THEMES[0].id;
}

export function createSettingsPanel(container, options = {})
{
    container.classList.add('settings-panel');

    const header = document.createElement('div');
    header.className = 'settings-header';
    header.textContent = '设置';
    container.appendChild(header);

    const body = document.createElement('div');
    body.className = 'settings-body';
    container.appendChild(body);

    ///分组：标题可折叠
    const section = document.createElement('div');
    section.className = 'settings-section';

    const toggle = document.createElement('button');
    toggle.type = 'button';
    toggle.className = 'settings-section-toggle';
    toggle.innerHTML = '<span class="settings-arrow">▾</span><span>主题</span>';

    const content = document.createElement('div');
    content.className = 'settings-section-body';

    section.append(toggle, content);
    body.appendChild(section);

    toggle.addEventListener('click', () =>
    {
        const collapsed = content.classList.toggle('hidden');
        toggle.querySelector('.settings-arrow').textContent = collapsed ? '▸' : '▾';
    });

    ///「颜色主题」入口：右侧显示当前主题，点击弹出命令面板式的快速选择
    const item = document.createElement('button');
    item.type = 'button';
    item.className = 'settings-item';
    item.title = '选择颜色主题';

    const swatch = document.createElement('span');
    swatch.className = 'settings-item-swatch';

    const label = document.createElement('span');
    label.className = 'settings-item-label';
    label.textContent = '颜色主题';

    const value = document.createElement('span');
    value.className = 'settings-item-value';

    const arrow = document.createElement('span');
    arrow.className = 'settings-item-arrow';
    arrow.textContent = '›';

    item.append(swatch, label, value, arrow);
    content.appendChild(item);

    const quickPick = createQuickPick();
    let currentId = loadTheme();

    ///同步入口上的色块与当前主题文字
    function renderItem()
    {
        const theme = themeById(currentId);
        swatch.style.background = theme.swatch;
        value.textContent = theme.label;
    }

    function select(themeId, persist)
    {
        currentId = themeId;
        renderItem();

        if(persist)
        {
            localStorage.setItem(STORAGE_KEY, themeId);
        }

        if(options.onChange)
        {
            options.onChange(themeId);
        }
    }

    ///弹出主题列表：当前主题预先选中，选中后立即生效并持久化
    function openPicker()
    {
        quickPick.open(
            {
                placeholder: '选择颜色主题（Esc 取消）',
                items: THEMES.map((theme) => ({
                    label: theme.label,
                    swatch: theme.swatch,
                    current: theme.id === currentId,
                    themeId: theme.id,
                })),
            },
            (picked) =>
            {
                if(picked && picked.themeId)
                {
                    select(picked.themeId, true);
                }
            });
    }

    item.addEventListener('click', openPicker);

    ///面板创建时把已保存的主题再应用一次，保证界面与选择一致
    select(currentId, false);
}
