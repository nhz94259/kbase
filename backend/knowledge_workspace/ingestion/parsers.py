"""Native document parsers and staged image resources."""
from __future__ import annotations
import base64
import csv
import io
import threading
import zipfile
from pathlib import Path
from typing import Any
import numpy as np

from ..core.common import new_id
from .types import ImageRecord, ImageReference, TextBlock


IMAGE_SUFFIXES = {".png", ".jpg", ".jpeg", ".webp", ".gif", ".bmp", ".tif", ".tiff"}


SUPPORTED_SUFFIXES = IMAGE_SUFFIXES | {
    ".txt", ".md", ".markdown", ".csv", ".tsv", ".json", ".html", ".htm",
    ".pdf", ".docx", ".xlsx", ".pptx",
}


MAX_IMAGE_PIXELS = 40_000_000


MAX_PDF_PAGES = 1_000


MAX_TEXT_CHARACTERS = 5_000_000


MAX_OFFICE_UNCOMPRESSED_BYTES = 250 * 1024 * 1024


MAX_SHEET_CELLS = 2_000_000


class BlockBuilder:
    """Collect text with source offsets, then create one logical text block."""

    def __init__(self, page: int | None = None, positions: list[list[float]] | None = None):
        self.page = page
        self.positions = positions or []
        self.parts: list[str] = []
        self.length = 0
        self.images: list[ImageReference] = []

    def append(self, text: str) -> None:
        text = text.strip()
        if not text:
            return
        if self.parts:
            self.length += 1
        self.parts.append(text)
        self.length += len(text)

    def add_image(self, ref: ImageReference, ocr_text: str = "") -> None:
        ref.text_offset = self.length
        self.images.append(ref)
        if ocr_text.strip() and ocr_text.strip() not in "\n".join(self.parts):
            self.append(ocr_text)

    def block(self) -> TextBlock:
        return TextBlock("\n".join(self.parts), self.page, self.positions, self.images)


def _positions(page: int, bbox: Any) -> list[list[float]]:
    left, top, right, bottom = map(float, bbox)
    # Same ordering as RAGFlow PDF position refs: page, left, right, top, bottom.
    return [[float(page), left, right, top, bottom]]


_ocr_engine = None


_ocr_lock = threading.Lock()


def _ocr_image(image: Any) -> str:
    """Run real bundled OCR weights on pixels; lazy-load on the first image."""
    global _ocr_engine
    width, height = image.size
    if width < 45 or height < 30:
        return ""
    with _ocr_lock:
        if _ocr_engine is None:
            from rapidocr_onnxruntime import RapidOCR

            _ocr_engine = RapidOCR()
        pixels = np.asarray(image.convert("RGB"))[:, :, ::-1].copy()
        results, _ = _ocr_engine(pixels)
    return "\n".join(
        str(item[1]).strip()
        for item in (results or [])
        if len(item) >= 3 and float(item[2]) >= 0.45 and str(item[1]).strip()
    )


class ImageStore:
    """Private image blobs staged before the document transaction commits."""

    def __init__(self, root: Path, document_id: str):
        self.root = root
        self.document_id = document_id
        self.records: list[ImageRecord] = []

    def add(
        self,
        data: bytes,
        *,
        page: int | None = None,
        caption: str = "",
        positions: list[list[float]] | None = None,
        recognize: bool = False,
    ) -> tuple[ImageReference, str]:
        from PIL import Image

        with Image.open(io.BytesIO(data)) as original:
            if original.width * original.height > MAX_IMAGE_PIXELS:
                raise ValueError("图片尺寸过大，超过四千万像素的解析限制")
            image = original.convert("RGB")
        image_id = new_id()
        filename = f"{self.document_id}/{image_id}.png"
        destination = self.root / filename
        destination.parent.mkdir(parents=True, exist_ok=True)
        try:
            image.save(destination, format="PNG", optimize=False)
        except Exception:
            destination.unlink(missing_ok=True)
            raise
        locations = positions or []
        self.records.append(ImageRecord(image_id, filename, "image/png", page, caption, locations))
        text = _ocr_image(image) if recognize else ""
        return ImageReference(image_id, caption=caption, page=page, positions=locations), text

    def cleanup(self) -> None:
        for record in self.records:
            (self.root / record.file_path).unlink(missing_ok=True)


def _check_office_archive(path: Path) -> None:
    with zipfile.ZipFile(path) as archive:
        expanded_size = sum(entry.file_size for entry in archive.infolist())
        if expanded_size > MAX_OFFICE_UNCOMPRESSED_BYTES:
            raise ValueError("Office 文件展开后体积过大")
        if len(archive.infolist()) > 20_000:
            raise ValueError("Office 文件包含过多内部项目")


