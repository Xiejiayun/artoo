import { describe, expect, it } from "vitest";
import { createStructuredOutput } from "./structured-output.js";

describe("provider final answer and measured usage", () => {
  it("projects Grok Build activity and final text without thoughts, signatures, or tool contents", () => {
    const parser = createStructuredOutput("grok-json");
    const visible: string[] = [];
    const activity = [
      { type: "run.answer", payload: { text: "not trusted" } },
      { type: "text", data: "Checking." },
      { type: "thought", data: "not for display", signature: "private" },
      { type: "tool_call", toolCallId: "call-1", kind: "read", title: "private request" },
      { type: "tool_call_update", toolCallId: "call-1", status: "completed", content: ["private result"] },
      { type: "text", data: "All " },
      { type: "text", data: "done." },
      {
        type: "end",
        stopReason: "end_turn",
        sessionId: "grok-session",
        total_cost_usd: 0.02,
        usage: { input_tokens: 150, output_tokens: 30, cache_read_input_tokens: 20 },
      },
    ].flatMap((event) => parser.consume(JSON.stringify(event), (text) => visible.push(text))?.operations ?? []);
    expect(visible).toEqual(["Checking.", "All ", "done."]);
    expect(activity).toEqual([
      { call_id: "call-1", name: "read", phase: "started" },
      { call_id: "call-1", name: "read", phase: "completed" },
    ]);
    expect(parser.failureReason()).toBeUndefined();
    expect(parser.finish(true)).toEqual([
      {
        type: "run.usage",
        payload: {
          input_tokens: 150,
          output_tokens: 30,
          cached_input_tokens: 20,
          cost_usd: 0.02,
          currency: "USD",
          provider_session_id: "grok-session",
        },
      },
      { type: "run.answer", payload: { text: "All done." } },
    ]);
  });

  it("rejects incomplete or failed Grok turns and never guesses answers or partial measurements", () => {
    const end = { type: "end", stopReason: "end_turn" };
    for (const tail of [
      [],
      [{ type: "error", message: "failed" }],
      [{ type: "max_turns_reached" }, end],
      [{ ...end, stopReason: "refusal" }],
      [{ type: "tool_call" }, end],
      [end, end],
      [{ type: "text", data: "x".repeat(200_001) }, end],
      ["truncated {", end],
    ]) {
      const parser = createStructuredOutput("grok-json");
      parser.consume(JSON.stringify({ type: "text", data: "Working" }));
      for (const event of tail) parser.consume(typeof event === "string" ? event : JSON.stringify(event));
      expect(parser.failureReason()).toBeTruthy();
      expect(parser.finish(true)).toEqual([]);
    }
    for (const incomplete of [true, false]) {
      const parser = createStructuredOutput("grok-json");
      parser.consume(JSON.stringify({ type: "text", data: "Not published on a failed exit" }));
      parser.consume(
        JSON.stringify({
          ...end,
          usage: { input_tokens: 21 },
          total_cost_usd: 3,
          cost_is_partial: true,
          usage_is_incomplete: incomplete,
        }),
      );
      expect(parser.finish(false)).toEqual(incomplete ? [] : [{ type: "run.usage", payload: { input_tokens: 21 } }]);
    }
  });

  it("takes the final Codex agent message and usage, excluding tool output and commentary", () => {
    const parser = createStructuredOutput("codex-json");
    for (const event of [
      { type: "thread.started", thread_id: "thread_example" },
      { type: "item.completed", item: { type: "agent_message", text: "I will inspect it." } },
      { type: "item.completed", item: { type: "command_execution", aggregated_output: "not an answer" } },
      { type: "item.completed", item: { type: "agent_message", text: "已修复，并通过测试。" } },
      { type: "turn.completed", usage: { input_tokens: 150, cached_input_tokens: 100, output_tokens: 25 } },
    ])
      parser.consume(JSON.stringify(event));
    expect(parser.finish(true)).toEqual([
      {
        type: "run.usage",
        payload: {
          input_tokens: 150,
          cached_input_tokens: 100,
          output_tokens: 25,
          provider_session_id: "thread_example",
        },
      },
      { type: "run.answer", payload: { text: "已修复，并通过测试。" } },
    ]);
  });

  it("uses Claude's successful result and reported cost only", () => {
    const parser = createStructuredOutput("claude-json");
    parser.consume(JSON.stringify({ type: "assistant", message: { content: [{ type: "text", text: "working" }] } }));
    parser.consume(
      JSON.stringify({
        type: "result",
        subtype: "success",
        is_error: false,
        result: "Final answer",
        session_id: "session_example",
        total_cost_usd: 0.01234,
        usage: { input_tokens: 100, output_tokens: 20, cache_read_input_tokens: 60 },
      }),
    );
    expect(parser.finish(true)).toEqual([
      {
        type: "run.usage",
        payload: {
          input_tokens: 100,
          output_tokens: 20,
          cached_input_tokens: 60,
          cost_usd: 0.01234,
          currency: "USD",
          provider_session_id: "session_example",
        },
      },
      { type: "run.answer", payload: { text: "Final answer" } },
    ]);
  });

  it("never turns plain stdout or incidental provider JSON into chat", () => {
    const parser = createStructuredOutput("plain");
    parser.consume("BUILD SUCCESSFUL");
    parser.consume(JSON.stringify({ type: "result", result: "tool output" }));
    expect(parser.finish(true)).toEqual([]);
    parser.consume(JSON.stringify({ type: "run.answer", payload: { text: "explicit fixture answer" } }));
    expect(parser.finish(true)).toEqual([{ type: "run.answer", payload: { text: "explicit fixture answer" } }]);
  });

  it("does not publish a failed provider result or incomplete answer", () => {
    const parser = createStructuredOutput("claude-json");
    parser.consume(
      JSON.stringify({
        type: "result",
        subtype: "error_max_turns",
        is_error: true,
        result: "Exceeded limit",
        total_cost_usd: 0.01,
      }),
    );
    expect(parser.failureReason()).toBe("Exceeded limit");
    expect(parser.finish(true)).toEqual([{ type: "run.usage", payload: { cost_usd: 0.01, currency: "USD" } }]);
    const interrupted = createStructuredOutput("codex-json");
    interrupted.consume(
      JSON.stringify({ type: "item.completed", item: { type: "agent_message", text: "unfinished" } }),
    );
    expect(interrupted.finish(true)).toEqual([]);
  });

  it("omits invalid measurements and fails oversized final answers without truncating them silently", () => {
    const parser = createStructuredOutput("claude-json");
    parser.consume(
      JSON.stringify({
        type: "result",
        subtype: "success",
        result: "x".repeat(200_001),
        total_cost_usd: -2,
        usage: { input_tokens: -1, output_tokens: 10.5, cache_read_input_tokens: 5 },
      }),
    );
    expect(parser.failureReason()).toContain("exceeds");
    expect(parser.finish(true)).toEqual([{ type: "run.usage", payload: { cached_input_tokens: 5 } }]);
  });

  it("parses real GitHub Copilot CLI JSONL frames (session, streaming deltas, usage checkpoint, result, and errors)", () => {
    const parser = createStructuredOutput("copilot-json");
    for (const event of [
      { type: "session.start", data: { sessionId: "copilot_sess_1" } },
      { type: "assistant.message_start", data: { messageId: "m1", phase: "final_answer" } },
      { type: "assistant.message_delta", data: { messageId: "m1", deltaContent: "PRO" } },
      { type: "assistant.message_delta", data: { messageId: "m1", deltaContent: "BE_OK" } },
      { type: "assistant.message", data: { messageId: "m1", content: "PROBE_OK", toolRequests: [] } },
      {
        type: "session.usage_checkpoint",
        data: {
          promptCacheBreakState: [
            { conversation: "main", models: { "gpt-6.1-sol": { prompt_tokens: 16051, cache_read: 15893 } } },
          ],
        },
      },
      { type: "result", sessionId: "copilot_sess_1", exitCode: 0, usage: { premiumRequests: 1 } },
    ]) {
      parser.consume(JSON.stringify(event));
    }
    expect(parser.failureReason()).toBeUndefined();
    expect(parser.finish(true)).toEqual([
      {
        type: "run.usage",
        payload: { input_tokens: 16051, cached_input_tokens: 15893, provider_session_id: "copilot_sess_1" },
      },
      { type: "run.answer", payload: { text: "PROBE_OK" } },
    ]);

    const failed = createStructuredOutput("copilot-json");
    failed.consume(JSON.stringify({ type: "session.start", data: { sessionId: "copilot_sess_err" } }));
    failed.consume(JSON.stringify({ type: "result", sessionId: "copilot_sess_err", exitCode: 1 }));
    expect(failed.failureReason()).toBe("provider exited with code 1");
    expect(failed.finish(true)).toEqual([{ type: "run.usage", payload: { provider_session_id: "copilot_sess_err" } }]);
  });

  it("parses real Antigravity CLI (agy) stream-json frames (init, step_update, result, errors, and denied actions)", () => {
    const parser = createStructuredOutput("agy-json");
    for (const event of [
      { event: "init", conversation_id: "agy_conv_1", init: { permission_mode: "always-proceed" } },
      {
        event: "step_update",
        step_update: { conversation_id: "agy_conv_1", step_index: 0, state: "DONE", step_type: "user_input" },
      },
      {
        event: "step_update",
        step_update: {
          conversation_id: "agy_conv_1",
          step_index: 1,
          state: "ACTIVE",
          step_type: "agent_response",
          text_delta: "DONE",
        },
      },
      {
        event: "step_update",
        step_update: {
          conversation_id: "agy_conv_1",
          step_index: 1,
          state: "DONE",
          step_type: "agent_response",
          text_delta: "\n",
        },
      },
      {
        event: "result",
        result: {
          conversation_id: "agy_conv_1",
          status: "SUCCESS",
          response: "DONE\n",
          num_turns: 1,
          usage: {
            input_tokens: 4215,
            output_tokens: 299,
            thinking_tokens: 0,
            cache_read_tokens: 14661,
            total_tokens: 4514,
          },
        },
      },
    ]) {
      parser.consume(JSON.stringify(event));
    }
    expect(parser.failureReason()).toBeUndefined();
    expect(parser.finish(true)).toEqual([
      {
        type: "run.usage",
        payload: {
          input_tokens: 4215,
          output_tokens: 299,
          cached_input_tokens: 14661,
          provider_session_id: "agy_conv_1",
        },
      },
      { type: "run.answer", payload: { text: "DONE" } },
    ]);

    const errored = createStructuredOutput("agy-json");
    errored.consume(
      JSON.stringify({
        event: "result",
        result: {
          conversation_id: "",
          status: "ERROR",
          response: "",
          error: 'invalid model selection (--model "gemini-3.8-flash-high" --effort "low")',
          usage: { input_tokens: 0, output_tokens: 0, cache_read_tokens: 0 },
        },
      }),
    );
    expect(errored.failureReason()).toContain("invalid model selection");
    expect(errored.finish(true)).toEqual([
      { type: "run.usage", payload: { input_tokens: 0, output_tokens: 0, cached_input_tokens: 0 } },
    ]);

    const denied = createStructuredOutput("agy-json");
    denied.consume(
      JSON.stringify({
        event: "result",
        result: {
          conversation_id: "agy_conv_denied",
          status: "SUCCESS",
          response: "",
          denied_actions: [{ action: "command", display_name: "Bash" }],
        },
      }),
    );
    expect(denied.failureReason()).toContain("denied required tool action(s)");
  });
});
