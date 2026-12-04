#ifndef FILEDATA_H
#define FILEDATA_H

#include <QString>

///文件内容描述：编码与换行符需要跨"打开-编辑-保存"保持稳定
class FileData
{
public:
    QString content;            ///< 统一使用 \n 换行
    QString encoding = "utf-8"; ///< utf-8 | utf-8-bom | gb18030
    QString eol = "lf";         ///< lf | crlf
    qint64  mtime = 0;          ///< 毫秒时间戳
    qint64  size = 0;           ///< 字节数
};

#endif // FILEDATA_H
