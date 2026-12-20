"""Register document, directory, content and discussion endpoints."""
from fastapi import APIRouter

from .files import router as files_router
from .directory import router as directory_router
from .content import router as content_router
from .discussion import router as discussion_router

router = APIRouter()
router.include_router(files_router)
router.include_router(directory_router)
router.include_router(content_router)
router.include_router(discussion_router)
