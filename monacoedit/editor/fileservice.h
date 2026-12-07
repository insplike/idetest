#ifndef FILESERVICE_H
#define FILESERVICE_H

#include <QtCore>

class FileData;

class FileService
{
public:
    ///读取文件并按 BOM/编码探测结果解码，换行统一为 \n
    ///force 为 true 时忽略二进制判定，按文本强制解码（前端「仍然打开」）
    static bool read(const QString& path, FileData* out, QString& error, bool force = false);

    ///只读取文件头判断是否为二进制（不加载全文），供预览类标签使用
    static bool isBinaryFile(const QString& path, qint64* size = nullptr);

    ///按指定编码与换行写回（原子写入），成功后回填 mtime/size
    static bool write(const QString& path, const FileData* in, FileData* out, QString& error);

private:
    static bool isBinary(const QByteArray& bytes);
};

#endif // FILESERVICE_H
