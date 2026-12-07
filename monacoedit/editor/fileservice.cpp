#include "fileservice.h"

#include "filedata.h"

namespace
{
    const QByteArray kUtf8Bom = QByteArrayLiteral("\xEF\xBB\xBF");

    QTextCodec* codecForName(const QString& encoding)
    {
        if(encoding == QLatin1String("gb18030"))
        {
            return QTextCodec::codecForName("GB18030");
        }
        return QTextCodec::codecForName("UTF-8");
    }
}

bool FileService::isBinary(const QByteArray& bytes)
{
    const int checkSize = qMin(bytes.size(), 8192);
    for(int i = 0; i < checkSize; ++i)
    {
        if(bytes.at(i) == '\0')
        {
            return true;
        }
    }
    return false;
}

bool FileService::isBinaryFile(const QString& path, qint64* size)
{
    QFile file(path);
    if(! file.open(QIODevice::ReadOnly))
    {
        return false;
    }

    const QByteArray head = file.read(8192);
    if(size)
    {
        *size = file.size();
    }

    return isBinary(head);
}

bool FileService::read(const QString& path, FileData* out, QString& error, bool force)
{
    if(! out)
    {
        error = QStringLiteral("内部错误: FileData 为空");
        return false;
    }

    QFile file(path);
    if(! file.open(QIODevice::ReadOnly))
    {
        error = QStringLiteral("无法打开文件: %1").arg(file.errorString());
        return false;
    }

    const QByteArray raw = file.readAll();
    file.close();

    FileData& data = *out;
    data = FileData();
    data.size = raw.size();
    data.mtime = QFileInfo(path).lastModified().toMSecsSinceEpoch();

    if(raw.isEmpty())
    {
        return true;
    }

    if(! force && isBinary(raw))
    {
        error = QStringLiteral("不支持编辑二进制文件");
        return false;
    }

    ///BOM 与编码探测
    int offset = 0;
    if(raw.startsWith(kUtf8Bom))
    {
        data.encoding = QStringLiteral("utf-8-bom");
        offset = kUtf8Bom.size();
    }
    else if(raw.startsWith(QByteArrayLiteral("\xFF\xFE")) ||
             raw.startsWith(QByteArrayLiteral("\xFE\xFF")))
    {
        error = QStringLiteral("暂不支持 UTF-16/UTF-32 编码的文件");
        return false;
    }
    else
    {
        QTextCodec* utf8 = QTextCodec::codecForName("UTF-8");
        QTextCodec::ConverterState state;
        utf8->toUnicode(raw.constData(), raw.size(), &state);
        data.encoding = (state.invalidChars > 0) ? QStringLiteral("gb18030")
                                                 : QStringLiteral("utf-8");
    }

    QTextCodec* codec = codecForName(data.encoding);
    if(! codec)
    {
        error = QStringLiteral("无法创建编码转换器: %1").arg(data.encoding);
        return false;
    }

    QString text = codec->toUnicode(raw.constData() + offset, raw.size() - offset);

    ///记录原始换行风格，并统一成 \n 交给编辑器
    data.eol = text.contains(QLatin1String("\r\n")) ? QStringLiteral("crlf")
                                                    : QStringLiteral("lf");
    text.replace(QLatin1String("\r\n"), QLatin1String("\n"));
    data.content = text;
    return true;
}

bool FileService::write(const QString& path, const FileData* in, FileData* out, QString& error)
{
    if(! in || ! out)
    {
        error = QStringLiteral("内部错误: FileData 为空");
        return false;
    }

    const FileData& data = *in;
    QTextCodec* codec = codecForName(data.encoding);
    if(! codec)
    {
        error = QStringLiteral("无法创建编码转换器: %1").arg(data.encoding);
        return false;
    }

    QString text = data.content;
    text.replace(QLatin1String("\r\n"), QLatin1String("\n"));
    if(data.eol == QLatin1String("crlf"))
    {
        text.replace(QLatin1String("\n"), QLatin1String("\r\n"));
    }

    QByteArray bytes = text.toUtf8();
    if(data.encoding == QLatin1String("gb18030"))
    {
        bytes = codec->fromUnicode(text);
    }
    if(data.encoding == QLatin1String("utf-8-bom"))
    {
        bytes.prepend(kUtf8Bom);
    }

    QSaveFile file(path);
    if(! file.open(QIODevice::WriteOnly))
    {
        error = QStringLiteral("无法写入文件: %1").arg(file.errorString());
        return false;
    }

    if(file.write(bytes) != bytes.size())
    {
        error = QStringLiteral("写入不完整: %1").arg(file.errorString());
        file.cancelWriting();
        return false;
    }

    if(! file.commit())
    {
        error = QStringLiteral("保存失败: %1").arg(file.errorString());
        return false;
    }

    *out = data;
    out->size = bytes.size();
    out->mtime = QFileInfo(path).lastModified().toMSecsSinceEpoch();
    return true;
}
