QT += core gui widgets

CONFIG += c++17
TEMPLATE = app
TARGET = monacoedit
DEFINES += UNICODE

# 排查 CEF/前端问题时打开控制台，可在终端看到 qDebug 输出
# CONFIG += console

INCLUDEPATH += $$PWD/XHCefManagerlib/include
DEPENDPATH += $$PWD/XHCefManagerlib/include

# 编辑器相关代码（CEF 宿主侧）集中在 editor
INCLUDEPATH += $$PWD/editor
DEPENDPATH += $$PWD/editor

LIBS += -L$$PWD/XHCefManagerlib/lib/release -lXHCefManager

# 输出前缀：可用 qmake PREFIX=D:/xxx 覆盖；所有产物都落在 $$PREFIX 下
isEmpty(PREFIX): PREFIX = $$PWD/dist

# 按构建配置区分：$$PREFIX/bin/debug、$$PREFIX/bin/release
CONFIG(debug, debug|release): BUILD_DIR = debug
else: BUILD_DIR = release

# exe 在 $$PREFIX/bin/<config>；CEF 运行时（libcef.dll 必须与 exe 同目录）、Qt dll、web 前端一并放在这里
DESTDIR = $$PREFIX/bin/$$BUILD_DIR

SOURCES += \
    main.cpp \
    mainwindow.cpp \
    consoleview.cpp \
    editor/editorview.cpp \
    editor/fileservice.cpp \
    editor/projectservice.cpp \
    editor/runservice.cpp \
    editor/luaservice/lulexer.cpp \
    editor/luaservice/document.cpp \
    editor/luaservice/declcollector.cpp \
    editor/luaservice/projectindex.cpp \
    editor/luaservice/providerutils.cpp \
    editor/luaservice/providers.cpp \
    editor/luaservice/providers2.cpp \
    editor/luaservice/languageservice.cpp \
    editor/luaservice/lspdispatcher.cpp

HEADERS += \
    mainwindow.h \
    consoleview.h \
    editor/editorview.h \
    editor/fileservice.h \
    editor/projectservice.h \
    editor/runservice.h \
    editor/filedata.h \
    editor/protocol.h \
    editor/luaservice/luatoken.h \
    editor/luaservice/lulexer.h \
    editor/luaservice/document.h \
    editor/luaservice/declcollector.h \
    editor/luaservice/projectindex.h \
    editor/luaservice/providerutils.h \
    editor/luaservice/providers.h \
    editor/luaservice/providers2.h \
    editor/luaservice/languageservice.h \
    editor/luaservice/lspdispatcher.h

win32 {
    # 源码为 UTF-8（含中文注释），MSVC 需要显式指定，否则按本地代码页解析会报 C2447/C2001
    QMAKE_CXXFLAGS += /utf-8
    # SHFileOperationW：删除到回收站
    LIBS += -lshell32
    # GetFileVersionInfoW / VerQueryValueW：读取 libcef.dll 版本资源
    LIBS += -lversion
    # exe 图标（资源管理器/任务栏显示）
    RC_FILE = app.rc
}

# 图标文件编译进 exe 资源，main.cpp 里通过 :/icon.ico 设置窗口图标
RESOURCES += resources.qrc

# 运行时依赖（Qt / CEF / web）的部署见项目根目录 deploy.cmd
