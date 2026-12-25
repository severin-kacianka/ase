/*
**  Agentic Software Engineering (ASE)
**  Copyright (c) 2025-2026 Dr. Ralf S. Engelschall <rse@engelschall.com>
**  Licensed under Apache 2.0 <https://spdx.org/licenses/Apache-2.0>
*/

/*  the functionality shared by the lean agents (in a sub-directory, as every file
    directly in ".ase/agents/" is discovered as an agent kind of its own)  */

import type { AgentHookContext, AgentHookTask, AgentHookOutcome, AgentHookPrompt, AgentParam } from "@rse/ase"

/*  the project root the agent was started in (where "ase" finds the task store,
    also if the job runs in the clone of "--repo" or in a nested worktree)  */
export const projectRoot = process.cwd()

/*  the tags: a task waiting for an answer, and the number of the refuted proofs of a task
    (starting with the tag of the qualifier, so "/ase-plan --fleet" resets it on a release)  */
export const tagQuestion = "ase-agent-question"
export const tagRetry    = "ase-agent-qualifier-retry"

/*  the parameters of all lean agents  */
export const paramsCommon: Record<string, AgentParam> = {
    "escalate-to": {
        desc:    "assignee of a task the agents cannot finish (\"me\": the user running the agent)",
        default: "me"
    },
    "notify": {
        desc:    "shell command run once a task needs the user, with $ASE_TASK_ID, $ASE_EVENT, and $ASE_MESSAGE",
        default: ""
    },
    "confirm-model": {
        desc:    "model of the agent tool, if there is nothing to do for it",
        default: "haiku"
    }
}

/*  the prompt for the invocation of the agent tool demanded by the
    engine, if there is nothing to do for it (see "confirm-model")  */
export const promptIdle: AgentHookPrompt = { text: "Reply with the single word OK." }

/*  the reasons why tasks could not even be prepared, as the engine does not run the hook
    "settle" (and hence nobody asks the user) once the hooks "prepare" or "prompt" throw  */
const failures = new Map<string, string>()
export const failed = (task: AgentHookTask): boolean => failures.has(task.id)

/*  run the operation of a hook "prepare" or "prompt", where a failure
    is remembered for the hook "settle" instead of being thrown  */
export const guard = async <T,>(ctx: AgentHookContext, task: AgentHookTask, idle: T, op: () => Promise<T>): Promise<T> => {
    if (failures.has(task.id))
        return idle
    try {
        return await op()
    }
    catch (err: unknown) {
        failures.set(task.id, err instanceof Error ? err.message : String(err))
        ctx.log("warning", `task cannot be processed: ${failures.get(task.id)}`)
        return idle
    }
}

/*  run a command, throwing on its failure  */
export const run = async (ctx: AgentHookContext, cmd: string, args: string[],
    options: { cwd?: string, input?: string } = {}): Promise<string> => {
    const result = await ctx.exec(cmd, args, options)
    if (result.code !== 0)
        throw new Error(`"${cmd} ${args.slice(0, 3).join(" ")}" failed (exit code ${result.code}): ` +
            `${(result.stderr || result.stdout).trim().split("\n").slice(-3).join(" | ")}`)
    return result.stdout
}

/*  the directory in which a branch is checked out (else empty)  */
export const branchDir = async (ctx: AgentHookContext, cwd: string, branch: string): Promise<string> => {
    const list = await run(ctx, "git", [ "worktree", "list", "--porcelain" ], { cwd })
    for (const entry of list.split(/\n\n+/))
        if (entry.split("\n").includes(`branch refs/heads/${branch}`))
            return /^worktree (.*)$/m.exec(entry)?.[1] ?? ""
    return ""
}

/*  a point of a plan: its line, its state, its kind (e.g. "CON"), and its title  */
type Point = { line: number, state: string, kind: string, title: string }

