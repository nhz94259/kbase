"""Split parsed text blocks while retaining image positions."""
from __future__ import annotations
from .types import ParsedChunk, TextBlock


CHUNK_SIZE = 420


CHUNK_OVERLAP = 60


def make_chunks(blocks: list[TextBlock]) -> list[ParsedChunk]:
    chunks: list[ParsedChunk] = []
    for block in blocks:
        text = block.text
        start = 0
        while start < len(text):
            end = min(start + CHUNK_SIZE, len(text))
            if end < len(text):
                boundary = max(text.rfind(separator, start + CHUNK_SIZE // 2, end) for separator in "\n。！？；.!?; ")
                if boundary > start + CHUNK_OVERLAP:
                    end = boundary + 1
            raw = text[start:end]
            stripped = raw.strip()
            if stripped:
                first = start + len(raw) - len(raw.lstrip())
                last = first + len(stripped)
                refs = [
                    image.as_dict(first, last)
                    for image in block.images
                    if first <= image.text_offset <= last
                ]
                chunks.append(ParsedChunk(stripped, block.page, block.positions, refs))
            if end == len(text):
                break
            start = end - CHUNK_OVERLAP
    if not chunks:
        raise ValueError("没有提取到可向量化的文本，请检查文档内容或图片清晰度")
    return chunks
