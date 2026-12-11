---
name: office-doc-extract
description: 提取 xlsx（含 WPS 生成、openpyxl 打不开的）与无文本层 PDF 的文本/内嵌图：zip+XML 直解绕过样式表 bug，pymupdf 渲染图片页；含 PowerShell UTF-16 重定向坑与 inlineStr/rels 归一化边界。
---

# office-doc-extract

从办公文档（xlsx / pdf）提取文本与内嵌图的稳健流程。适用：WPS 系 xlsx 用 openpyxl 报 `TypeError: Fill() takes no arguments`、PDF 无文本层、需要盘点内嵌图片。

## 环境
- Python：`C:\Users\helinming\.workbuddy\binaries\python\envs\default\Scripts\python.exe`（3.13，已装 openpyxl / formulas / pymupdf / Pillow）。
- 输出落盘：**不要用 pwsh `>` 重定向**（UTF-16LE，read 工具拒读）；用 `Out-File -Encoding utf8` 或 Python 内写 UTF-8。

## xlsx 文本提取（绕过 openpyxl 样式表 bug）
1. `zipfile` 打开；**媒体盘点两个路径都查**：`xl/media/` 与 `xl/drawings/media/`（WPS 与 openpyxl 产物位置不同）。
2. 读 `xl/sharedStrings.xml` 建字符串表（可能不存在）。
3. `xl/workbook.xml` + `xl/_rels/workbook.xml.rels` 映射 sheet→xml；**Target 先 `lstrip('/')` 再补 `xl/` 前缀**（openpyxl 写 `/xl/...`，WPS 写相对路径）。
4. 遍历 `<row>/<c>`：三种取值都要处理——`t="s"` 查共享表、`t="inlineStr"` 读 `<is><t>`（openpyxl 写这种）、其余读 `<v>`。
5. 参考实现：本工作区 `_tmp_extract\parse_xlsx_xml.py`。

## PDF 提取
1. `pymupdf` 逐页 `get_text("text")`；记录每页 text_chars 与 images 数。
2. text_chars=0 的页＝图片页：`page.get_pixmap(dpi=110)` 渲染 PNG 后用视觉读图（截图型文档截图很常见）。
3. 参考实现：`_tmp_extract\dump_pdf.py` / `render_pdf_pages.py`。

## 写新 xlsx 的注意事项
- openpyxl 写出的文件用 inlineStr + `/xl/` rels；下游解析器需兼容（见上）。
- 合并区非锚点格只能套样式不能写值（MergedCell read-only）；合并范围别吞功能列；列字母勿硬编码。
- 嵌图：`openpyxl.drawing.image.Image`（需 Pillow），设 width/height 缩放后 `ws.add_image`。

## 验证
- 双引擎回读：openpyxl `load_workbook` + zip/XML 解析器各跑一遍；统计非空单元格、media 清单、嵌图对象数。
- pwsh 内联 python `-c` 含花括号会被 PowerShell 解析吃掉 → 写脚本文件再执行。
