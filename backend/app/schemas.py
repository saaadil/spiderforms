from datetime import datetime
from typing import Annotated, Literal

from pydantic import AfterValidator, BaseModel, ConfigDict, Field


def _strip_non_empty(value: str) -> str:
    """Strip surrounding whitespace and ensure the resulting string is non-empty."""
    cleaned = value.strip()
    if not cleaned:
        raise ValueError("Value must not be empty")
    return cleaned


def _normalize_roll_number(value: str) -> str:
    """Strip, validate non-empty, uppercase, and reject '@' or whitespace in roll numbers."""
    cleaned = _strip_non_empty(value).upper()
    if "@" in cleaned or any(ch.isspace() for ch in cleaned):
        raise ValueError("Roll number must not contain '@' or whitespace")
    return cleaned


def _normalize_email(value: str) -> str:
    """Strip, lowercase, and validate basic email structure without strict TLD checks."""
    cleaned = value.strip().lower()
    local, sep, domain = cleaned.partition("@")
    if (
        not sep
        or not local
        or not domain
        or "@" in domain
        or any(ch.isspace() for ch in cleaned)
    ):
        raise ValueError("Invalid email address")
    return cleaned


ValidatedEmail = Annotated[str, AfterValidator(_normalize_email), Field(max_length=255)]
NonEmptyStr = Annotated[str, AfterValidator(_strip_non_empty)]
RollNumberStr = Annotated[str, AfterValidator(_normalize_roll_number), Field(max_length=40)]


class StudentSignupRequest(BaseModel):
    roll_number: RollNumberStr
    email: ValidatedEmail
    full_name: Annotated[NonEmptyStr, Field(max_length=150)]
    password: str = Field(min_length=8, max_length=128)
    department_id: int
    academic_year: int = Field(ge=1, le=4)


class LoginRequest(BaseModel):
    identifier: Annotated[NonEmptyStr, Field(max_length=255)]
    password: str = Field(max_length=128)


class UserResponse(BaseModel):
    model_config = ConfigDict(from_attributes=True)

    id: int
    roll_number: str | None
    email: str
    full_name: str
    role: str
    office_id: int | None
    department_id: int | None
    academic_year: int | None
    is_active: bool


class TokenResponse(BaseModel):
    access_token: str
    token_type: str = "bearer"
    user: UserResponse


class DepartmentPublicResponse(BaseModel):
    model_config = ConfigDict(from_attributes=True)

    id: int
    name: str


class OfficeUserResponse(BaseModel):
    model_config = ConfigDict(from_attributes=True)

    id: int
    email: str
    full_name: str
    is_active: bool


class OfficeWithUserResponse(BaseModel):
    model_config = ConfigDict(from_attributes=True)

    id: int
    name: str
    office_type: str
    is_active: bool
    created_at: datetime
    office_user: OfficeUserResponse | None = None


class CreateOfficeRequest(BaseModel):
    name: Annotated[NonEmptyStr, Field(max_length=120)]
    office_type: Literal["DEPARTMENT", "ADMIN_OFFICE"]
    email: ValidatedEmail
    full_name: Annotated[NonEmptyStr, Field(max_length=150)]
    password: str = Field(min_length=8, max_length=128)


class OfficeStatusUpdateRequest(BaseModel):
    is_active: bool
