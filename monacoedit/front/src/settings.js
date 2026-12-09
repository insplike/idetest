///设置面板：主题分组下的「颜色主题」入口，点击弹出命令面板式的主题选择列表
import { createQuickPick } from './quickpick.js';

const STORAGE_KEY = 'monacoedit.theme';

///可选主题：id 为 Monaco 主题名（内置或 defineColorThemes 注册的自定义主题）
///ui 决定界面外壳配色（dark/light/hc），与编辑器主题分开映射
const THEMES = [
    { id: 'vs-dark', label: '深色（Default Dark+）', swatch: '#1e1e1e', ui: 'dark' },
    { id: 'vs', label: '浅色（Default Light+）', swatch: '#ffffff', ui: 'light' },
    { id: 'hc-black', label: '高对比（Default High Contrast）', swatch: '#000000', ui: 'hc' },
    { id: 'monokai', label: 'Monokai（经典）', swatch: '#272822', ui: 'dark' },
    { id: 'dracula', label: 'Dracula（吸血鬼）', swatch: '#282a36', ui: 'dark' },
    { id: 'one-dark', label: 'One Dark（Atom 经典）', swatch: '#282c34', ui: 'dark' },
    { id: 'nord', label: 'Nord（极地）', swatch: '#2e3440', ui: 'dark' },
    { id: 'gruvbox-dark', label: 'Gruvbox Dark（复古）', swatch: '#282828', ui: 'dark' },
    { id: 'solarized-dark', label: 'Solarized Dark（日晒深色）', swatch: '#002b36', ui: 'dark' },
    { id: 'solarized-light', label: 'Solarized Light（日晒浅色）', swatch: '#fdf6e3', ui: 'light' },
    { id: 'github-light', label: 'GitHub Light（清爽浅色）', swatch: '#ffffff', ui: 'light' },
    { id: 'qt-light', label: 'Qt Light（Qt 浅色）', swatch: '#efefef', ui: 'light' },
];

