#ifndef MAINWINDOW_H
#define MAINWINDOW_H

#include <QMainWindow>

class ConsoleView;
class EditorView;
class QLabel;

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
    void saveFile();
    void saveFileAs();

private:
    EditorView* m_view = nullptr;
    ConsoleView* m_console = nullptr;
    QLabel* m_pathLabel = nullptr;
    QLabel* m_encodingLabel = nullptr;
    QLabel* m_positionLabel = nullptr;

    ///关闭窗口时若正在等待前端保存，标记关闭意图
    bool m_closeAfterSave = false;
};

#endif // MAINWINDOW_H
