///运行和调试视图：读取工程根 launch.json，提供启动配置选择与启停按钮
import { request } from './host.js';

const STORAGE_KEY = 'monacoedit.launchConfig';

///新建 launch.json 时写入的模板：默认按 xhqlua 解释器生成，可直接改 interpreter/args
export const LAUNCH_TEMPLATE = `{
    "version": "0.2.0",
    "configurations": [
        {
            "name": "运行当前文件 (xhqlua)",
            "type": "lua",
            "request": "launch",
            "program": "\${file}",
            "interpreter": "C:/xhqluatide/interpreters/xhqlua/xhqlua.exe",
            "args": ["-e"],
            "cwd": "\${workspaceFolder}"
        }
    ]
}
`;

///创建运行视图
///handlers: { onRun, onStop, onCreateLaunchFile, onOpenLaunchFile }
export function createRunView(container, handlers)
{
    container.classList.add('run-view');
    container.innerHTML = '<div class="tree-header">'
        + '<span class="tree-title">运行和调试</span>'
        + '</div>'
        + '<div class="run-body">'
        + '<div class="run-empty" hidden>未打开工程文件夹，打开后即可创建运行配置。</div>'
        + '<div class="run-missing" hidden>'
        + '<div class="run-hint"></div>'
        + '<button class="run-link" type="button"></button>'
        + '</div>'
        + '<div class="run-configs" hidden>'
        + '<div class="run-config-row">'
        + '<select class="run-config-select" title="启动配置"></select>'
        + '<button class="run-icon run-start" type="button" aria-label="开始运行 (F5)" data-tip="开始运行 (F5)">▶</button>'
        + '<button class="run-icon run-stop" type="button" aria-label="停止 (Shift+F5)" data-tip="停止 (Shift+F5)" disabled>■</button>'
        + '</div>'
        + '<div class="run-section-title">运行状态</div>'
        + '<div class="run-status">未在运行</div>'
        + '<div class="run-entry" hidden></div>'
        + '<div class="run-error" hidden></div>'
        + '</div>'
        + '</div>';

    const emptyEl = container.querySelector('.run-empty');
    const missingEl = container.querySelector('.run-missing');
    const hintEl = container.querySelector('.run-hint');
    const missingButton = missingEl.querySelector('.run-link');
    const configsEl = container.querySelector('.run-configs');
    const selectEl = container.querySelector('.run-config-select');
    const startButton = container.querySelector('.run-start');
    const stopButton = container.querySelector('.run-stop');
    const statusEl = container.querySelector('.run-status');
    const entryEl = container.querySelector('.run-entry');
    const errorEl = container.querySelector('.run-error');

    let project = null;
    let configs = [];
    let launchExists = false;
    let selectedName = localStorage.getItem(STORAGE_KEY) || '';
    let running = false;
    let runInfo = null;
    let loadToken = 0;

    ///根据当前状态刷新各区块显隐
    function render()
    {
        const hasProject = Boolean(project && project.root);
        const hasConfigs = launchExists && configs.length > 0;

        emptyEl.hidden = hasProject;
        missingEl.hidden = ! hasProject || hasConfigs;
        configsEl.hidden = ! hasProject || ! hasConfigs;

        if(hasProject && ! hasConfigs)
        {
            ///区分「没有 launch.json」和「有文件但没配置」两种情况
            hintEl.textContent = launchExists
                ? 'launch.json 中没有可用的 configurations，请补充启动配置。'
                : '工程根目录没有 launch.json，请先创建启动配置。';
            missingButton.textContent = launchExists ? '打开 launch.json' : '创建 launch.json';
        }

        if(hasConfigs)
        {
            selectEl.innerHTML = '';
            configs.forEach((config) =>
            {
                const option = document.createElement('option');
                option.value = config.name;
                option.textContent = config.name;
                selectEl.appendChild(option);
            });
            selectEl.value = selectedName;
        }

        startButton.disabled = running;
        stopButton.disabled = ! running;

        if(running)
        {
            statusEl.textContent = runInfo && runInfo.name
                ? `正在运行：${runInfo.name}`
                : '正在运行';
        }
        else
        {
            statusEl.textContent = '未在运行';
        }

        ///运行期间提示实际入口文件；悬停可看完整路径
        const entry = running && runInfo ? (runInfo.entry || '') : '';
        entryEl.hidden = ! entry;
        entryEl.textContent = entry ? `入口文件：${entry}` : '';
        entryEl.title = entry ? (runInfo.entryPath || entry) : '';

        errorEl.hidden = ! errorEl.textContent;
    }

    ///重新读取 launch.json；工程关闭时直接回到空状态
    async function refresh()
    {
        const token = ++loadToken;

        if(! project || ! project.root)
        {
            configs = [];
            launchExists = false;
            errorEl.textContent = '';
            render();
            return;
        }

        try
        {
            const result = await request('run.configs');
            if(token !== loadToken)
            {
                return;
            }

            configs = Array.isArray(result.configs) ? result.configs : [];
            launchExists = Boolean(result.exists);
            errorEl.textContent = '';

            ///选中的配置不存在时退回第一条
            if(configs.length > 0 && ! configs.some((config) => config.name === selectedName))
            {
                selectedName = configs[0].name;
                localStorage.setItem(STORAGE_KEY, selectedName);
            }
        }
        catch(error)
        {
            if(token !== loadToken)
            {
                return;
            }

            configs = [];
            launchExists = false;
            errorEl.textContent = error && error.message ? error.message : String(error);
        }

        render();
    }

    ///工程打开/关闭时调用
    function setProject(next)
    {
        project = next;
        if(! project || ! project.root)
        {
            configs = [];
            launchExists = false;
            running = false;
            runInfo = null;
        }

        render();
        refresh();
    }

    ///运行事件同步状态
    function setRunning(value, info)
    {
        running = Boolean(value);
        runInfo = running ? (info || runInfo) : null;
        render();
    }

    selectEl.addEventListener('change', () =>
    {
        selectedName = selectEl.value;
        localStorage.setItem(STORAGE_KEY, selectedName);
    });

    startButton.addEventListener('click', () => handlers.onRun());
    stopButton.addEventListener('click', () => handlers.onStop());
    missingButton.addEventListener('click', () =>
    {
        if(launchExists)
        {
            handlers.onOpenLaunchFile();
        }
        else
        {
            handlers.onCreateLaunchFile();
        }
    });

    render();

    return {
        setProject,
        refresh,
        setRunning,
        isRunning: () => running,
        ///当前选中的配置名；没有配置时返回空串，由宿主取第一条
        getSelectedName: () => (configs.length > 0 ? selectedName : ''),
        launchExists: () => launchExists,
    };
}
