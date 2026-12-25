Lean Agents: Plan It, and Let the Fleet Build and Prove It
==========================================================

You describe a change and answer the questions about it. Three agents then
implement it, prove it, and merge it, while you do something else. They come back to
you only with a question that you alone can answer.

```text
❯ /ase-plan --fleet <change>           you, in Claude Code
$ ase agent fleet start                you, once
```

As a test, the lean fleet had to build **an SQL database in pure Python**, with joins,
grouping, constraints, indexes, transactions, and crash recovery: seven plans which depend
on each other, about 2,700 lines, and nobody helping. 203 hidden tests, most of them
comparing the results with real SQLite, checked the result:

| | Built-in agents | Lean agents |
|---|---|---|
| Database finished without help | 0 of 3 runs | 3 of 4 runs |
| Hidden tests passed | 182 of 182 (last task not merged) | 203 of 203 in each finished run |
| Cost of a run (mean) | $45.23 | **$18.08** |
| Time of a run (mean) | 97 min | **47 min** |

The built-in agents stopped at the last of the seven tasks in each run: their reviewer
rejected it, and nobody sent it back for repair. The fourth lean run failed on a bug of
the lean prover, which is fixed. The details, also the less favorable ones, are in the
[report](https://github.com/rse/ase-eval/blob/lean-fleet/REPORT-LEAN-FLEET-BIG.md).

The following shows how you would build this database. All outputs are from real
runs, where `[...]` marks something left out, and paths are shortened.

## 1. Set Up the Fleet (Once per Project)

Copy the directory `.ase/agents/` of the ASE repository into your project. Then
select the task lifecycle `enterprise` and a branch per task in `.ase/config.yaml`:

```yaml
project:
    id: minidb
    task:
        lifecycle: enterprise
        default:
            source:    branch:master
            changeset: branch:cs-{id}
            target:    branch:master
```

And name the agents in `.ase/fleet.yaml`:

```yaml
default:
    tool:     claude
    parallel: 1
    timeout:  60m

lean-implementer:

lean-prover:

lean-integrator:
```

**You decide about the merge:** with `lean-integrator`, a proven task is merged
automatically. Without this line, it ends in the status `QUALIFIED`, and you merge it.
As a task starts only once its predecessors are merged, a chain of tasks like this one
needs the automatic merge to run through.

Commit these files, so the working copy is clean.

## 2. Plan the First Step

> `/ase-plan` is part of the core commands of pull request
> [#203](https://github.com/rse/ase/pull/203). Without them, make a plan with
> `/ase-task-edit`, and release it with `/ase-task-status <id>: PLANNED`.

```text
❯ /ase-plan --fleet expressions: minidb, a small SQL database in pure Python
  without sqlite3. First step: "python3 -m minidb <database>" reads SQL from the
  standard input and answers SELECT without a table, with arithmetic, comparisons,
  AND/OR/NOT, NULL, texts, and the functions LENGTH, UPPER, LOWER, and COALESCE.
  The same is offered by minidb.connect(path).execute(sql). Tables come in a later task.
```

ASE writes a plan, and asks you what your description leaves open. In this recorded
run nobody was there to answer, so it took its own recommendations and listed them:

```text
The plan `expressions` is released to the fleet (`PLANNED`), with no open questions. [...]

| Topic                                      | Decision                 | Alternative                            |
| Text mixed with numbers (1 + 'a', 1 = '1') | error                    | convert or compare them, as SQLite does |
| 1 / 0                                      | error                    | NULL, as in SQLite                     |
| Output                                     | values joined by |, [...]| empty field for NULL                   |
[...]
```

**This is where your attention pays off.** The fleet builds what the plan says. The most
important part are the claims at its end, since each of them will be executed:

```markdown
-   [ ] CON: **Partial Results**: `SELECT 1; SELECT 1 / 0; SELECT 2` prints only `1` and ends with exit
    code `1`, while `SELECT 1; SELECT` prints nothing and ends with exit code `1`.
```

This plan took 5 minutes and $4.06.

## 3. Start the Fleet, and Walk Away

```text
$ ase agent fleet start
fleet: started (pid 1700900), logging to ".ase/agent/fleet.log"

$ ase agent fleet status
fleet: running (pid 1700900, configuration ".ase/fleet.yaml")
  lean-implementer (lean-implementer): running (pid 1700910)
  lean-prover (lean-prover): running (pid 1700917)
  lean-integrator (lean-integrator): running (pid 1700920)
```

The fleet runs in the background and takes every task that is released, now or later. Watch it
with `ase task board` or `ase agent fleet log --follow`:

```text
00:21:31  lean-implementer  expressions: claimed task (status "PLANNED" → "IMPLEMENTING")
00:24:20  lean-implementer  expressions: task processed successfully (status "IMPLEMENTING" → "IMPLEMENTED", [...])
00:24:20  lean-prover       expressions: claimed task (status "IMPLEMENTED" → "QUALIFYING")
00:25:27  lean-prover       expressions: task processed successfully (status "QUALIFYING" → "QUALIFIED", [...])
00:25:27  lean-integrator   expressions: branch "cs-expressions" squash-merged by plain Git
00:25:30  lean-integrator   expressions: task processed successfully (status "INTEGRATED", [...])
```

Four minutes and $1.40 later, the first step is proven and on `master`:

```text
$ echo "SELECT 2+3*4, UPPER('dune'), NULL IS NULL;" | python3 -m minidb shop.db
14|DUNE|1
```

## 4. Look at the Proof

You do not have to believe it. The task has an attachment `proof` (see the end of `ase
task load expressions`) with one line of evidence per claim, from a session of its own
which did not write the code:

```text
POINT Arithmetic Results: PASS both statements via `python3 -m minidb x.db`: expected and actual
    `7|9|3|3|-3|-1|1|3.5|1.5|5` and `9007199254740993`; additionally 20000 random integer operations
    against exact fractions gave 0 mismatches
POINT Partial Results: PASS `SELECT 1; SELECT 1 / 0; SELECT 2` printed only `1`, with `Error: division
    by zero` and exit code 1; `SELECT 1; SELECT` printed nothing on `stdout`, with exit code 1
[...]
PROOF VERDICT: PROVEN
```

A claim without evidence is not accepted. If a claim fails, the task goes back to the
implementer together with the counterexample, at most twice. This is such a case from the
database, which its own tests had not noticed:

```text
POINT Order By: FAIL `SELECT n FROM s ORDER BY -1` (one result column): column numbers count "from 1 on"
    and "a wrong number fails", so expected `ORDER BY term out of range` as for `0` and `2`, actual
    `[(1,), (2,), (3,), (4,)]`, so the wrong number is silently ignored [...]
```

It was fixed and proven again within the same run, without anybody being asked.

## 5. Plan the Rest

The remaining steps are planned the same way. If a task needs the result of others, say so
in its frontmatter, and release all of them at once:

```yaml
Id:        db6-constraints
After:     db4-joins, db5-grouping
```

The measured database consists of these seven tasks. One of the measured runs:

| Task | Merged after | Cost | Hidden tests so far |
|---|---|---|---|
| `db1-expressions` | 4 min | $1.42 | 39 of 39 |
| `db2-tables` | 8 min | $1.46 | 67 of 67 |
| `db3-filter` | 12 min | $1.73 | 99 of 99 |
| `db4-joins` | 18 min | $2.50 | 129 of 129 |
| `db5-grouping` | 25 min | $3.61 | 156 of 156 |
| `db6-constraints` | 34 min | $2.99 | 182 of 182 |
| `db7-transactions` | 42 min | $2.62 | 203 of 203 |

`db4` and `db5` are built from the same state, and conflict in the merge. The integrator
resolves this on its own. (The measured runs start from
[given plans](https://github.com/rse/ase-eval/tree/lean-fleet/agent/cases/minidb-fleet/tasks),
so that all fleets build the same. Your costs for planning are on top.)

## 6. Answer a Question

Sometimes a plan cannot be built. This one demands unique ranks at one place, and shared
ranks at another. The implementer stopped after 5 seconds and $0.16, instead
of guessing. The task is `STALLED`, assigned to you, and has a question attached:

```text
Should players with equal scores share a rank (`1. ann`, `1. bob`, `3. cid`, as in CON "Ties"),
or should every player get a unique rank (`1. ann`, `2. bob`, `3. cid`, as in DOM "Unique Ranks")
and, if unique, are ties ordered by input order or by name?

To continue, answer by changing the plan, and release the task again:
ase task assign ranking none && ase task status ranking PLANNED
```

Correct the plan (here: ranks are unique, and equal scores are ordered by name), and run
the given command. The running fleet takes the task again, and finished it in this case
for another $0.51.

To be told about questions and proven tasks, give the agents a command:

```yaml
lean-prover:
    params:
        notify: 'notify-send "$ASE_TASK_ID: $ASE_EVENT" "$ASE_MESSAGE"'
```

## 7. Use Your Database

```text
$ cat library.sql
CREATE TABLE books (id INTEGER PRIMARY KEY, title TEXT NOT NULL);
CREATE TABLE loans (book INTEGER REFERENCES books(id), reader TEXT);
INSERT INTO books VALUES (1, 'Dune'), (2, 'Emma'), (3, 'Ulysses');
INSERT INTO loans VALUES (1, 'Ann'), (1, 'Bob'), (3, 'Ann');
SELECT b.title, COUNT(l.reader) AS n FROM books b LEFT JOIN loans l ON l.book = b.id GROUP BY b.title ORDER BY n DESC;
BEGIN;
DELETE FROM loans;
ROLLBACK;
SELECT COUNT(*) FROM loans;
INSERT INTO loans VALUES (9, 'Cleo');

$ python3 -m minidb library.db < library.sql
Dune|2
Ulysses|1
Emma|0
3
minidb: error: FOREIGN KEY constraint failed
```

Or from Python:

```python
import minidb
with minidb.connect("library.db") as db:
    print(db.execute("SELECT title FROM books WHERE id IN "
        "(SELECT book FROM loans WHERE reader = 'Ann') ORDER BY title"))
# [('Dune',), ('Ulysses',)]
```

At the end of the day: `ase agent fleet stop`.

## How It Fits into ASE

```text
PLANNED -> IMPLEMENTING -> IMPLEMENTED -> QUALIFYING -> QUALIFIED [-> INTEGRATING -> INTEGRATED]
   ^            |                             |                            |
   |            v                             |                            v
   |         STALLED (question)               |                        DEFERRED (question)
   +---------------- refuted, up to 2 times --+
                                              +--> DECLINED (question)
```

-   **Nothing new to learn:** the lean agents are ordinary agent definitions, which extend
    the built-in ones. Task board, statuses, branches, fleet, and relay are those of ASE.
-   **Nothing existing changes:** the built-in agents and all skills work as before. You choose per
    project, by the names in `.ase/fleet.yaml`.
-   **Why they are cheaper:** the skills serve a user in a dialog. An agent needs only the plan and
    a few rules, so the lean agents get them directly in a short prompt. A merge without
    a conflict needs no model.

The parameters, each below `params:` of an agent:

| Parameter | Agent | Meaning | Default |
|---|---|---|---|
| `retries` | `lean-prover` | how often a refuted task goes back to the implementer | `2` |
| `escalate-to` | all | who gets a task with a question | `me`, the user running the fleet |
| `notify` | all | a command run for a question, and by the prover for a proven task | none |

## Limits

-   **The proof covers the plan, not more.** In one of the three finished runs, a defect was merged
    which the built-in reviewer had found in one of its runs: a crash during the very first write to
    a file of the earlier version can make it unreadable. Review risky changes additionally, e.g.,
    with `/ase-repo-review`.
-   **A plan is taken literally.** The more precise its claims, the better the result.
-   **After a merge, the combination of two tasks is not proven again.**
-   **Measured with one model on new Python projects,** three runs per fleet, not on a large existing
    code base.
-   Supported are the lifecycle `enterprise` and `branch:` changesets. A `worktree` changeset
    works only with `parallel: 1` and without automatic retries, and is not tested.
