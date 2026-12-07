#ifndef MAINWINDOW_H
#define MAINWINDOW_H

#include <QMainWindow>

class ConsoleView;
class EditorView;
class QAction;
class QLabel;
class QMenu;

class MainWindow : public QMainWindow
{
    Q_OBJECT

public:
    explicit MainWindow(QWidget* parent = nullptr);

protected:
    void closeEvent(QCloseEvent* event) override;

private:
    void createMenus();

    void updateDocumentState(const QString& path, bool dirty);
    void updateTitle();
    void openFile();
    void openProject();
    void saveFile();
    void saveFileAs();

    ///每次展开“最近工程”时按存储内容重建菜单项
    void rebuildRecentMenu();
    void openRecentProject(const QString& root);

private:
    EditorView* m_view = nullptr;
    ConsoleView* m_console = nullptr;
    QMenu* m_recentMenu = nullptr;
    QAction* m_closeProjectAction = nullptr;
    QLabel* m_pathLabel = nullptr;
    QLabel* m_encodingLabel = nullptr;
    QLabel* m_positionLabel = nullptr;

    ///当前工程名，空表示未打开工程
    QString m_projectName;

    ///关闭窗口时若正在等待前端保存，标记关闭意图
    bool m_closeAfterSave = false;
};

#endif // MAINWINDOW_H
