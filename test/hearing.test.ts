import { expect, spyOn, test } from "bun:test";
import { withBackup } from "../src/hearing";

const audio = new Blob(["wav"]);

test("uses the primary engine when it answers", async () => {
  const hear = withBackup(async () => "scribe heard", async () => "whisper heard");
  expect(await hear(audio)).toBe("scribe heard");
});

test("falls back to the backup engine when the primary fails, and says so", async () => {
  const errors: unknown[] = [];
  const quiet = spyOn(console, "error").mockImplementation((...args: unknown[]) => errors.push(args.join(" ")));
  const hear = withBackup(async () => {
    throw new Error("scribe 429 quota");
  }, async () => "whisper heard");
  expect(await hear(audio)).toBe("whisper heard");
  quiet.mockRestore();
  expect(String(errors[0])).toContain("scribe 429 quota");
});

test("fails when both engines fail", async () => {
  const quiet = spyOn(console, "error").mockImplementation(() => {});
  const hear = withBackup(async () => {
    throw new Error("scribe down");
  }, async () => {
    throw new Error("whisper down");
  });
  await expect(hear(audio)).rejects.toThrow("whisper down");
  quiet.mockRestore();
});
