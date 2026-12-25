/*
**  Agentic Software Engineering (ASE)
**  Copyright (c) 2025-2026 Dr. Ralf S. Engelschall <rse@engelschall.com>
**  Licensed under Apache 2.0 <https://spdx.org/licenses/Apache-2.0>
*/

/*  agent "ase agent lean-implementer": the built-in implementer with a self-contained prompt
    instead of the skill "ase-task-implement", where the claim, the worktree, the commit, and
    the change set snapshot stay those of the agent engine, and its tag stays the one of the
    built-in implementer, so it is run instead of (and never next to) it  */

import type { AgentDefinition } from "@rse/ase"
import { paramsCommon, projectRoot, tagQuestion, tagRetry, branchDir, planPoints,
    isClaim, isActive, markPlan, blockedBy, escalate, failedBy, failed, guard, promptIdle } from "./lean/common.mts"

/*  the maximum size of a text passed within the prompt (as a
    single process argument is limited to 128KB on Linux)  */
const promptMax = 48 * 1024

export default {
    definition:  "builtin:implementer-implement",
    title:       "Implement planned tasks into their changesets (lean)",
    description:
        "Claims every PLANNED task unassigned or assigned to the agent into IMPLEMENTING, implements its " +
        "plan with a short, self-contained prompt, ticks the realized points, commits the change set, and " +
        "puts the task into IMPLEMENTED. After a refuted proof, it fixes exactly the refuted points. A task " +
        "it cannot finish becomes STALLED and is assigned to the user with one concrete question.",
    params:      { ...paramsCommon, "effort-wait": "false" },
    prompt:      { text: "{id}" },
    followup:    [],

    /*  the engine sets the status by the verdict, so the agent tool never has to call "ase"
        (which would also create an ".ase" directory in the changeset worktree), where the task
        still is in its activity state once the engine takes the change set snapshot  */
    state:       { phase: "IMPLEMENTING", verdict: [ "DONE=IMPLEMENTED" ] },
    verdict:     { label: "IMPLEMENTATION VERDICT", allow: [ "DONE" ] },
    success:     { criterion: [ "exit", "verdict" ] },
    hooks: {
        prompt: async (task, _prompt, job, ctx) => guard(ctx, task, promptIdle, async () => {
            const changeset = ctx.flow(task, "Changeset")
            if (changeset?.type !== "branch" && !(changeset?.type === "worktree" && job.changesetWorktree === ""))
                throw new Error("unsupported changeset (expected \"branch:<name>\", or \"worktree\" with \"parallel: 1\")")
            const dir = changeset.type === "branch" ? await branchDir(ctx, job.dir, changeset.name) : job.dir
            if (dir === "")
                throw new Error(`branch "${changeset.name}" not checked out`)

            /*  the evidence of the last refuted proof, once the prover sent the task back  */
            const retry = task.tags.some((tag) => tag.startsWith(`${tagRetry}:`))
            const proof = retry ? (await ctx.attachments(task)).filter((att) => /kind="proof"/.test(att.type)).pop()?.data ?? "" : ""
            await ctx.update(task, { tags: { remove: [ tagQuestion ] } })

            const plan = await ctx.plan(task) ?? ""
            return { text: [
                `Implement the task plan "${task.id}" below completely. You run unattended: nobody can answer you.`,
                "",
                `-   Work only in the directory ${dir} (a Git working copy), in the style of the existing code.`,
                "-   Realize every point, except those marked [x], [-], or [>]. Decide open details yourself, in the simplest way fitting the plan.",
                "-   Afterwards run the tests of the project and every CON, REG, and TST check of the plan, and fix what fails.",
                "-   Do not commit, do not run the command \"ase\" or its tools, and do not touch anything below .ase: this is done for you.",
                ...(proof !== "" ? [
                    "-   The plan is already implemented, but an independent check refuted it (see the evidence at the end).",
                    "    Reproduce each FAIL, fix its cause, and leave everything else as it is."
                ] : []),
                "-   Only if the plan contradicts itself, or needs something you cannot get, stop, and end your answer with the single line",
                "    \"BLOCKED: <one concrete question whose answer lets you continue>\". Never use this for a decision you can take yourself.",
                "-   Else, once everything is realized and all checks pass, answer in at most five lines what you did, and which",
                "    decisions the plan left open, and end with the single line \"IMPLEMENTATION VERDICT: DONE\".",
                "",
                plan.length <= promptMax ? `<plan>\n${plan.trim()}\n</plan>` :
                    `Read the plan with: cd ${projectRoot} && ase task load ${task.id}`,
                ...(proof !== "" ? [ "", `<evidence>\n${proof.slice(-promptMax).trim()}\n</evidence>` ] : [])
            ].join("\n") }
        }),
        model: (task, _model, _job, ctx) => failed(task) ? ctx.params["confirm-model"] : undefined,

        /*  hand a task which was not implemented over to the user, untagged,
            so its next release lets the agent claim it again  */
        settle: async (task, outcome, ctx) => {
            if (outcome.success || ctx.signal.aborted)
                return undefined
            const question = blockedBy(outcome.result.output)
            const who = await escalate(ctx, task, question !== "" ? question : failedBy(task, outcome),
                question !== "" ? "" : outcome.result.output.slice(-10).join("\n"))
            return { tag: null, assignee: who }
        },

        /*  tick the realized points, except the claims, which are ticked by the prover  */
        finish: async (task, outcome, _job, ctx) => {
            if (outcome.success)
                await markPlan(ctx, task.id, (point) => isClaim(point) ? undefined : "x")
            else if (!ctx.signal.aborted)
                ctx.log("info", `${planPoints(await ctx.plan(task) ?? "").filter((point) => isActive(point)).length} plan points left as they are`)
        }
    }
} satisfies AgentDefinition