def read_plain_text(path: Path) -> str:
    raw = path.read_bytes()
    # Some local Windows-generated Chinese documents are GB18030 rather than UTF-8.
    encodings = ("utf-8-sig", "utf-16", "gb18030") if raw.startswith((b"\xff\xfe", b"\xfe\xff")) else ("utf-8-sig", "gb18030")
    for encoding in encodings:
        try:
            text = raw.decode(encoding)
        except UnicodeDecodeError:
            continue
        if "\x00" not in text:
            return text
    raise ValueError("文件不是支持的文本编码（UTF-8、UTF-16 或 GB18030）")


def _pdf_blocks(path: Path, images: ImageStore) -> list[TextBlock]:
    import pymupdf

    output: list[TextBlock] = []
    with pymupdf.open(path) as document:
        if document.needs_pass:
            raise ValueError("PDF 已加密，请先解除密码保护")
        if document.page_count > MAX_PDF_PAGES:
            raise ValueError(f"PDF 超过 {MAX_PDF_PAGES} 页解析限制")
        for page_number, page in enumerate(document, 1):
            builder = BlockBuilder(page_number, _positions(page_number, page.rect))
            page_blocks = page.get_text("dict", sort=True).get("blocks", [])
            for block in page_blocks:
                if block["type"] == 0:
                    for line in block.get("lines", []):
                        builder.append("".join(span.get("text", "") for span in line.get("spans", [])))
                elif block["type"] == 1 and block.get("image"):
                    positions = _positions(page_number, block["bbox"])
                    image_ref, text = images.add(
                        block["image"],
                        page=page_number,
                        caption=f"第 {page_number} 页嵌入图片",
                        positions=positions,
                        recognize=True,
                    )
                    builder.add_image(image_ref, text)
            if not builder.parts:
                # No searchable text: render the real page at bounded size and
                # let OCR attempt to extract text from its pixels.
                zoom = min(1.5, 2100 / max(float(page.rect.width), float(page.rect.height), 1))
                raster = page.get_pixmap(matrix=pymupdf.Matrix(zoom, zoom), alpha=False)
                image_ref, text = images.add(
                    raster.tobytes("png"),
                    page=page_number,
                    caption=f"第 {page_number} 页扫描图像",
                    positions=_positions(page_number, page.rect),
                    recognize=True,
                )
                builder.add_image(image_ref, text)
            output.append(builder.block())
    return output


def _docx_blocks(path: Path, images: ImageStore) -> list[TextBlock]:
    from docx import Document
    from docx.oxml.ns import qn
    from docx.table import Table
    from docx.text.paragraph import Paragraph

    _check_office_archive(path)
    document = Document(path)
    builder = BlockBuilder()
    for item in document.iter_inner_content():
        if isinstance(item, Paragraph):
            builder.append(item.text)
        elif isinstance(item, Table):
            for row in item.rows:
                builder.append(" | ".join(cell.text.strip() for cell in row.cells))
        for blip in item._element.xpath(".//a:blip"):
            rel_id = blip.get(qn("r:embed"))
            if not rel_id:
                continue
            part = document.part.related_parts.get(rel_id)
            if part:
                image_ref, text = images.add(part.blob, caption="Word 文档嵌入图片", recognize=True)
                builder.add_image(image_ref, text)
    return [builder.block()]


def _pptx_blocks(path: Path, images: ImageStore) -> list[TextBlock]:
    from pptx import Presentation
    from pptx.enum.shapes import MSO_SHAPE_TYPE

    _check_office_archive(path)
    presentation = Presentation(path)
    output: list[TextBlock] = []

    def process_shapes(shapes: Any, builder: BlockBuilder, page: int) -> None:
        for shape in shapes:
            if shape.shape_type == MSO_SHAPE_TYPE.GROUP:
                process_shapes(shape.shapes, builder, page)
            elif shape.shape_type == MSO_SHAPE_TYPE.PICTURE:
                # PowerPoint dimensions are EMUs, converted to standard points.
                left, top = shape.left / 12700, shape.top / 12700
                right, bottom = left + shape.width / 12700, top + shape.height / 12700
                image_ref, text = images.add(
                    shape.image.blob,
                    page=page,
                    caption=f"第 {page} 张幻灯片嵌入图片",
                    positions=_positions(page, (left, top, right, bottom)),
                    recognize=True,
                )
                builder.add_image(image_ref, text)
            elif shape.has_table:
                for row in shape.table.rows:
                    builder.append(" | ".join(cell.text for cell in row.cells))
            elif shape.has_text_frame:
                builder.append(shape.text)

    for page, slide in enumerate(presentation.slides, 1):
        builder = BlockBuilder(page)
        process_shapes(slide.shapes, builder, page)
        output.append(builder.block())
    return output


