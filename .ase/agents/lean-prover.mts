/*
**  Agentic Software Engineering (ASE)
**  Copyright (c) 2025-2026 Dr. Ralf S. Engelschall <rse@engelschall.com>
**  Licensed under Apache 2.0 <https://spdx.org/licenses/Apache-2.0>
*/

/*  agent "ase agent lean-prover": the built-in qualifier with a self-contained prompt, which
    executes the claims of the plan (instead of only reviewing the change set), and which sends
    a refuted task back to the implementer with the evidence, before it asks the user  */

import path from "node:path"

import type { AgentDefinition, AgentHookContext, AgentHookJob, AgentHookTask } from "@rse/ase"
import { paramsCommon, projectRoot, tagRetry, run, planPoints, isClaim, isActive,
    markPlan, blockedBy, escalate, failedBy, notify, failed, guard, promptIdle } from "./lean/common.mts"

/*  the maximum size of a text passed within the prompt (see the implementer)  */
const promptMax = 48 * 1024

/*  the temporary, detached worktree in which a "branch:" changeset is
    proven, as the engine leaves such a changeset in place  */
const proofDir = (task: AgentHookTask, job: AgentHookJob): string =>
    path.join(job.dir, ".ase", "worktree", `prove-${task.id.replace(/[^A-Za-z0-9_-]/g, "_")}`)

/*  remove the temporary worktree (if any)  */
const proofClean = async (task: AgentHookTask, job: AgentHookJob, ctx: AgentHookContext): Promise<void> => {
    await ctx.exec("git", [ "worktree", "remove", "--force", proofDir(task, job) ], { cwd: job.dir })
}

/*  the results of the points reported by "POINT <title>: PASS|FAIL <evidence>"  */
const results = (output: readonly string[]): { title: string, pass: boolean }[] =>
    output.flatMap((line) => {
        const m = /^\W*POINT\W+(.+?)\W*:\W*(PASS|FAIL)\b/.exec(line)
        return m === null ? [] : [ { title: m[1].replace(/^[A-Z]{3}\W*:\s*/, "").trim().toLowerCase(), pass: m[2] === "PASS" } ]
    })
const same = (title: string, point: { title: string }): boolean =>
    title.replace(/\W+/g, "") === point.title.toLowerCase().replace(/\W+/g, "")

