import fs from "node:fs";
import path from "node:path";
import { describe, it, expect, afterEach } from "vitest";
import { makeProject, removeProject } from "./helpers.js";
import { runAutopilot, type AutopilotOptions } from "../src/intelligence/autopilot.js";
import { FlightPlanDocumentSchema, type ExecutionTask, type VerificationEvidence } from "../src/intelligence/schemas.js";

const roots: string[] = [];
const timestamp = "2026-01-01T00:00:00.000Z";
function fixture() {
  const root = makeProject();
  roots.push(root);
  const plan = FlightPlanDocumentSchema.parse({
    id:"plan", visionRef:"vision", blueprintRef:"blueprint", status:"approved",
    createdAt:timestamp, updatedAt:timestamp, tasks:[
      {id:"a", objective:"Implement a", scope:{allowedGlobs:["src/a.ts"]}, approval:"granted", verification:[{id:"unit",kind:"unit",command:"test"}]},
      {id:"b", objective:"Implement b", dependsOn:["a"], scope:{allowedGlobs:["src/b.ts"]}, approval:"granted", verification:[{id:"unit",kind:"unit",command:"test"}]}
    ]
  });
  const proof = (task: ExecutionTask, status: VerificationEvidence["status"] = "passed"): VerificationEvidence => ({
    id:task.id+"-evidence",planId:plan.id,taskId:task.id,checkId:"unit",kind:"unit",status,command:"test",
    exitCode:status==="passed"?0:1,startedAt:timestamp,finishedAt:timestamp,artifactHashes:[],outputSummary:status,references:[]
  });
  const options: AutopilotOptions = {
    root, plan, maxAttempts:2, signal:new AbortController().signal,
    adapter:{propose:async ({task})=>[{path:"src/"+task.id+".ts",content:"export const "+task.id+" = true;\n"}]},
    verifier:{verify:async (task,_,binding)=>[{...proof(task),references:[binding]}]}
  };
  return {root,options,proof};
}
afterEach(()=>{for(const root of roots.splice(0)) removeProject(root);});

describe("local Autopilot execution",()=>{
  it("executes approved dependencies in order",async()=>{
    const {options,root}=fixture();
    const report=await runAutopilot(options);
    expect(report.status).toBe("completed");
    expect(report.completed).toEqual(["a","b"]);
    expect(fs.existsSync(path.join(root,"src/b.ts"))).toBe(true);
  });
  it("does not execute an unapproved plan",async()=>{
    const {options}=fixture();
    options.plan.status="draft";
    const report=await runAutopilot(options);
    expect(report.status).toBe("blocked");
    expect(report.attempts).toBe(0);
  });
  it("refuses proposals outside the task contract",async()=>{
    const {options,root}=fixture();
    options.adapter={propose:async()=>[{path:"src/other.ts",content:"export const other = true;\n"}]};
    const report=await runAutopilot(options);
    expect(report.blockers).toContain("OUTSIDE_SCOPE");
    expect(report.attempts).toBe(2);
    expect(fs.existsSync(path.join(root,"src/other.ts"))).toBe(false);
  });
});
describe("local Autopilot verification",()=>{
  it("repairs after failed verification",async()=>{
    const {options,proof}=fixture();
    let count=0;
    options.verifier={verify:async (task,_,binding)=>[{...proof(task,++count===1?"failed":"passed"),references:[binding]}]};
    const report=await runAutopilot(options);
    expect(report.status).toBe("completed");
    expect(report.attempts).toBe(3);
    expect(report.evidence[0]?.status).toBe("failed");
  });
  it("blocks dependents when evidence remains missing",async()=>{
    const {options,root}=fixture();
    options.verifier={verify:async()=>[]};
    const report=await runAutopilot(options);
    expect(report.status).toBe("blocked");
    expect(report.completed).toEqual([]);
    expect(fs.existsSync(path.join(root,"src/b.ts"))).toBe(false);
  });
  it("pauses before dispatch when cancelled",async()=>{
    const {options}=fixture();
    const controller=new AbortController();
    controller.abort();
    options.signal=controller.signal;
    const report=await runAutopilot(options);
    expect(report.status).toBe("paused");
    expect(report.attempts).toBe(0);
  });
});


it("rejects prior evidence even for matching plan and task IDs",async()=>{
  const {options,proof}=fixture();
  options.verifier={verify:async task=>[proof(task)]};
  expect((await runAutopilot(options)).status).toBe("blocked");
});
it("rejects changes made while checking the submitted file",async()=>{
  const {options,proof,root}=fixture();
  options.verifier={verify:async (task,_,binding)=>{
    fs.appendFileSync(path.join(root,"src/a.ts"),"// concurrent edit");
    return [{...proof(task),references:[binding]}];
  }};
  expect((await runAutopilot(options)).blockers).toContain("File changed during verification: a");
});
it("blocks inconsistent exit codes and prevents dependent tasks",async()=>{
  const {options,proof}=fixture();
  options.verifier={verify:async (task,_,binding)=>[{...proof(task),exitCode:1,references:[binding]}]};
  expect((await runAutopilot(options)).completed).toEqual([]);
});
it("refuses blocked tasks before writing",async()=>{
  const {options}=fixture();
  options.plan.tasks[0]!.status="blocked";
  expect((await runAutopilot(options)).attempts).toBe(0);
});
