from __future__ import annotations

import asyncio
from contextlib import suppress
import json
import logging
import os
import uuid
from typing import Any, AsyncGenerator, Optional, Set
from urllib.parse import urlsplit

from httpx import Timeout
from openai import DEFAULT_TIMEOUT, AsyncOpenAI
from pydantic_ai import Agent, RunContext
from pydantic_ai.models.google import GoogleModel
from pydantic_ai.models.ollama import OllamaModel
from pydantic_ai.models.openai import OpenAIChatModel
from pydantic_ai.settings import ModelSettings
from pydantic_ai.tool_manager import ToolManager
from pydantic_ai.mcp import MCPToolset
from sqlalchemy import select
from app.services.llm_service import LLMService
from app.services.hardware_service import HardwareService

from app.agent.events import AgentServerEvent
from app.agent.attachments import (
    AttachmentError,
    build_receipt_context,
    build_receipt_history,
    discard_receipt_uploads,
    scan_receipt_uploads,
)
from app.agent.prompts import build_system_prompt, build_trip_digest
from app.agent.session import (
    acquire_turn_lock,
    append_session_message,
    get_session_history,
    release_turn_lock,
)
from app.agent.toolsets import (
    detect_domain_toolsets,
    get_allowed_tool_names,
    get_domains_for_tools,
)
from app.application.trip_editing.expense_service import ExpenseService
from app.application.trip_editing.trip_service import TripService
from app.application.trip_editing.validation import ItineraryValidator
from app.db.models import TripParticipantModel, UserModel
from app.domain.schemas.itinerary_document import read_trip_budget
from app.engine.currency import convert_currency
from app.mcp.context import with_user_context
from app.mcp.server import mcp
from app.mcp.tools.context_info import TOOLSETS
from sqlalchemy.ext.asyncio import AsyncSession

logger = logging.getLogger(__name__)


def _trip_agent_connect_timeout(model: Any) -> Timeout | None:
    """Widen only the SDK's default connect window for HTTPS OpenAI SDK models."""
    if not isinstance(model, OpenAIChatModel):
        return None
    if model.settings and "timeout" in model.settings:
        return None
    if urlsplit(model.base_url).scheme != "https":
        return None
    client = model.client
    if not isinstance(client, AsyncOpenAI):
        return None
    timeout = client.timeout
    if timeout != DEFAULT_TIMEOUT or timeout.connect != 5.0:
        return None
    # A scalar request timeout is capped at the client's connect default.
    return Timeout(
        connect=12.0,
        read=timeout.read,
        write=timeout.write,
        pool=timeout.pool,
    )


def _sum_expenses_in_currency(expenses: list[Any], currency: str) -> float:
    """Convert each logged expense into the trip's canonical currency."""
    return sum(
        convert_currency(float(expense.amount), expense.currency or "EUR", currency)
        for expense in expenses
    )


def _carryover_domains(history: list[dict[str, Any]]) -> set[str]:
    """Returns the domains that were loaded or used in the previous turn."""
    if not history:
        return set()
    return set(history[-1].get("metadata", {}).get("active_domains", []))


