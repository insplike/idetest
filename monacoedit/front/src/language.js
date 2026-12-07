///语言识别：按扩展名映射到 Monaco languageId
///高亮由 monaco-editor 内置 basic-languages 提供，这里只负责选对语言

const EXTENSIONS = {
    lua: 'lua',
    js: 'javascript',
    mjs: 'javascript',
    cjs: 'javascript',
    jsx: 'javascript',
    ts: 'typescript',
    tsx: 'typescript',
    py: 'python',
    json: 'json',
    jsonc: 'json',
    md: 'markdown',
    markdown: 'markdown',
    html: 'html',
    htm: 'html',
    css: 'css',
    scss: 'scss',
    less: 'less',
    c: 'c',
    h: 'c',
    cpp: 'cpp',
    cc: 'cpp',
    cxx: 'cpp',
    hpp: 'cpp',
    hh: 'cpp',
    cs: 'csharp',
    java: 'java',
    go: 'go',
    rs: 'rust',
    php: 'php',
    rb: 'ruby',
    sh: 'shell',
    bash: 'shell',
    bat: 'bat',
    cmd: 'bat',
    ps1: 'powershell',
    yml: 'yaml',
    yaml: 'yaml',
    xml: 'xml',
    sql: 'sql',
    ini: 'ini',
    toml: 'ini',
    conf: 'ini',
    txt: 'plaintext',
};

///另存为时的首选扩展名（同一语言可能对应多个扩展名）
const PREFERRED_EXTENSION = {
    lua: 'lua',
    javascript: 'js',
    typescript: 'ts',
    python: 'py',
    json: 'json',
    markdown: 'md',
    html: 'html',
    css: 'css',
    scss: 'scss',
    less: 'less',
    c: 'c',
    cpp: 'cpp',
    csharp: 'cs',
    java: 'java',
    go: 'go',
    rust: 'rs',
    php: 'php',
    ruby: 'rb',
    shell: 'sh',
    bat: 'bat',
    powershell: 'ps1',
    yaml: 'yml',
    xml: 'xml',
    sql: 'sql',
    ini: 'ini',
    plaintext: 'txt',
};

///图片扩展名：这些文件走只读预览，不进 Monaco Model
const IMAGE_MIME = {
    png: 'image/png',
    jpg: 'image/jpeg',
    jpeg: 'image/jpeg',
    gif: 'image/gif',
    webp: 'image/webp',
    bmp: 'image/bmp',
    svg: 'image/svg+xml',
    ico: 'image/x-icon',
};

///按路径扩展名识别语言；无扩展名或未登记时按纯文本处理
export function detectLanguage(path)
{
    const name = (path || '').split(/[\\/]/).pop() || '';
    const dot = name.lastIndexOf('.');

    if(dot <= 0)
    {
        return 'plaintext';
    }

    return EXTENSIONS[name.slice(dot + 1).toLowerCase()] || 'plaintext';
}

///图片 MIME；不是图片返回空字符串
export function imageMime(path)
{
    const name = (path || '').split(/[\\/]/).pop() || '';
    const dot = name.lastIndexOf('.');

    if(dot <= 0)
    {
        return '';
    }

    return IMAGE_MIME[name.slice(dot + 1).toLowerCase()] || '';
}

///未命名文档另存为时的默认文件名
export function defaultFileName(languageId)
{
    return `untitled.${PREFERRED_EXTENSION[languageId] || 'txt'}`;
}
