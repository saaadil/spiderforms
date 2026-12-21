import math
import re
from datetime import datetime
from typing import Annotated, Literal

from pydantic import (
    AfterValidator,
    BaseModel,
    ConfigDict,
    Field,
    StrictBool,
    StrictFloat,
    StrictInt,
    StrictStr,
    model_validator,
)


def _strip_non_empty(value: str) -> str:
    """Strip surrounding whitespace and ensure the resulting string is non-empty."""
    cleaned = value.strip()
    if not cleaned:
        raise ValueError("Value must not be empty")
    return cleaned


def _strip_optional(value: str | None) -> str | None:
    if value is None:
        return None
    cleaned = value.strip()
    return cleaned or None


def build_ilike_pattern(raw: str | None) -> str | None:
    """Strip search text and escape SQL LIKE wildcards for case-insensitive ilike matching."""
    if raw is None:
        return None
    cleaned = raw.strip()
    if not cleaned:
        return None
    escaped = (
        cleaned.replace("\\", "\\\\")
        .replace("%", "\\%")
        .replace("_", "\\_")
    )
    return f"%{escaped}%"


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


FIELD_ID_PATTERN = re.compile(r"^[a-z][a-z0-9_]{0,63}$")


def _validate_field_id(value: str) -> str:
    cleaned = value.strip()
    if not FIELD_ID_PATTERN.match(cleaned):
        raise ValueError(
            "Field id must start with a lowercase letter and contain only lowercase letters, digits, and underscores (max 64 chars)"
        )
    return cleaned


ValidatedEmail = Annotated[str, AfterValidator(_normalize_email), Field(max_length=255)]
NonEmptyStr = Annotated[str, AfterValidator(_strip_non_empty)]
RollNumberStr = Annotated[str, AfterValidator(_normalize_roll_number), Field(max_length=40)]
FieldIdStr = Annotated[str, AfterValidator(_validate_field_id)]
ConditionScalar = StrictBool | StrictInt | StrictFloat | StrictStr


# --- Milestone 1: Auth & Admin ---

OfficeType = Literal["DEPARTMENT", "ADMIN_OFFICE"]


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


class ChangePasswordRequest(BaseModel):
    current_password: str = Field(min_length=1, max_length=128)
    new_password: str = Field(min_length=8, max_length=128)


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
    office_type: OfficeType
    email: ValidatedEmail
    full_name: Annotated[NonEmptyStr, Field(max_length=150)]
    password: str = Field(min_length=8, max_length=128)


class OfficeStatusUpdateRequest(BaseModel):
    is_active: bool


# --- Milestone 2: Forms & DAG Workflows ---


class OfficeDropdownResponse(BaseModel):
    model_config = ConfigDict(from_attributes=True)

    id: int
    name: str
    office_type: str


class FormFieldSchema(BaseModel):
    id: FieldIdStr
    label: Annotated[NonEmptyStr, Field(max_length=150)]
    type: Literal["text", "textarea", "number", "select", "checkbox", "date", "file"]
    required: bool = True
    options: list[Annotated[NonEmptyStr, Field(max_length=120)]] | None = None

    @model_validator(mode="after")
    def validate_options_by_type(self) -> "FormFieldSchema":
        if self.type == "select":
            if not self.options:
                raise ValueError("Select fields must define at least one option")
            if len(self.options) > 50:
                raise ValueError("Select fields cannot exceed 50 options")
            if len(set(self.options)) != len(self.options):
                raise ValueError("Select field options must be unique")
        elif self.options is not None:
            raise ValueError("Only select fields may define options")
        return self


class FormUpsertRequest(BaseModel):
    title: Annotated[NonEmptyStr, Field(max_length=200)]
    description: Annotated[
        Annotated[str, Field(max_length=2000)] | None,
        AfterValidator(_strip_optional),
    ] = None
    fields_schema: list[FormFieldSchema] = Field(default_factory=list, max_length=100)
    target_departments: list[int] | None = Field(default=None, max_length=100)
    target_years: list[int] | None = Field(default=None, max_length=4)

    @model_validator(mode="after")
    def validate_form_constraints(self) -> "FormUpsertRequest":
        field_ids = [f.id for f in self.fields_schema]
        if len(set(field_ids)) != len(field_ids):
            raise ValueError("Form field ids must be unique")

        if self.target_departments is not None:
            if any(dept_id <= 0 for dept_id in self.target_departments):
                raise ValueError("target_departments must contain positive office IDs")
            deduped_depts = sorted(set(self.target_departments))
            self.target_departments = deduped_depts or None

        if self.target_years is not None:
            if any(year < 1 or year > 4 for year in self.target_years):
                raise ValueError("target_years values must be between 1 and 4")
            deduped_years = sorted(set(self.target_years))
            self.target_years = deduped_years or None

        return self