class InstrumentedMCPToolset(MCPToolset):
    """
    Subclasses MCPToolset to intercept tool execution, emit real-time WebSocket events,
    and propagate mutations to the UI before returning to the model.
    """

    def __init__(
        self,
        event_queue: asyncio.Queue[AgentServerEvent],
        turn_id: str,
        tools_called: list[str],
        allowed_tool_names: Set[str],
        trip_id: str,
        cancel_event: Optional[asyncio.Event] = None,
        **kwargs: Any,
    ):
        kwargs.setdefault("tool_error_behavior", "error")
        super().__init__(**kwargs)
        self.event_queue = event_queue
        self.turn_id = turn_id
        self.tools_called = tools_called
        self.allowed_tool_names = allowed_tool_names
        self.loaded_toolsets: set[str] = set()
        self.trip_id = trip_id
        self.cancel_event = cancel_event

    async def call_tool(
        self,
        name: str,
        tool_args: dict[str, Any],
        ctx: RunContext[Any],
        tool: Any,
    ) -> Any:
        if self.cancel_event and self.cancel_event.is_set():
            raise asyncio.CancelledError("Turn was cancelled by user.")

        # Normalize or auto-inject active trip_id for tools operating within trip scope
        non_trip_tools = {
            "convert_currency",
            "load_toolset",
            "get_job_status",
            "cancel_job",
            "forget_taste_preference",
        }
        if name not in non_trip_tools and self.trip_id:
            val = tool_args.get("trip_id")
            if (
                val is None
                or not str(val).strip()
                or str(val).lower()
                in (
                    "your_trip_id",
                    "<trip_id>",
                    "current",
                    "current_trip",
                    "trip_id",
                    "string",
                )
            ):
                tool_args["trip_id"] = self.trip_id

        call_id = f"call_{uuid.uuid4().hex[:6]}"
        self.tools_called.append(name)

        # 1. Emit tool_call event
        await self.event_queue.put(
            AgentServerEvent(
                event="tool_call",
                turn_id=self.turn_id,
                call_id=call_id,
                tool=name,
                args=tool_args,
            )
        )

        try:
            raw_res = await super().call_tool(name, tool_args, ctx, tool)
        except Exception as e:
            await self.event_queue.put(
                AgentServerEvent(
                    event="tool_result",
                    turn_id=self.turn_id,
                    call_id=call_id,
                    tool=name,
                    ok=False,
                    summary=f"Tool '{name}' failed with error: {str(e)}",
                    error=str(e),
                )
            )
            raise e

        # Extract structured details from ToolResult or JSON representation
        res_data: dict[str, Any] = {}
        if (
            isinstance(raw_res, tuple)
            and len(raw_res) > 1
            and isinstance(raw_res[1], dict)
        ):
            res_data = raw_res[1]
        elif isinstance(raw_res, dict):
            res_data = raw_res
        elif hasattr(raw_res, "model_dump"):
            res_data = raw_res.model_dump()
        elif isinstance(raw_res, str):
            try:
                res_data = json.loads(raw_res)
            except Exception:
                res_data = {"summary": raw_res}

        ok = res_data.get("ok", True)
        summary = res_data.get("summary", f"Executed {name}")
        change_set = res_data.get("change_set")
        proposal = res_data.get("proposal")
        data = res_data.get("data")
        error_msg = res_data.get("error")

        if (
            name == "load_toolset"
            and ok
            and isinstance(data, dict)
            and data.get("toolset") in TOOLSETS
        ):
            self.allowed_tool_names.update(TOOLSETS[data["toolset"]])
            self.loaded_toolsets.add(data["toolset"])

        # 2. Emit proposal event if Tier C action requires user approval
        if proposal and isinstance(proposal, dict):
            await self.event_queue.put(
                AgentServerEvent(
                    event="proposal",
                    turn_id=self.turn_id,
                    proposal_id=proposal.get("proposal_id"),
                    tool=name,
                    summary=proposal.get("summary", summary),
                    diff=proposal.get("diff"),
                    expires_in_seconds=proposal.get("expires_in_seconds", 600),
                )
            )

        # 3. Emit trip_updated event if mutation altered the trip revision
        if change_set and isinstance(change_set, dict):
            revision = change_set.get("revision")
            undo_token = change_set.get("undo_token")
            changes = change_set.get("changes", [])
            affected_days = list(
                {c.get("day", 0) for c in changes if c.get("day", 0) > 0}
            )
            changed_stops = [c.get("stop_id") for c in changes if c.get("stop_id")]
            await self.event_queue.put(
                AgentServerEvent(
                    event="trip_updated",
                    turn_id=self.turn_id,
                    revision=revision,
                    summary=summary,
                    undo_token=undo_token,
                    affected_days=affected_days,
                    changed_stop_ids=changed_stops,
                )
            )

        # 4. Emit tool_result event
        await self.event_queue.put(
            AgentServerEvent(
                event="tool_result",
                turn_id=self.turn_id,
                call_id=call_id,
                tool=name,
                ok=ok,
                summary=summary,
                change_set=change_set,
                data=data,
                error=error_msg,
            )
        )

        return raw_res


