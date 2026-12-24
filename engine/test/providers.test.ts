import { expect, test, vi, afterEach } from "vitest";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { structuredCodex } from "../src/tianli/codex.ts";
import { structuredAgy } from "../src/tianli/antigravity.ts";
import { builder } from "../src/tianli/build.ts";
import { DatabaseSync } from "node:sqlite";
import { initialize } from "../src/tianli/batch.ts";
afterEach(() => vi.unstubAllEnvs());
for (const mode of ["codex", "antigravity"] as const) {
  test(
    mode +
      " front and knowledge transports stay on selected provider, use stdin and isolate keys",
    async () => {
      const root = mkdtempSync(join(tmpdir(), "provider-"));
      const cli = join(root, "fixture"),
        file = join(root, "game.sqlite");
      vi.stubEnv("LOCUS_GATE", "1");
      vi.stubEnv("LOCUS_LUNA", "0");
      vi.stubEnv("DEEPSEEK_API_KEY", "fake-key");
      writeFileSync(
        cli,
        `#!${process.execPath}
const fs=require('node:fs'),args=process.argv.slice(2)
if(process.env.DEEPSEEK_API_KEY||args.join(' ').includes("probe"))process.exit(9)
if(args[0]==='login'){console.log('Logged in using ChatGPT');process.exit(0)}
const raw=fs.readFileSync(0,'utf8')
if(!raw.includes('probe'))process.exit(8)
const value={decision:"ignore",kind:"detail",reason:"probe"}
if('${mode}'==='codex'){
 if(args[0]!=='exec'||!fs.existsSync('schema.json'))process.exit(3)
 fs.writeFileSync("answer.json",JSON.stringify(value))
 console.log(JSON.stringify({type:'turn.completed',usage:{input_tokens:10,output_tokens:4}}))
}else{
 if(!args.includes('--input-format')||JSON.parse(raw).event!=='user')process.exit(4)
 if(raw.includes("huge"))value.reason="x".repeat(525000)
 for(let i=0;i<700;i++)console.log(JSON.stringify({event:'thinking',delta:'x'.repeat(1024)}))
 console.log(JSON.stringify({event:'result',result:{status:'SUCCESS',structured_output:value,usage:{total_tokens:14}}}))
}
`,
        { mode: 0o700 },
      );
      const db = new DatabaseSync(file);
      initialize(db);
      const b = builder(mode, cli);
      try {
        const send =
          mode === "codex" ? structuredCodex(cli) : structuredAgy(cli);
        const reply = await send(
          "probe",
          { type: "object" },
          AbortSignal.timeout(5000),
        );
        expect(reply.tokens).toBe(14);
        if (mode === "antigravity")
          await expect(
            send("probe huge", { type: "object" }, AbortSignal.timeout(5000)),
          ).rejects.toThrow("候选过大");
        const msg = await b.respond!(file, {
          target: "local",
          line: "probe",
          op: "act",
          request: "a",
          scene: "",
        });
        expect(msg).toContain("细节");
        expect(db.prepare("select mode,stage from build_log").get()).toEqual({
          mode,
          stage: "前台略过",
        });
      } finally {
        b.close?.();
        db.close();
        rmSync(root, { recursive: true, force: true });
      }
    },
  );
}
