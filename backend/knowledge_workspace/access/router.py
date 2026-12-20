"""Register account and workspace access endpoints."""
from fastapi import APIRouter

from .accounts import router as accounts_router
from .teams import router as teams_router
from .libraries import router as libraries_router
from .library_tokens import router as library_tokens_router

router = APIRouter()
router.include_router(accounts_router)
router.include_router(teams_router)
router.include_router(libraries_router)
router.include_router(library_tokens_router)