class TripAgentRunner:
    """
    TripAgentRunner manages the execution of conversational turns for a trip.
    It builds the system prompt and trip digest, connects in-process to FastMCP tools,
    enforces turn locks and cancellation, and streams real-time events.
    """

    def __init__(
        self,
        model: Optional[Any] = None,
        model_name: Optional[str] = None,
        ollama_base_url: Optional[str] = None,
    ):
        self._explicit_model = model
        self.model_name = model_name

    @property
    def model(self) -> Optional[Any]:
        if self._explicit_model is not None:
            return self._explicit_model
        return LLMService.get_model(model_name=self.model_name)

    @model.setter
    def model(self, value: Any) -> None:
        self._explicit_model = value

    async def _resolve_vision_model(
        self,
        session: AsyncSession,
        provider: str | None,
        model_name: str | None,
        destination_id: str | None,
    ) -> Any:
        """Build exactly the configured model the user saw, or fail explicitly."""
        config = await LLMService.get_config_from_db(session)
        destination = LLMService.vision_destination(config)
        if (
            config.provider != (provider or "")
            or config.model != (model_name or "")
            or destination["id"] != (destination_id or "")
        ):
            raise AttachmentError(
                "The active AI model or its destination changed before the photo "
                "was sent. Choose the model again and retry.",
                code="VISION_MODEL_CHANGED",
            )
        try:
            vision_model = LLMService.create_model(config)
        except Exception as exc:
            logger.warning("Vision model setup failed: %s", type(exc).__name__)
            raise AttachmentError(
                "Vision AI is not available for the active model. Choose another "
                "model or use Paladio server OCR.",
                code="VISION_UNAVAILABLE",
            ) from exc

        profile = getattr(vision_model, "profile", None) or {}
        if profile.get("supports_image_input") is False:
            raise AttachmentError(
                "The active model does not accept images. Choose a vision-capable "
                "model or use Paladio server OCR.",
                code="VISION_UNSUPPORTED",
            )
        return vision_model

    async def run_turn(
        self,
        trip_id: str,
        user: UserModel,
        session: AsyncSession,
        user_message: str,
        ui_context: Optional[dict[str, Any]] = None,
        cancel_event: Optional[asyncio.Event] = None,
        attachment_ids: Optional[list[str]] = None,
        attachment_mode: str = "ocr",
        vision_provider: Optional[str] = None,
        vision_model_name: Optional[str] = None,
        vision_destination_id: Optional[str] = None,
    ) -> AsyncGenerator[AgentServerEvent, None]:
        turn_id = f"turn_{uuid.uuid4().hex[:8]}"

        # Yield turn_started immediately
        yield AgentServerEvent(event="turn_started", turn_id=turn_id)

        # Acquire turn lock
        locked = await acquire_turn_lock(trip_id, user.id)
        if not locked:
            yield AgentServerEvent(
                event="error",
                turn_id=turn_id,
                message="Another turn is currently executing for this trip. Please wait.",
                code="CONCURRENT_TURN",
            )
            return

        # Check host memory safety before launching local turn
        is_safe, mem_msg = HardwareService.check_memory_safety()
        if not is_safe:
            yield AgentServerEvent(
                event="error",
                turn_id=turn_id,
                message=mem_msg,
                code="LOW_MEMORY",
            )
            await release_turn_lock(trip_id)
            return

        event_queue: asyncio.Queue[AgentServerEvent] = asyncio.Queue()
        tools_called: list[str] = []
        worker_task: Optional[asyncio.Task[str]] = None
        vision_model: Optional[Any] = None

        try:
            # Receipt photos are extracted once, before the model sees the turn.
            # Vision is opt-in per message and never falls back to external OCR.
            if attachment_mode == "vision" and attachment_ids:
                try:
                    vision_model = await self._resolve_vision_model(
                        session,
                        vision_provider,
                        vision_model_name,
                        vision_destination_id,
                    )
                except AttachmentError as exc:
                    await discard_receipt_uploads(
                        trip_id, user.id, attachment_ids or []
                    )
                    yield AgentServerEvent(
                        event="error",
                        turn_id=turn_id,
                        message=str(exc),
                        code=exc.code,
                    )
                    return

            # 1. Fetch trip, itinerary, issues, and budget
            trip = await TripService.get_trip(trip_id, user, session)
            doc = TripService.get_document(trip)
            issues = await asyncio.to_thread(
                ItineraryValidator.validate_itinerary,
                doc,
                destination_city=trip.destination,
            )
            expenses = await ExpenseService.list_expenses(trip_id, user, session)
            expenses_currency = read_trip_budget(
                getattr(doc, "travel_constraints", None)
            )[1]
            total_spent = await asyncio.to_thread(
                _sum_expenses_in_currency, expenses, expenses_currency
            )

            # 2. Build system prompt and trip digest before any long network call.
            # The ORM objects below are not used after the vision commit because
            # commit expires them.
            requester_result = await session.execute(
                select(TripParticipantModel)
                .where(
                    TripParticipantModel.trip_id == trip_id,
                    TripParticipantModel.user_id == user.id,
                )
                .limit(1)
            )
            requester = requester_result.scalars().first()
            system_prompt = build_system_prompt(trip_id=trip_id)
            digest = build_trip_digest(
                doc=doc,
                trip=trip,
                issues=issues,
                expenses_total=total_spent,
                expenses_currency=expenses_currency,
                ui_context=ui_context,
                requester=requester,
            )
            history = await get_session_history(trip_id, user.id)
            previous_domains = _carryover_domains(history)

            # 3. Vision extraction is a network call: release the read-only pooled
            # transaction after trip access and digest construction, before the
            # image leaves the server. No image request happens before this point.
            if attachment_mode == "vision" and attachment_ids:
                await session.commit()

            # Photos are extracted once and their temp files deleted before the
            # model sees the turn. The image never enters the agent conversation.
            try:
                receipts = await scan_receipt_uploads(
                    trip_id=trip_id,
                    user_id=user.id,
                    upload_ids=attachment_ids or [],
                    mode=attachment_mode,
                    vision_model=vision_model,
                )
            except AttachmentError as exc:
                yield AgentServerEvent(
                    event="error",
                    turn_id=turn_id,
                    message=str(exc),
                    code=exc.code,
                )
                return
            receipt_domains = {"expenses"} if receipts else set()
            receipt_context = build_receipt_context(receipts, user_message)
            history_user_message = (
                build_receipt_history(receipts, user_message)
                if receipts
                else user_message
            )

            # 4. Dynamic domain selection: keywords now, domains used last turn next
            detected_domains = (
                detect_domain_toolsets(user_message)
                | previous_domains
                | receipt_domains
            )
            allowed_tool_names = get_allowed_tool_names(detected_domains)

            # 5. Build instrumented MCP toolset
            toolset = InstrumentedMCPToolset(
                event_queue=event_queue,
                turn_id=turn_id,
                tools_called=tools_called,
                allowed_tool_names=allowed_tool_names,
                trip_id=trip_id,
                cancel_event=cancel_event,
                client=mcp,
            )
            filtered_toolset = toolset.filtered(
                lambda ctx, t: t.name in allowed_tool_names
            )

            # 6. Build recent conversation context
            history_prompt = ""
            if history:
                prev_lines = ["--- RECENT CONVERSATION ---"]
                for h in history[-6:]:
                    prev_lines.append(
                        f"{h.get('role', 'user').capitalize()}: {h.get('content', '')}"
                    )
                prev_lines.append("--- END CONVERSATION ---\n")
                history_prompt = "\n".join(prev_lines)

            composed_prompt = (
                f"{digest}\n\n{history_prompt}{receipt_context}"
                f"User message:\n{user_message or '(photo only)'}"
            )

            # 7. Instantiate agent with dynamic hardware-safe settings. A vision
            # turn reuses the exact model instance that read the photo, so the
            # provider/model cannot change mid-turn.
            active_model = (
                vision_model
                or self._explicit_model
                or await LLMService.get_model_async(
                    session=session, model_name=self.model_name
                )
            )
            # Release the pooled connection before the long model streaming phase.
            await session.commit()
            max_tokens = int(os.getenv("TRIP_AGENT_MAX_TOKENS", "1024"))
            model_settings_kwargs: dict[str, Any] = {
                "max_tokens": max_tokens,
            }
            connect_timeout = _trip_agent_connect_timeout(active_model)
            if connect_timeout is not None:
                model_settings_kwargs["timeout"] = connect_timeout
            if (
                isinstance(active_model, OpenAIChatModel)
                and active_model.model_name.split(":", 1)[0] == "deepseek-v4.1-flash"
                and urlsplit(active_model.base_url).hostname == "ollama.com"
            ):
                model_settings_kwargs["openai_reasoning_effort"] = "max"
            if not isinstance(active_model, GoogleModel):
                model_settings_kwargs["parallel_tool_calls"] = False
            if (
                isinstance(active_model, OllamaModel)
                or type(active_model).__name__ == "OllamaModel"
            ):
                hardware = HardwareService.get_hardware_profile()
                model_settings_kwargs["extra_body"] = {
                    "options": {
                        "num_ctx": hardware.recommended_num_ctx,
                        "num_thread": hardware.recommended_num_thread,
                    },
                    "keep_alive": hardware.keep_alive,
                }

            agent = Agent(
                model=active_model,
                system_prompt=system_prompt,
                toolsets=[filtered_toolset],
                retries=2,
                model_settings=ModelSettings(**model_settings_kwargs),
            )

            async def _agent_worker() -> str:
                async with with_user_context(
                    user=user,
                    session=session,
                    auth_mode="trip_agent_ws",
                ):
                    if cancel_event and cancel_event.is_set():
                        raise asyncio.CancelledError("Turn cancelled by user.")
                    accumulated_text = ""
                    # parallel_tool_calls=False is only a provider hint; some providers
                    # still return several calls, and all tools share the turn's
                    # single AsyncSession, so tools must run one at a time.
                    with ToolManager.parallel_execution_mode("sequential"):
                        async with agent.run_stream(composed_prompt) as stream_res:
                            async for chunk in stream_res.stream_text(delta=True):
                                if cancel_event and cancel_event.is_set():
                                    raise asyncio.CancelledError(
                                        "Turn cancelled by user."
                                    )
                                accumulated_text += chunk
                                await event_queue.put(
                                    AgentServerEvent(
                                        event="token",
                                        turn_id=turn_id,
                                        token=chunk,
                                    )
                                )
                    return accumulated_text

            worker_task = asyncio.create_task(_agent_worker())

            # Read queue while worker is running
            while not worker_task.done() or not event_queue.empty():
                if cancel_event and cancel_event.is_set():
                    if not worker_task.done():
                        worker_task.cancel()
                    break
                try:
                    ev = await asyncio.wait_for(event_queue.get(), timeout=0.05)
                    if cancel_event and cancel_event.is_set():
                        if not worker_task.done():
                            worker_task.cancel()
                        break
                    yield ev
                except asyncio.TimeoutError:
                    if cancel_event and cancel_event.is_set():
                        if not worker_task.done():
                            worker_task.cancel()
                        break

            if (cancel_event and cancel_event.is_set()) or (
                worker_task and worker_task.cancelled()
            ):
                if worker_task and not worker_task.done():
                    worker_task.cancel()
                if worker_task:
                    with suppress(asyncio.CancelledError):
                        await worker_task
                yield AgentServerEvent(
                    event="warning",
                    turn_id=turn_id,
                    message="Turn cancelled by user.",
                    code="CANCELLED",
                )
                return

            final_text = await worker_task

            # Save to Redis session thread
            await append_session_message(trip_id, user.id, "user", history_user_message)
            active_domains = (
                toolset.loaded_toolsets
                | get_domains_for_tools(tools_called)
                | receipt_domains
            )
            await append_session_message(
                trip_id,
                user.id,
                "assistant",
                final_text,
                metadata={"active_domains": sorted(active_domains)},
            )

            yield AgentServerEvent(
                event="turn_done",
                turn_id=turn_id,
                final_text=final_text,
                tools_called=tools_called,
            )

        except asyncio.CancelledError:
            yield AgentServerEvent(
                event="warning",
                turn_id=turn_id,
                message="Turn execution was cancelled.",
                code="CANCELLED",
            )
        except Exception as e:
            logger.exception(f"Error in TripAgentRunner turn {turn_id}: {e}")
            err_str = str(e)
            err_lower = err_str.lower()
            if (
                "413" in err_str
                or "429" in err_str
                or "rate limit" in err_lower
                or "ratelimit" in err_lower
                or "tpm" in err_lower
            ):
                user_msg = (
                    "Provider token rate limit exceeded (TPM/RPM limit reached). "
                    "Please wait a few moments before trying again, or configure a higher-capacity provider in Settings."
                )
                yield AgentServerEvent(
                    event="error",
                    turn_id=turn_id,
                    message=user_msg,
                    code="RATE_LIMIT_EXCEEDED",
                )
            elif (
                "403" in err_str
                or "access denied" in err_lower
                or "network settings" in err_lower
                or "forbidden" in err_lower
            ):
                yield AgentServerEvent(
                    event="error",
                    turn_id=turn_id,
                    message=err_str,
                    code="ACCESS_DENIED",
                )
            elif (
                "401" in err_str
                or "unauthorized" in err_lower
                or "invalid api key" in err_lower
            ):
                yield AgentServerEvent(
                    event="error",
                    turn_id=turn_id,
                    message=err_str,
                    code="AUTH_FAILED",
                )
            else:
                yield AgentServerEvent(
                    event="error",
                    turn_id=turn_id,
                    message=err_str,
                    code="INTERNAL_ERROR",
                )
        finally:
            if worker_task and not worker_task.done():
                worker_task.cancel()
                with suppress(asyncio.CancelledError):
                    await worker_task
            await release_turn_lock(trip_id)