export default {
    definition:  "builtin:qualifier-qualify",
    title:       "Prove implemented tasks, or send them back (lean)",
    description:
        "Claims every IMPLEMENTED task unassigned or assigned to the agent into QUALIFYING, executes the " +
        "claims of its plan in a fresh session, and attaches the evidence. A proven task becomes QUALIFIED. " +
        "A refuted one returns into PLANNED for a fix, and after too many refuted proofs, or if only the user " +
        "can decide, it becomes DECLINED and is assigned to the user with one concrete question.",
    params: {
        ...paramsCommon,
        "retries": {
            desc:    "how often a refuted task is sent back to the implementer, before the user is asked",
            default: "2",
            allow:   [ "0", "1", "2", "3", "4", "5" ]
        }
    },
    prompt:      { text: "{id}" },
    state:       { verdict: [ "PROVEN=QUALIFIED", "REFUTED=PLANNED", "BLOCKED=DECLINED" ] },
    verdict:     { label: "PROOF VERDICT", allow: [ "PROVEN", "REFUTED", "BLOCKED" ] },
    attach:      { output: "proof" },
    hooks: {
        prepare: async (task, job, ctx) => guard(ctx, task, undefined, async () => {
            /*  the engine leaves a task in "IMPLEMENTED", even if its change set was not committed  */
            if (task.tags.includes("ase-agent-implementer:failed"))
                throw new Error("the change set was not committed or published by the implementer, see its log, and commit or discard it")
            const changeset = ctx.flow(task, "Changeset")
            if (changeset?.type === "branch") {
                await proofClean(task, job, ctx)
                await run(ctx, "git", [ "worktree", "add", "--quiet", "--force", "--detach", proofDir(task, job), changeset.name ], { cwd: job.dir })
            }
        }),
        prompt: async (task, _prompt, job, ctx) => guard(ctx, task, promptIdle, async () => {
            const changeset = ctx.flow(task, "Changeset")
            const source    = ctx.flow(task, "Source")
            const branch    = changeset?.type === "branch"
            const dir       = branch ? proofDir(task, job) : job.dir
            const diffArgs  = branch ?
                [ "diff", `${source?.type === "branch" ? source.name : "HEAD"}...${changeset.name}`, "--", ".", ":(exclude).ase" ] :
                [ "diff", "HEAD", "--", ".", ":(exclude).ase" ]
            const diff      = await run(ctx, "git", diffArgs, { cwd: job.dir })
            const plan      = await ctx.plan(task) ?? ""
            return { text: [
                `Check independently whether the change set below really fulfills the task plan "${task.id}". You run unattended.`,
                "Try to refute it: a claim holds only if you executed it and saw the expected result.",
                "",
                `-   The result is checked out in ${dir}. Run everything there. Never fix or change it, and write scratch files only to a temporary directory.`,
                "-   Execute every CON, REG, and TST claim of the plan, and the tests of the project.",
                "-   Check every other point of the plan against the code, and execute its edge cases (boundaries, errors, formats) with few combined commands.",
                "-   Only a violated point of the plan, or a defect making the result wrong or unsafe, is a FAIL. Style, taste, and missing extras are not.",
                "-   If two points of the plan contradict each other, so no implementation can fulfill both, this is for the user to decide, not for the implementer.",
                "",
                "Finish with exactly this, and nothing else:",
                "",
                "-   for every CON, REG, and TST claim (without any, for every DOM and IFC point), and for every other failed point, one line",
                "    \"POINT <title of the point>: PASS|FAIL <evidence: command, and expected and actual result>\"",
                "-   if only the user can decide, the line \"BLOCKED: <one concrete question>\"",
                "-   the last line \"PROOF VERDICT: PROVEN\" (nothing failed), \"PROOF VERDICT: REFUTED\" (something failed, and can be fixed), " +
                    "or \"PROOF VERDICT: BLOCKED\" (only the user can decide)",
                "",
                plan.length <= promptMax ? `<plan>\n${plan.trim()}\n</plan>` :
                    `Read the plan with: cd ${projectRoot} && ase task load ${task.id}`,
                "",
                diff.length <= promptMax ? `<changeset>\n${diff.trim()}\n</changeset>` :
                    `Read the change set with: cd ${job.dir} && git ${diffArgs.map((arg) => `"${arg}"`).join(" ")}`
            ].join("\n") }
        }),
        model: (task, _model, _job, ctx) => failed(task) ? ctx.params["confirm-model"] : undefined,

        /*  never accept a proof with a failed point, or without evidence for every claim  */
        verdict: async (task, result, ctx) => {
            if (result.verdict !== "PROVEN")
                return undefined
            const points = results(result.output)
            const claims = planPoints(await ctx.plan(task) ?? "").filter((point) => isClaim(point) && isActive(point))
            const open   = claims.filter((claim) => !points.some((point) => same(point.title, claim)))
            if (points.some((point) => !point.pass))
                return "REFUTED"
            if (open.length > 0 || points.length === 0) {
                ctx.log("warning", `proof rejected, as it lacks evidence for: ${open.map((claim) => claim.title).join(", ") || "anything"}`)
                return ""
            }
            return undefined
        },
        settle: async (task, outcome, ctx) => {
            if (ctx.signal.aborted)
                return undefined
            const { output, verdict } = outcome.result
            const evidence = output.filter((line) => /\bPOINT\b.*\bFAIL\b/.test(line)).join("\n")
            const rework   = async () => ctx.update(task, { tags: { remove: [ "ase-agent-implementer", "ase-agent-implementer:failed" ] } })
            if (outcome.success && verdict === "PROVEN") {
                await ctx.update(task, { tags: { remove: [ tagRetry ] } })
                await notify(ctx, task, "proven", `Task "${task.id}" is implemented and proven.`)
                return undefined
            }
            else if (outcome.success && verdict === "REFUTED" && ctx.flow(task, "Changeset")?.type === "branch") {
                const count = Number(/^.*:(\d+)$/.exec(task.tags.find((tag) => tag.startsWith(`${tagRetry}:`)) ?? "")?.[1] ?? 0)
                if (count < Number(ctx.params.retries)) {
                    await rework()
                    await ctx.update(task, { tags: { add: [ `${tagRetry}:${count + 1}` ] } })
                    ctx.log("info", `proof refuted -- sent back to the implementer (${count + 1} of ${ctx.params.retries})`)
                    return { tag: null }
                }
            }

            /*  ask the user, where both agents can process the task again after its next release  */
            const blocked  = blockedBy(output)
            const question = blocked !== "" ? blocked : verdict === "REFUTED" ?
                "The implementation still fails its proof after all retries. Should the plan change, or be tried again?" :
                failedBy(task, outcome)
            await rework()
            return { state: "DECLINED", tag: null, assignee: await escalate(ctx, task, question, evidence) }
        },
        finish: async (task, outcome, job, ctx) => {
            await proofClean(task, job, ctx)
            if (ctx.signal.aborted)
                return
            const points = results(outcome.result.output)
            await markPlan(ctx, task.id, (point) => {
                const result = points.find((entry) => same(entry.title, point))
                return result === undefined ? undefined : result.pass ? "x" : "/"
            })
        }
    }
} satisfies AgentDefinition
