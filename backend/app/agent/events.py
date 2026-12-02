from __future__ import annotations

import time
from typing import Any, Literal, Optional

from pydantic import BaseModel, Field, model_validator

# Server-to-Client Event Types
ServerEventType = Literal[
    "history",
    "turn_started",
    "token",
    "tool_call",
    "tool_result",
    "proposal",
    "trip_updated",
    "warning",
    "error",
    "turn_done",
]

# Client-to-Server Message Types
ClientMessageType = Literal[
    "user_message",
    "approve",
    "reject",
    "cancel",
    "undo",
    "clear",
]


class AgentHistoryMessage(BaseModel):
    """A stored conversation entry, without internal metadata."""

    role: Literal["user", "assistant"]
    content: str
    timestamp: float


class AgentServerEvent(BaseModel):
    """Event streamed from server to client over WebSocket."""

    event: ServerEventType
    turn_id: str = ""
    timestamp: float = Field(default_factory=time.time)

    # Payload fields depending on event type
    token: Optional[str] = None
    messages: Optional[list[AgentHistoryMessage]] = None

    # tool_call
    call_id: Optional[str] = None
    tool: Optional[str] = None
    args: Optional[dict[str, Any]] = None

    # tool_result
    ok: Optional[bool] = None
    summary: Optional[str] = None
    change_set: Optional[dict[str, Any]] = None
    data: Optional[Any] = None

    # proposal
    proposal_id: Optional[str] = None
    diff: Optional[dict[str, Any]] = None
    expires_in_seconds: Optional[int] = None

    # trip_updated
    revision: Optional[int] = None
    undo_token: Optional[str] = None
    affected_days: Optional[list[int]] = None
    changed_stop_ids: Optional[list[str]] = None

    # warning / error
    message: Optional[str] = None
    code: Optional[str] = None

    # turn_done
    final_text: Optional[str] = None
    tools_called: Optional[list[str]] = None


class AgentClientMessage(BaseModel):
    """Message received from client over WebSocket."""

    type: ClientMessageType
    message: Optional[str] = None
    attachment_ids: Optional[list[str]] = None
    attachment_mode: Literal["ocr", "vision"] = "ocr"
    vision_provider: Optional[str] = Field(default=None, max_length=200)
    vision_model: Optional[str] = Field(default=None, max_length=200)
    vision_destination_id: Optional[str] = Field(default=None, max_length=200)
    proposal_id: Optional[str] = None
    ui_context: Optional[dict[str, Any]] = None
    undo_token: Optional[str] = None
    revision: Optional[int] = None

    @model_validator(mode="after")
    def _vision_choice_is_explicit_and_complete(self) -> AgentClientMessage:
        if self.attachment_mode == "vision":
            if not self.attachment_ids:
                raise ValueError("Vision AI requires an attached photo.")
            if not (self.vision_provider or "").strip():
                raise ValueError("Vision AI requires the active provider name.")
            if not (self.vision_model or "").strip():
                raise ValueError("Vision AI requires the active model name.")
            if not (self.vision_destination_id or "").strip():
                raise ValueError("Vision AI requires the active destination.")
        return self
