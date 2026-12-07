///Markdown 预览：预览标签激活时，用渲染结果覆盖编辑区显示
import { marked } from 'marked';

export function createMarkdownPreview(container, session)
{
    let lastDocId = null;
    let timer = 0;

    ///切换标签（模型变化）与编辑内容都会触发刷新，做防抖避免连续输入时频繁重排
    session.editor.onDidChangeModel(() => render());
    session.editor.onDidChangeModelContent(() => schedule());

    function schedule()
    {
        clearTimeout(timer);
        timer = setTimeout(render, 150);
    }

    function render()
    {
        const doc = session.getActiveDocument();
        if(! doc || doc.kind !== 'preview')
        {
            container.hidden = true;
            lastDocId = null;
            return;
        }

        ///切换预览文件时回到顶部；同一文件内保持滚动位置
        if(doc.id !== lastDocId)
        {
            container.scrollTop = 0;
            lastDocId = doc.id;
        }

        container.innerHTML = marked.parse(doc.content);
        container.hidden = false;
    }

    return {
        refresh: render,
    };
}
