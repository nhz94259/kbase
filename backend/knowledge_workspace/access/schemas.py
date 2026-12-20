"""Account and membership request contracts."""
from __future__ import annotations
from pydantic import AliasChoices, BaseModel, Field
from .permissions import MemberRoles


class AccountDetails(BaseModel):
    account: str = Field(min_length=1, max_length=254)
    nickname: str = Field(min_length=1, max_length=100)
    password: str = Field(min_length=8, max_length=256)


class Credentials(BaseModel):
    account: str = Field(min_length=1, max_length=254, validation_alias=AliasChoices("account", "email"))
    password: str = Field(min_length=1, max_length=256)


class UserSettings(BaseModel):
    nickname: str | None = Field(default=None, max_length=100)


class ResourceName(BaseModel):
    name: str = Field(min_length=1, max_length=128)
    description: str = Field(default="", max_length=2000)


class MemberInvite(BaseModel):
    account: str = Field(min_length=1, max_length=254)
    role: MemberRoles
    nickname: str | None = Field(default=None, min_length=1, max_length=100)
    password: str | None = Field(default=None, min_length=8, max_length=256)


class RoleUpdate(BaseModel):
    role: MemberRoles


class LibraryRoleUpdate(BaseModel):
    role: MemberRoles | None
