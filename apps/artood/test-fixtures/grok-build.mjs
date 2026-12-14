import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const args = process.argv.slice(2);
if (args[0] === "--version") {
  console.log("grok 0.1.2");
} else if (args[0] === "--help") {
  console.log(
    "grok --prompt-file --output-format --permission-mode --tools --rules --verbatim --no-auto-update --deny --model --reasoning-effort",
  );
} else {
  const argument = (name) => {
    const index = args.indexOf(name);
    assert.notEqual(index, -1, `Expected ${name}`);
    return args[index + 1];
  };
  assert.match(readFileSync(argument("--prompt-file"), "utf8"), /Read the fixture workspace/);
  assert.equal(argument("--model"), "grok-fixture");
  assert.equal(argument("--reasoning-effort"), "high");
  assert.equal(argument("--output-format"), "streaming-json");
  assert.equal(argument("--permission-mode"), "dontAsk");
  assert.match(argument("--rules"), /Do not edit files/);
  assert.deepEqual(
    args.flatMap((flag, index) => (flag === "--deny" ? [args[index + 1]] : [])),
    ["MCPTool(*)", "Bash"],
  );
  assert.equal(argument("--tools"), "read_file,grep,list_dir");
  assert.ok(args.includes("--verbatim"));
  assert.ok(!args.join(" ").includes("Read the fixture workspace"));
  for (const event of [
    { type: "thought", data: "private-fixture-thought" },
    { type: "tool_call", kind: "read", toolCallId: "read-1", title: "private-fixture-tool-input" },
    { type: "tool_call_update", toolCallId: "read-1", status: "completed", content: ["private-fixture-result"] },
    { type: "text", data: "Fixture workspace " },
    { type: "text", data: "checked." },
    {
      type: "end",
      stopReason: "end_turn",
      sessionId: "grok-fixture-session",
      usage: { input_tokens: 20, output_tokens: 6 },
    },
  ])
    console.log(JSON.stringify(event));
}
