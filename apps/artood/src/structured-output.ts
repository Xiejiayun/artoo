import {
  RunAnswerPayloadSchema,
  RunUsagePayloadSchema,
  type RunActivityPayload,
  type RunUsagePayload,
} from "@artoo/domain";
import type { RunEvent } from "@artoo/protocol";
import { createStructuredActivity } from "./structured-activity.js";

export type ProcessOutputFormat = "plain" | "codex-json" | "claude-json" | "copilot-json" | "agy-json" | "grok-json";
type RecordValue = Record<string, unknown>;
const record = (value: unknown): RecordValue | undefined =>
  value !== null && typeof value === "object" && !Array.isArray(value) ? (value as RecordValue) : undefined;

/**
 * JSONL contracts: Codex, Claude Code, GitHub Copilot CLI (`--output-format json --stream on`),
 * and Antigravity CLI (`--output-format stream-json`). Intermediate assistant/tool messages
 * remain audit output; only the terminal provider answer becomes room chat.
 */
export function createStructuredOutput(format: ProcessOutputFormat, sanitize?: (text: string) => string) {
  const activity = createStructuredActivity(format, sanitize);
  let candidate: string | undefined;
  let copilotStreamedText = "";
  let agyStreamedText = "";
  let grokText = "";
  let grokEnded = false;
  let answer: string | undefined;
  let usage: RunUsagePayload | undefined;
  let sessionId: string | undefined;
  let failure: string | undefined;

  function saveUsage(value: RecordValue | undefined, cost?: unknown) {
    const fields: RunUsagePayload = {};
    const count = (key: string) => {
      const number = value?.[key];
      return typeof number === "number" && Number.isSafeInteger(number) && number >= 0 ? number : undefined;
    };
    const input = count("input_tokens") ?? count("prompt_tokens"),
      output = count("output_tokens");
    const cached =
      count(format === "claude-json" || format === "grok-json" ? "cache_read_input_tokens" : "cached_input_tokens") ??
      count("cache_read_tokens") ??
      count("cache_read");
    if (input !== undefined) fields.input_tokens = input;
    if (output !== undefined) fields.output_tokens = output;
    if (cached !== undefined) fields.cached_input_tokens = cached;
    if (typeof cost === "number" && Number.isFinite(cost) && cost >= 0) {
      fields.cost_usd = cost;
      fields.currency = "USD";
    }
    if (sessionId !== undefined) fields.provider_session_id = sessionId;
    if (Object.keys(fields).length > 0) usage = fields;
  }

  function recordCandidateText(raw: unknown) {
    if (typeof raw !== "string") return;
    const trimmed = raw.trim();
    if (!trimmed) return;
    const valid = RunAnswerPayloadSchema.safeParse({ text: trimmed });
    if (valid.success) candidate = valid.data.text;
    else if (trimmed.length > 200_000) failure = "assistant answer exceeds 200000 characters";
  }

  function recordFinalAnswerText(raw: unknown) {
    if (typeof raw !== "string") return;
    const trimmed = raw.trim();
    if (!trimmed) return;
    const valid = RunAnswerPayloadSchema.safeParse({ text: trimmed });
    if (valid.success) answer = valid.data.text;
    else if (trimmed.length > 200_000) failure = "assistant answer exceeds 200000 characters";
  }

  return {
    consume(line: string, reportOutput?: (text: string) => void): RunActivityPayload | undefined {
      if (format !== "grok-json") reportOutput?.(line);
      let parsed: unknown;
      try {
        parsed = JSON.parse(line);
      } catch {
        if (format === "grok-json" && line.trim()) failure ??= "Invalid Grok Build streaming JSON";
        return;
      }
      const event = record(parsed);
      if (!event) return;
      const observed = activity(event);
      if (format === "codex-json") {
        if (event.type === "thread.started" && typeof event.thread_id === "string" && event.thread_id.length <= 500)
          sessionId = event.thread_id;
        const item = record(event.item);
        if (event.type === "item.completed" && item?.type === "agent_message") {
          const valid = RunAnswerPayloadSchema.safeParse({ text: item.text });
          if (valid.success) candidate = valid.data.text;
          else if (typeof item.text === "string" && item.text.length > 200_000)
            failure = "assistant answer exceeds 200000 characters";
        }
        if (event.type === "turn.completed") {
          answer = candidate;
          saveUsage(record(event.usage));
        }
        if (event.type === "turn.failed" || event.type === "error") {
          const error = record(event.error);
          failure =
            typeof error?.message === "string"
              ? error.message
              : typeof event.message === "string"
                ? event.message
                : "provider reported a failed turn";
          answer = undefined;
        }
      } else if (format === "claude-json") {
        if (typeof event.session_id === "string" && event.session_id.length <= 500) sessionId = event.session_id;
        if (event.type !== "result") return observed;
        // Claude's result cost is a client estimate, cumulative over the session
        // (including earlier resumed activity), not an incremental Run bill.
        saveUsage(record(event.usage), event.total_cost_usd);
        if (event.is_error === true || (typeof event.subtype === "string" && event.subtype !== "success")) {
          failure =
            typeof event.result === "string" && event.result !== "" ? event.result : "provider reported a failed turn";
          answer = undefined;
          return observed;
        }
        const valid = RunAnswerPayloadSchema.safeParse({ text: event.result });
        if (valid.success) answer = valid.data.text;
        else if (typeof event.result === "string" && event.result.length > 200_000)
          failure = "assistant answer exceeds 200000 characters";
      } else if (format === "copilot-json") {
        const data = record(event.data);
        if (event.type === "session.start" && typeof data?.sessionId === "string" && data.sessionId.length <= 500) {
          sessionId = data.sessionId;
        } else if (event.type === "assistant.message_start") {
          copilotStreamedText = "";
        } else if (event.type === "assistant.message_delta" && typeof data?.deltaContent === "string") {
          if (copilotStreamedText.length <= 200_001) copilotStreamedText += data.deltaContent;
        } else if (event.type === "assistant.message") {
          const content = typeof data?.content === "string" ? data.content : copilotStreamedText;
          if (content.trim().length > 0) recordCandidateText(content);
          copilotStreamedText = "";
        } else if (event.type === "session.usage_checkpoint" && Array.isArray(data?.promptCacheBreakState)) {
          let promptTokens: number | undefined;
          let cacheRead: number | undefined;
          for (const rawEntry of data.promptCacheBreakState) {
            const models = record(record(rawEntry)?.models);
            if (!models) continue;
            for (const rawModel of Object.values(models)) {
              const metrics = record(rawModel);
              if (typeof metrics?.prompt_tokens === "number" && Number.isSafeInteger(metrics.prompt_tokens)) {
                promptTokens = metrics.prompt_tokens;
              }
              if (typeof metrics?.cache_read === "number" && Number.isSafeInteger(metrics.cache_read)) {
                cacheRead = metrics.cache_read;
              }
            }
          }
          if (promptTokens !== undefined || cacheRead !== undefined) {
            saveUsage({ prompt_tokens: promptTokens, cache_read: cacheRead });
          }
        } else if (event.type === "error" || event.type === "session.error") {
          const errorMsg =
            typeof data?.message === "string"
              ? data.message
              : typeof event.message === "string"
                ? event.message
                : "provider reported a failed turn";
          failure = errorMsg;
          answer = undefined;
        } else if (event.type === "result") {
          if (typeof event.sessionId === "string" && event.sessionId.length <= 500) sessionId = event.sessionId;
          const exitCode = typeof event.exitCode === "number" ? event.exitCode : 0;
          if (exitCode !== 0) {
            failure =
              typeof event.error === "string" && event.error.trim().length > 0
                ? event.error.trim()
                : `provider exited with code ${exitCode}`;
            answer = undefined;
          } else {
            if (candidate !== undefined) answer = candidate;
            else if (copilotStreamedText.trim().length > 0) recordFinalAnswerText(copilotStreamedText);
          }
          if (sessionId !== undefined && usage === undefined) {
            usage = { provider_session_id: sessionId };
          } else if (sessionId !== undefined && usage !== undefined && usage.provider_session_id === undefined) {
            usage = { ...usage, provider_session_id: sessionId };
          }
        }
      } else if (format === "grok-json") {
        if (grokEnded) {
          failure ??= "Unexpected Grok Build event after end";
        } else if (event.type === "text" && typeof event.data === "string") {
          if (grokText.length + event.data.length > 200_000) failure ??= "assistant answer exceeds 200000 characters";
          else {
            grokText += event.data;
            reportOutput?.(event.data);
          }
        } else if (event.type === "tool_call") {
          grokText = "";
        } else if (event.type === "max_turns_reached") {
          failure ??= "Grok Build reached its turn limit";
        } else if (event.type === "error" || event.type === "end") {
          grokEnded = true;
          if (typeof event.sessionId === "string" && event.sessionId.length > 0 && event.sessionId.length <= 500)
            sessionId = event.sessionId;
          const partial = event.usage_is_incomplete === true;
          saveUsage(
            partial ? undefined : record(event.usage),
            partial || event.cost_is_partial === true ? undefined : event.total_cost_usd,
          );
          if (event.type === "error") {
            failure ??= "Grok Build reported a failed turn";
          } else if (event.stopReason !== "end_turn") {
            failure ??= "Grok Build stopped before completing the turn";
          } else {
            recordFinalAnswerText(grokText);
            if (!answer) failure ??= "Grok Build did not return a final answer";
          }
        }
      } else if (format === "agy-json") {
        if (event.event === "init") {
          if (typeof event.conversation_id === "string" && event.conversation_id.length <= 500) {
            sessionId = event.conversation_id;
          }
        } else if (event.event === "step_update") {
          const update = record(event.step_update);
          if (!update) return observed;
          if (typeof update.conversation_id === "string" && update.conversation_id.length <= 500) {
            sessionId = update.conversation_id;
          }
          if (update.step_type === "agent_response") {
            if (typeof update.text_delta === "string") {
              if (agyStreamedText.length <= 200_001) agyStreamedText += update.text_delta;
            }
            if (update.state === "DONE") {
              if (agyStreamedText.trim().length > 0) recordCandidateText(agyStreamedText);
              agyStreamedText = "";
              if (update.usage) saveUsage(record(update.usage));
            }
          }
        } else if (event.event === "result") {
          const res = record(event.result);
          if (!res) return observed;
          if (
            typeof res.conversation_id === "string" &&
            res.conversation_id.length > 0 &&
            res.conversation_id.length <= 500
          ) {
            sessionId = res.conversation_id;
          }
          saveUsage(record(res.usage));
          if (res.status !== "SUCCESS") {
            failure =
              typeof res.error === "string" && res.error.trim().length > 0
                ? res.error.trim()
                : "provider reported a failed turn";
            answer = undefined;
            return observed;
          }
          if (typeof res.response === "string" && res.response.trim().length > 0) {
            recordFinalAnswerText(res.response);
          } else if (candidate !== undefined) {
            answer = candidate;
          } else if (Array.isArray(res.denied_actions) && res.denied_actions.length > 0) {
            const deniedNames = res.denied_actions
              .map((entry) => {
                const item = record(entry);
                return typeof item?.action === "string"
                  ? item.action
                  : typeof item?.display_name === "string"
                    ? item.display_name
                    : "tool";
              })
              .join(", ");
            failure = `Antigravity CLI denied required tool action(s) in headless mode: ${deniedNames}`;
            answer = undefined;
          }
        }
      } else {
        // Deterministic/custom adapters may deliberately emit protocol frames.
        // Plain logs or provider-shaped JSON are never guessed to be answers.
        if (event.type === "run.answer") {
          const valid = RunAnswerPayloadSchema.safeParse(event.payload);
          if (valid.success) answer = valid.data.text;
        } else if (event.type === "run.usage") {
          const valid = RunUsagePayloadSchema.safeParse(event.payload);
          if (valid.success) usage = valid.data;
        }
      }
      return observed;
    },
    finish(success: boolean): RunEvent[] {
      const events: RunEvent[] = [];
      if (usage !== undefined) events.push({ type: "run.usage", payload: usage });
      if (success && failure === undefined && answer !== undefined)
        events.push({ type: "run.answer", payload: { text: answer } });
      return events;
    },
    failureReason(): string | undefined {
      if (format === "grok-json" && !grokEnded) return failure ?? "Grok Build exited without a terminal event";
      return failure;
    },
  };
}