class WorkflowConditionSchema(BaseModel):
    field: Annotated[NonEmptyStr, Field(max_length=100)]
    op: Literal["==", "!=", ">", ">=", "<", "<=", "in", "not_in"]
    value: ConditionScalar | list[ConditionScalar]

    @model_validator(mode="after")
    def validate_operator_value_pair(self) -> "WorkflowConditionSchema":
        def _check_scalar(item: ConditionScalar) -> None:
            if isinstance(item, float) and not math.isfinite(item):
                raise ValueError("Numeric condition values must be finite")
            if isinstance(item, str) and len(item) > 200:
                raise ValueError("String condition values cannot exceed 200 characters")

        if self.op in {"in", "not_in"}:
            if not isinstance(self.value, list) or len(self.value) == 0:
                raise ValueError(f"Operator '{self.op}' requires a non-empty list value")
            if len(self.value) > 50:
                raise ValueError(f"Operator '{self.op}' cannot exceed 50 items")
            for item in self.value:
                _check_scalar(item)
        elif self.op in {">", ">=", "<", "<="}:
            if isinstance(self.value, bool) or not isinstance(self.value, (int, float)):
                raise ValueError(f"Operator '{self.op}' requires a numeric value")
            _check_scalar(self.value)
        else:
            if isinstance(self.value, list):
                raise ValueError(f"Operator '{self.op}' requires a single scalar value")
            _check_scalar(self.value)
        return self


class WorkflowCompoundConditionSchema(BaseModel):
    logic: Literal["AND", "OR"]
    rules: list[WorkflowConditionSchema] = Field(min_length=1, max_length=10)


WorkflowNodeType = Literal["START", "OFFICE", "STUDENT_DEPARTMENT", "END"]
WorkflowEdgeCondition = WorkflowConditionSchema | WorkflowCompoundConditionSchema


class WorkflowNodeInput(BaseModel):
    client_id: Annotated[NonEmptyStr, Field(max_length=64)]
    node_type: WorkflowNodeType
    office_id: int | None = None
    pos_x: float = 0.0
    pos_y: float = 0.0

    @model_validator(mode="after")
    def validate_node(self) -> "WorkflowNodeInput":
        if not math.isfinite(self.pos_x) or not math.isfinite(self.pos_y):
            raise ValueError("Node coordinates must be finite numbers")
        if self.node_type == "OFFICE":
            if self.office_id is None or self.office_id <= 0:
                raise ValueError("OFFICE nodes must specify a valid positive office_id")
        elif self.office_id is not None:
            raise ValueError(f"{self.node_type} nodes must not specify an office_id")
        return self


class WorkflowEdgeInput(BaseModel):
    source_client_id: Annotated[NonEmptyStr, Field(max_length=64)]
    target_client_id: Annotated[NonEmptyStr, Field(max_length=64)]
    priority: int = Field(default=0, ge=0, le=1000)
    condition: WorkflowEdgeCondition | None = None

    @model_validator(mode="after")
    def reject_self_loop(self) -> "WorkflowEdgeInput":
        if self.source_client_id == self.target_client_id:
            raise ValueError("Self-loop edges are not allowed")
        return self


class WorkflowSaveRequest(BaseModel):
    nodes: list[WorkflowNodeInput] = Field(min_length=3, max_length=50)
    edges: list[WorkflowEdgeInput] = Field(min_length=2, max_length=200)

    @model_validator(mode="after")
    def validate_references(self) -> "WorkflowSaveRequest":
        client_ids = [n.client_id for n in self.nodes]
        if len(set(client_ids)) != len(client_ids):
            raise ValueError("Workflow node client_id values must be unique")
        if not any(
            n.node_type in ("OFFICE", "STUDENT_DEPARTMENT") for n in self.nodes
        ):
            raise ValueError(
                "Workflow must include at least one OFFICE or STUDENT_DEPARTMENT approval node"
            )

        valid_ids = set(client_ids)
        seen_conditional_priorities: set[tuple[str, int]] = set()
        for edge in self.edges:
            if edge.source_client_id not in valid_ids or edge.target_client_id not in valid_ids:
                raise ValueError("Workflow edge references an unknown node client_id")
            if edge.condition is not None:
                key = (edge.source_client_id, edge.priority)
                if key in seen_conditional_priorities:
                    raise ValueError(
                        f"Duplicate priority {edge.priority} on conditional edges from node '{edge.source_client_id}'"
                    )
                seen_conditional_priorities.add(key)
        return self


class WorkflowNodeResponse(BaseModel):
    id: int
    office_id: int | None
    office_name: str | None
    node_type: WorkflowNodeType
    pos_x: float
    pos_y: float