/*  parse the points of a plan (whose title can be wrapped onto the next line)  */
export const planPoints = (plan: string): Point[] => {
    const lines = plan.split("\n")
    return lines.flatMap((text, line) => {
        const m = /^[ \t]*-[ \t]+\[(.)\][ \t]+(?:([A-Z]{3}):)?/.exec(text)
        if (m === null)
            return []
        const title = /\*\*(.+?)\*\*/s.exec(`${text}\n${lines[line + 1] ?? ""}`)?.[1] ?? ""
        return [ { line, state: m[1], kind: m[2] ?? "", title: title.replace(/\s+/g, " ").trim() } ]
    })
}

/*  whether a point is a verification claim, and whether it is active (not cancelled or deferred)  */
export const isClaim  = (point: Point): boolean => [ "CON", "REG", "TST" ].includes(point.kind)
export const isActive = (point: Point): boolean => point.state !== "-" && point.state !== ">"

/*  mark points of the plan of a task by <mark> (undefined keeps a point), where a
    failure is only reported, as the marks never decide on the outcome of a task  */
export const markPlan = async (ctx: AgentHookContext, id: string,
    mark: (point: Point) => string | undefined): Promise<void> => {
    try {
        const plan   = await run(ctx, "ase", [ "task", "load", id ], { cwd: projectRoot })
        const lines  = plan.split("\n")
        let changed  = 0
        for (const point of planPoints(plan).filter((point) => isActive(point))) {
            const state = mark(point)
            if (state !== undefined && state !== point.state) {
                lines[point.line] = lines[point.line].replace(/\[.\]/, `[${state}]`)
                changed++
            }
        }
        if (changed > 0) {
            await run(ctx, "ase", [ "task", "save", id ], { cwd: projectRoot, input: lines.join("\n") })
            ctx.log("info", `${changed} plan points marked`)
        }
    }
    catch (err: unknown) {
        ctx.log("warning", `plan points not marked: ${err instanceof Error ? err.message : String(err)}`)
    }
}

/*  notify the user by the command of the parameter "notify" (if any)  */
export const notify = async (ctx: AgentHookContext, task: AgentHookTask, event: string, message: string): Promise<void> => {
    if (ctx.params.notify === "")
        return
    const result = await ctx.exec("sh", [ "-c", ctx.params.notify ],
        { cwd: projectRoot, env: { ASE_TASK_ID: task.id, ASE_EVENT: event, ASE_MESSAGE: message } })
    if (result.code !== 0)
        ctx.log("warning", `notify command failed (exit code ${result.code}): ${result.stderr.trim()}`)
}

/*  the last question of the agent tool in its output "BLOCKED: <question>" (else empty)  */
export const blockedBy = (output: readonly string[]): string =>
    output.map((line) => /^\W*BLOCKED\W*:\W*(.+)$/.exec(line)?.[1].trim() ?? "").filter((text) => text !== "").pop() ?? ""

/*  hand a task over to the user with one concrete question, and return the assignee,
    where the task is processed again once released into the state <release>  */
export const escalate = async (ctx: AgentHookContext, task: AgentHookTask, question: string, detail: string,
    release = "PLANNED"): Promise<string> => {
    const who = ctx.params["escalate-to"] === "me" ? process.env.USER ?? process.env.LOGNAME ?? "unknown" : ctx.params["escalate-to"]
    await ctx.update(task, {
        tags:   { add: [ tagQuestion ], remove: [ tagRetry ] },
        attach: [ {
            kind: "question",
            desc: `question of agent "${ctx.agent.name}"`,
            data: `${question}\n\n${detail !== "" ? `${detail}\n\n` : ""}` +
                `To continue, ${release === "PLANNED" ? "answer by changing the plan" : "resolve this"}, and release the task again:\n` +
                `ase task assign ${task.id} none && ase task status ${task.id} ${release}\n`
        } ]
    })
    ctx.log("warning", `task needs the user: ${question}`)
    await notify(ctx, task, "question", question)
    return who
}

/*  the question for a task whose processing failed without any question of the agent tool  */
export const failedBy = (task: AgentHookTask, outcome: AgentHookOutcome): string => {
    const why = failures.get(task.id) ?? (outcome.reasons.join(", ") || "unknown reason")
    failures.delete(task.id)
    return `The agent failed on this task (${why}). Should it be tried again, or does something have to change first?`
}
