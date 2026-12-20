"""Parsed document blocks, image references, and retrieval chunks."""
from __future__ import annotations
from dataclasses import dataclass, field
from typing import Any


@dataclass
class ImageReference:
    image_id: str
    text_offset: int = 0
    caption: str = ""
    page: int | None = None
    positions: list[list[float]] = field(default_factory=list)
    row_index: int | None = None
    column_index: int | None = None

    def as_dict(self, start: int, end: int) -> dict[str, Any]:
        value: dict[str, Any] = {
            "image_id": self.image_id,
            "text_offset": min(max(self.text_offset - start, 0), end - start),
            "caption": self.caption,
            "positions": self.positions,
        }
        if self.page is not None:
            value["page"] = self.page
        if self.row_index is not None:
            value["row_index"] = self.row_index
        if self.column_index is not None:
            value["column_index"] = self.column_index
        return value


@dataclass
class ImageRecord:
    id: str
    file_path: str
    mime_type: str
    page: int | None
    caption: str
    positions: list[list[float]]


@dataclass
class TextBlock:
    text: str
    page: int | None = None
    positions: list[list[float]] = field(default_factory=list)
    images: list[ImageReference] = field(default_factory=list)


@dataclass
class ParsedChunk:
    content: str
    page: int | None
    positions: list[list[float]]
    image_refs: list[dict[str, Any]]