class WorkflowEdgeResponse(BaseModel):
    model_config = ConfigDict(from_attributes=True)

    id: int
    source_node_id: int
    target_node_id: int
    priority: int
    condition: dict | None


class FormStatusUpdateRequest(BaseModel):
    is_closed: bool


class FormSummaryResponse(BaseModel):
    id: int
    title: str
    description: str | None
    issued_by_office_id: int
    target_departments: list[int] | None
    target_years: list[int] | None
    is_published: bool
    is_closed: bool
    field_count: int
    created_at: datetime


class FormDetailResponse(BaseModel):
    id: int
    title: str
    description: str | None
    issued_by_office_id: int
    issued_by_office_name: str
    fields_schema: list[FormFieldSchema]
    target_departments: list[int] | None
    target_years: list[int] | None
    is_published: bool
    is_closed: bool
    created_at: datetime
    nodes: list[WorkflowNodeResponse]
    edges: list[WorkflowEdgeResponse]


class StudentFormSummaryResponse(BaseModel):
    id: int
    title: str
    description: str | None
    issued_by_office_id: int
    issued_by_office_name: str
    target_departments: list[int] | None
    target_years: list[int] | None
    created_at: datetime


class StudentFormDetailResponse(StudentFormSummaryResponse):
    fields_schema: list[FormFieldSchema]


# --- Milestone 3: Applications & Submissions ---

ApplicationStatus = Literal[
    "IN_PROGRESS", "CORRECTION_REQUIRED", "APPROVED", "REJECTED"
]
OfficeActionType = Literal["APPROVE", "REJECT", "REQUEST_CORRECTION"]
ApplicationHistoryAction = Literal[
    "SUBMITTED",
    "APPROVED",
    "REJECTED",
    "CORRECTION_REQUESTED",
    "RESUBMITTED",
]


class DocumentMetadataResponse(BaseModel):
    model_config = ConfigDict(from_attributes=True)

    id: int
    field_id: str
    original_filename: str
    mime_type: str
    file_size: int
    uploaded_at: datetime


class ApplicationHistoryResponse(BaseModel):
    id: int
    actor_user_id: int
    actor_name: str
    stage_office_id: int | None
    stage_office_name: str | None
    action: ApplicationHistoryAction
    comment: str | None
    timestamp: datetime


class ApplicationSummaryResponse(BaseModel):
    id: int
    form_id: int
    form_title: str
    student_id: int
    student_roll_number: str | None
    student_name: str
    status: ApplicationStatus
    current_node_id: int | None
    current_office_id: int | None
    current_office_name: str | None
    submitted_at: datetime
    completed_at: datetime | None


class ApplicationDetailResponse(ApplicationSummaryResponse):
    fields_schema: list[FormFieldSchema]
    answers: dict
    documents: list[DocumentMetadataResponse]
    history: list[ApplicationHistoryResponse]


class OfficeActionRequest(BaseModel):
    action: OfficeActionType
    comment: str | None = Field(default=None, max_length=2000)

    @model_validator(mode="after")
    def validate_comment_for_action(self) -> "OfficeActionRequest":
        if self.comment is not None:
            cleaned = self.comment.strip()
            self.comment = cleaned if cleaned else None
        if self.action in ("REJECT", "REQUEST_CORRECTION") and self.comment is None:
            raise ValueError(
                "Comment is required for REJECT and REQUEST_CORRECTION actions"
            )
        return self


# --- Milestone 4: Admin Global Audit & Operational Stats ---


class FormCompletionStat(BaseModel):
    form_id: int
    form_title: str
    completed_count: int
    approved_count: int
    rejected_count: int


class OfficeApplicationStat(BaseModel):
    office_id: int
    office_name: str
    office_type: OfficeType
    issued_applications: int
    pending_inbox: int
    actions_taken: int


class ApplicationTrendPoint(BaseModel):
    date: str
    submitted: int
    completed: int


class AdminStatsResponse(BaseModel):
    total_offices: int
    active_offices: int
    total_students: int
    total_forms: int
    published_forms: int
    total_applications: int
    applications_by_status: dict[str, int]
    completed_applications: int
    avg_processing_time_hours: float | None
    completed_by_form: list[FormCompletionStat]
    office_stats: list[OfficeApplicationStat]
    trends: list[ApplicationTrendPoint]


class HealthResponse(BaseModel):
    status: Literal["ok", "degraded"]
    database: Literal["ok", "error"]
    storage: Literal["ok", "error"]


class AdminResetPasswordRequest(BaseModel):
    new_password: str = Field(min_length=8, max_length=128)


class UserStatusUpdateRequest(BaseModel):
    is_active: bool
