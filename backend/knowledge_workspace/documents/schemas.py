"""Document operations and collaboration request contracts."""
from __future__ import annotations
from pydantic import BaseModel, Field


class GroupCreate(BaseModel):
    name: str = Field(min_length=1, max_length=255)
    parent_path: str = Field(default="", max_length=1024)


class GroupUpdate(GroupCreate):
    path: str = Field(min_length=1, max_length=1024)


class DocumentLocation(BaseModel):
    parent_path: str = Field(default="", max_length=1024)


class DirectoryMove(BaseModel):
    node_id: str = Field(min_length=3, max_length=1026)
    parent_path: str = Field(default="", max_length=1024)
    ordered_ids: list[str] = Field(min_length=1, max_length=10000)


class MarkdownCreate(BaseModel):
    title: str = Field(min_length=1, max_length=240)
    parent_path: str = Field(default="", max_length=1024)


class MarkdownUpdate(BaseModel):
    title: str = Field(min_length=1, max_length=255)
    content: str = Field(max_length=1_000_000)
    revision: int = Field(ge=0)


class ParseRequest(BaseModel):
    document_ids: list[str] = Field(min_length=1, max_length=1000)


class CommentCreate(BaseModel):
    content: str = Field(min_length=1, max_length=2000)


class DocumentReaction(BaseModel):
    liked: bool
