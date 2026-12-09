///外部（操作系统）文件拖入的共享状态
///宿主在 dragEnter 时把文件绝对路径写入 window.__externalDragFiles：
///渲染进程的 DataTransfer 只有文件名，拿不到完整路径

export function getExternalDragPaths()
{
    return Array.isArray(window.__externalDragFiles) ? window.__externalDragFiles.slice() : [];
}

export function isExternalFileDrag(event)
{
    if(getExternalDragPaths().length > 0)
    {
        return true;
    }

    const types = event && event.dataTransfer ? Array.from(event.dataTransfer.types || []) : [];
    return types.indexOf('Files') >= 0;
}

///收起所有落点高亮（切换落点区域时使用，不清空路径）
export function clearExternalDropHighlight()
{
    document.querySelectorAll('.editor-group.drop-target, .tree-row.drop-target, .tree-body.drop-target-root')
        .forEach((element) => element.classList.remove('drop-target', 'drop-target-root'));
}

///清空路径并收起所有落点高亮（宿主拖出视图时也会调用）
export function resetExternalDrag()
{
    window.__externalDragFiles = null;
    clearExternalDropHighlight();
}
