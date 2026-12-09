///Markdown 预览：每个编辑组各自维护预览层，预览标签激活时用渲染结果覆盖该组编辑区
import { marked } from 'marked';

export function createMarkdownPreview(session)
{
    ///每个预览容器记住当前文档，切换文件时回到顶部
    const lastDocIds = new Map();
    let timer = 0;

    ///切换活动文件与编辑内容都会触发刷新，做防抖避免连续输入时频繁重排
    session.onDidChangeActiveDoc(() => renderAll());
    session.onDidChangeContent(() => schedule());

    function schedule()
    {
        clearTimeout(timer);
        timer = setTimeout(renderAll, 150);
    }

    function renderGroup(group)
    {
        const container = group.previewEl;
        if(! container)
        {
            return;
        }

        const doc = session.getActiveDocument(group.id);
        if(! doc || doc.kind !== 'preview')
        {
            container.hidden = true;
            lastDocIds.delete(group.id);
            return;
        }

        ///切换预览文件时回到顶部；同一文件内保持滚动位置
        if(lastDocIds.get(group.id) !== doc.id)
        {
            container.scrollTop = 0;
            lastDocIds.set(group.id, doc.id);
        }

        container.innerHTML = marked.parse(doc.content);
        container.hidden = false;
    }

    function renderAll()
    {
        session.listGroups().forEach(renderGroup);
    }

    renderAll();

    return {
        refresh: renderAll,
    };
}
