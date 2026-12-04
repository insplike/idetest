///入口：创建 Monaco 实例、注册 Lua 能力、对接宿主 cefQuery
import * as monaco from 'monaco-editor';
import EditorWorker from 'monaco-editor/esm/vs/editor/editor.worker?worker';

import './styles.css';
import { createEditorSession } from './editor.js';
import { attachLuaLint, registerLuaCompletion } from './lua.js';
import { isHostAvailable, listenEvents, request } from './host.js';

///Monaco 只使用基础编辑 worker（Lua 高亮/补全在本地完成）
self.MonacoEnvironment = {
    getWorker: () => new EditorWorker(),
};

function reportError(error)
{
    console.error(error && error.message ? error.message : error);
}

const container = document.getElementById('app');
container.className = 'editor-container';
container.innerHTML = '';

const session = createEditorSession(monaco, container);
registerLuaCompletion(monaco);
attachLuaLint(monaco, session.editor);

///宿主菜单命令入口（EditorView::requestSave / requestSaveAs 调用）
window.editorHost = {
    onCommand(command)
    {
        if(! command)
        {
            return;
        }

        if(command.type === 'command.save')
        {
            session.save().catch(reportError);
        }
        else if(command.type === 'command.saveAs')
        {
            session.saveAs().catch(reportError);
        }
    },
};

///宿主主动推送的文档事件
listenEvents((event) =>
{
    if(! event || ! event.type)
    {
        return;
    }

    if(event.type === 'file.opened')
    {
        session.applyFile(event.data || {});
    }
});

if(isHostAvailable())
{
    request('app.ready')
        .then((result) =>
        {
            console.info(`编辑器已就绪，宿主版本 ${result.managerVersion || 'unknown'}`);
        })
        .catch(reportError);
}
else
{
    console.warn('未检测到宿主 cefQuery，当前为纯浏览器调试模式');
}