///自定义经典主题的编辑器配色与语法色
const CUSTOM_THEMES = [
    {
        id: 'monokai',
        base: 'vs-dark',
        colors: { bg: '#272822', fg: '#f8f8f2', line: '#90908a', selection: '#49483e', highlight: '#3e3d32', widget: '#1f201b' },
        tokens: { keyword: '#f92672', string: '#e6db74', number: '#ae81ff', comment: '#75715e', type: '#66d9ef', func: '#a6e22e', variable: '#f8f8f2', attribute: '#a6e22e', tag: '#f92672', regexp: '#e6db74', operator: '#f92672' },
    },
    {
        id: 'dracula',
        base: 'vs-dark',
        colors: { bg: '#282a36', fg: '#f8f8f2', line: '#6272a4', selection: '#44475a', highlight: '#44475a', widget: '#21222c' },
        tokens: { keyword: '#ff79c6', string: '#f1fa8c', number: '#bd93f9', comment: '#6272a4', type: '#8be9fd', func: '#50fa7b', variable: '#f8f8f2', attribute: '#50fa7b', tag: '#ff79c6', regexp: '#f1fa8c', operator: '#ff79c6' },
    },
    {
        id: 'one-dark',
        base: 'vs-dark',
        colors: { bg: '#282c34', fg: '#abb2bf', line: '#4b5263', selection: '#3e4451', highlight: '#2c313c', widget: '#21252b' },
        tokens: { keyword: '#c678dd', string: '#98c379', number: '#d19a66', comment: '#5c6370', type: '#e5c07b', func: '#61afef', variable: '#e06c75', attribute: '#d19a66', tag: '#e06c75', regexp: '#98c379', operator: '#56b6c2' },
    },
    {
        id: 'nord',
        base: 'vs-dark',
        colors: { bg: '#2e3440', fg: '#d8dee9', line: '#4c566a', selection: '#434c5e', highlight: '#3b4252', widget: '#272c36' },
        tokens: { keyword: '#81a1c1', string: '#a3be8c', number: '#b48ead', comment: '#616e88', type: '#8fbcbb', func: '#88c0d0', variable: '#d8dee9', attribute: '#8fbcbb', tag: '#81a1c1', regexp: '#ebcb8b', operator: '#81a1c1' },
    },
    {
        id: 'gruvbox-dark',
        base: 'vs-dark',
        colors: { bg: '#282828', fg: '#ebdbb2', line: '#7c6f64', selection: '#504945', highlight: '#3c3836', widget: '#1d2021' },
        tokens: { keyword: '#fb4934', string: '#b8bb26', number: '#d3869b', comment: '#928374', type: '#fabd2f', func: '#b8bb26', variable: '#ebdbb2', attribute: '#fabd2f', tag: '#8ec07c', regexp: '#b8bb26', operator: '#fe8019' },
    },
    {
        id: 'solarized-dark',
        base: 'vs-dark',
        colors: { bg: '#002b36', fg: '#839496', line: '#586e75', selection: '#073642', highlight: '#073642', widget: '#00212b' },
        tokens: { keyword: '#859900', string: '#2aa198', number: '#d33682', comment: '#586e75', type: '#b58900', func: '#268bd2', variable: '#839496', attribute: '#b58900', tag: '#268bd2', regexp: '#2aa198', operator: '#859900' },
    },
    {
        id: 'solarized-light',
        base: 'vs',
        colors: { bg: '#fdf6e3', fg: '#657b83', line: '#93a1a1', selection: '#eee8d5', highlight: '#eee8d5', widget: '#eee8d5' },
        tokens: { keyword: '#859900', string: '#2aa198', number: '#d33682', comment: '#93a1a1', type: '#b58900', func: '#268bd2', variable: '#657b83', attribute: '#b58900', tag: '#268bd2', regexp: '#2aa198', operator: '#859900' },
    },
    {
        id: 'github-light',
        base: 'vs',
        colors: { bg: '#ffffff', fg: '#24292e', line: '#babbbd', selection: '#0366d633', highlight: '#f6f8fa', widget: '#ffffff' },
        tokens: { keyword: '#d73a49', string: '#032f62', number: '#005cc5', comment: '#6a737d', type: '#6f42c1', func: '#6f42c1', variable: '#24292e', attribute: '#005cc5', tag: '#22863a', regexp: '#032f62', operator: '#d73a49' },
    },
    {
        ///仿 Qt Creator 默认浅色：白色编辑区、灰阶界面、蓝/绿经典语法色
        id: 'qt-light',
        base: 'vs',
        colors: { bg: '#ffffff', fg: '#252525', line: '#9a9a9a', selection: '#cfe8ff', highlight: '#f2f7fd', widget: '#f7f7f7' },
        tokens: { keyword: '#000080', string: '#008000', number: '#800080', comment: '#808080', type: '#005f87', func: '#7a3e9d', variable: '#252525', attribute: '#800000', tag: '#000080', regexp: '#008000', operator: '#000080' },
    },
];

///把自定义主题注册进 Monaco；内置 vs / vs-dark / hc-black 无需注册
export function defineColorThemes(monaco)
{
    CUSTOM_THEMES.forEach((theme) =>
    {
        const colors = theme.colors;
        const tokens = theme.tokens;

        monaco.editor.defineTheme(theme.id, {
            base: theme.base,
            inherit: true,
            rules: [
                { token: 'comment', foreground: tokens.comment, fontStyle: 'italic' },
                { token: 'keyword', foreground: tokens.keyword },
                { token: 'string', foreground: tokens.string },
                { token: 'number', foreground: tokens.number },
                { token: 'type', foreground: tokens.type },
                { token: 'function', foreground: tokens.func },
                { token: 'variable', foreground: tokens.variable },
                { token: 'attribute.name', foreground: tokens.attribute },
                { token: 'tag', foreground: tokens.tag },
                { token: 'regexp', foreground: tokens.regexp },
                { token: 'operator', foreground: tokens.operator },
            ],
            colors: {
                'editor.background': colors.bg,
                'editor.foreground': colors.fg,
                'editorLineNumber.foreground': colors.line,
                'editor.selectionBackground': colors.selection,
                'editor.lineHighlightBackground': colors.highlight,
                'editorCursor.foreground': colors.fg,
                'editorWidget.background': colors.widget,
                'editorSuggestWidget.background': colors.widget,
                'editorSuggestWidget.selectedBackground': colors.selection,
            },
        });
    });
}

///主题对应的界面外壳配色：dark / light / hc
export function uiVariantFor(themeId)
{
    return themeById(themeId).ui || 'dark';
}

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
