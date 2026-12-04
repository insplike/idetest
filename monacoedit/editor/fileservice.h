#ifndef FILESERVICE_H
#define FILESERVICE_H

#include <QtCore>

class FileData;

class FileService
{
public:
    ///读取文件并按 BOM/编码探测结果解码，换行统一为 \n
    static bool read(const QString& path, FileData* out, QString& error);

    ///按指定编码与换行写回（原子写入），成功后回填 mtime/size
    static bool write(const QString& path, const FileData* in, FileData* out, QString& error);

private:
    static bool isBinary(const QByteArray& bytes);
};

#endif // FILESERVICE_H
