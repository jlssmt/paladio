import asyncio

import pytest
from pydantic_ai import Agent
from pydantic_ai.messages import ModelResponse, TextPart, ToolCallPart
from pydantic_ai.models.function import FunctionModel

from app.agent.runner import InstrumentedMCPToolset
from app.agent.toolsets import get_allowed_tool_names
from app.mcp.server import mcp


@pytest.mark.asyncio
async def test_load_toolset_exposes_expense_tools_in_same_turn():
    """After load_toolset succeeds, the next model step is offered its tools."""
    allowed_tool_names = get_allowed_tool_names()
    toolset = InstrumentedMCPToolset(
        event_queue=asyncio.Queue(),
        turn_id="turn_test",
        tools_called=[],
        allowed_tool_names=allowed_tool_names,
        trip_id="trip_test",
        client=mcp,
    )
    seen_tools = []

    async def script(messages, info):
        seen_tools.append({tool.name for tool in info.function_tools})
        if len(seen_tools) == 1:
            return ModelResponse(
                parts=[ToolCallPart("load_toolset", {"toolset_name": "expenses"})]
            )
        return ModelResponse(parts=[TextPart("ok")])

    agent = Agent(
        model=FunctionModel(script),
        toolsets=[toolset.filtered(lambda ctx, tool: tool.name in allowed_tool_names)],
    )
    await agent.run("Grab vom Flughafen zum Hotel hat 1064 THB gekostet")

    assert "load_toolset" in seen_tools[0]
    assert "add_expense" not in seen_tools[0]
    assert {"add_expense", "update_expense"} <= seen_tools[1]