def _xlsx_blocks(path: Path, images: ImageStore) -> list[TextBlock]:
    from openpyxl import load_workbook

    _check_office_archive(path)
    # Non-read-only mode is required to access sheet-embedded images.
    workbook = load_workbook(path, data_only=True)
    output: list[TextBlock] = []
    try:
        for sheet in workbook.worksheets:
            if sheet.max_row * sheet.max_column > MAX_SHEET_CELLS:
                raise ValueError(f"工作表 {sheet.title} 使用区域超过两百万个单元格")
            builder = BlockBuilder()
            builder.append(f"工作表：{sheet.title}")
            row_offsets: dict[int, int] = {}
            text_found = False
            for number, row in enumerate(sheet.iter_rows(values_only=True), 1):
                values = [str(value) if value is not None else "" for value in row]
                if any(values):
                    row_offsets[number - 1] = builder.length
                    builder.append(f"第 {number} 行：" + " | ".join(values))
                    text_found = True
            for picture in sheet._images:
                anchor = getattr(picture.anchor, "_from", None)
                row = getattr(anchor, "row", None)
                col = getattr(anchor, "col", None)
                image_ref, text = images.add(
                    picture._data(),
                    caption=f"工作表 {sheet.title} 嵌入图片",
                    recognize=True,
                )
                image_ref.row_index = row
                image_ref.column_index = col
                builder.add_image(image_ref, text)
                if row in row_offsets:
                    image_ref.text_offset = row_offsets[row]
                text_found = text_found or bool(text)
            if text_found:
                output.append(builder.block())
    finally:
        workbook.close()
    return output


def _csv_blocks(path: Path, suffix: str) -> list[TextBlock]:
    delimiter = "\t" if suffix == ".tsv" else ","
    rows = csv.reader(io.StringIO(read_plain_text(path)), delimiter=delimiter)
    text = "\n".join(" | ".join(row) for row in rows if any(row))
    return [TextBlock(text)]


def _html_blocks(path: Path, images: ImageStore) -> list[TextBlock]:
    from bs4 import BeautifulSoup

    soup = BeautifulSoup(read_plain_text(path), "html.parser")
    for ignored in soup(["script", "style", "noscript"]):
        ignored.decompose()
    builder = BlockBuilder()
    builder.append(soup.get_text(separator="\n", strip=True))
    for image in soup.find_all("img"):
        # Never fetch arbitrary remote URLs from untrusted uploaded HTML.
        source = str(image.get("src", ""))
        if source.startswith("data:image/") and ";base64," in source:
            _, encoded = source.split(";base64,", 1)
            image_ref, text = images.add(
                base64.b64decode(encoded, validate=True),
                caption=str(image.get("alt", "")) or "HTML 嵌入图片",
                recognize=True,
            )
            builder.add_image(image_ref, text)
    return [builder.block()]


def extract_blocks(path: Path, original_name: str, images: ImageStore) -> list[TextBlock]:
    suffix = Path(original_name).suffix.lower()
    if suffix == ".pdf":
        blocks = _pdf_blocks(path, images)
    elif suffix == ".docx":
        blocks = _docx_blocks(path, images)
    elif suffix == ".pptx":
        blocks = _pptx_blocks(path, images)
    elif suffix == ".xlsx":
        blocks = _xlsx_blocks(path, images)
    elif suffix in {".csv", ".tsv"}:
        blocks = _csv_blocks(path, suffix)
    elif suffix in {".html", ".htm"}:
        blocks = _html_blocks(path, images)
    elif suffix in IMAGE_SUFFIXES:
        builder = BlockBuilder()
        image_ref, text = images.add(path.read_bytes(), caption="原始图片", recognize=True)
        builder.add_image(image_ref, text)
        blocks = [builder.block()]
    elif suffix in {".txt", ".md", ".markdown", ".json"}:
        blocks = [TextBlock(read_plain_text(path))]
    else:
        raise ValueError("暂不支持该文件类型")
    if sum(len(block.text) for block in blocks) > MAX_TEXT_CHARACTERS:
        raise ValueError("文档文本超过五百万字符解析限制")
    return blocks
