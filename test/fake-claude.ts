for await (const line of console) {
  const prompt: string = JSON.parse(line).message.content;
  if (prompt.includes("slow")) await Bun.sleep(5000);
  console.log(JSON.stringify({ type: "system", subtype: "init" }));
  console.log("not json");
  if (prompt.includes("fail")) console.log(JSON.stringify({ type: "result", subtype: "error_during_execution", is_error: true }));
  else console.log(JSON.stringify({ type: "result", subtype: "success", is_error: false, result: ` ${JSON.stringify({ prompt, pid: process.pid, args: process.argv.slice(2), apiKey: process.env.ANTHROPIC_API_KEY ?? null })} ` }));
}
