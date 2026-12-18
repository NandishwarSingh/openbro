import { afterEach, expect, test } from "bun:test";
import { join } from "node:path";
import { createBrain, replyOf } from "../src/brain";

const brains: { close: () => void }[] = [];
afterEach(() => brains.splice(0).forEach((brain) => brain.close()));

function setup() {
  const brain = createBrain({ command: ["bun", join(import.meta.dir, "fake-claude.ts")], model: "claude-opus-5-5", effort: "low", system: "Be brief." });
  brains.push(brain);
  return brain;
}

test("asks a headless claude with no tools, settings, MCP servers or API key, and returns its answer", async () => {
  process.env.ANTHROPIC_API_KEY = "a key that must not reach the brain";
  const answer = JSON.parse(await setup().think("kal ka timetable?"));
  delete process.env.ANTHROPIC_API_KEY;
  expect(answer.prompt).toBe("kal ka timetable?");
  expect(answer.apiKey).toBeNull();
  const args: string[] = answer.args;
  const after = (flag: string) => args[args.indexOf(flag) + 1];
  expect(args).toContain("-p");
  expect(after("--model")).toBe("claude-opus-5-5");
  expect(after("--effort")).toBe("low");
  expect(after("--system-prompt")).toBe("Be brief.");
  expect(after("--tools")).toBe("");
  expect(after("--setting-sources")).toBe("");
  expect(after("--mcp-config")).toBe('{"mcpServers":{}}');
  expect(args).toContain("--strict-mcp-config");
  expect(args).toContain("--no-session-persistence");
});

test("uses a fresh process for every question", async () => {
  const brain = setup();
  const first = JSON.parse(await brain.think("one")).pid;
  const second = JSON.parse(await brain.think("two")).pid;
  expect(first).not.toBe(second);
});

test("stops at once when the turn is thrown away", async () => {
  const brain = setup();
  const controller = new AbortController();
  const started = performance.now();
  const answer = brain.think("slow question", controller.signal);
  setTimeout(() => controller.abort(), 100);
  await expect(answer).rejects.toThrow();
  expect(performance.now() - started).toBeLessThan(2000);
});

test("fails when claude reports an error", async () => {
  await expect(setup().think("please fail")).rejects.toThrow("brain error_during_execution");
});

test("keeps only what the brain put inside the reply tags", () => {
  expect(replyOf("Repeated question; respond warmly.\n\n<reply>तो भाई, घबरा मत।</reply>")).toBe("तो भाई, घबरा मत।");
  expect(replyOf("<reply>पहला</reply> note <reply>दूसरा</reply>")).toBe("दूसरा");
  expect(replyOf("<reply>बिना बंद हुए")).toBe("बिना बंद हुए");
  expect(replyOf("बिना tags के जवाब")).toBe("बिना tags के जवाब");
});
