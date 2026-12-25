Lean Agents
===========

Three agents which bring a released task plan to a proven change set, without
the user, and with short, self-contained prompts instead of skills:

-   `lean-implementer`: implements the plan (`PLANNED` to `IMPLEMENTED`)
-   `lean-prover`: executes every claim of the plan in a fresh session, and
    either proves it (`QUALIFIED`), or sends it back with the evidence (`PLANNED`)
-   `lean-integrator` (optional): squash-merges a proven change set (`INTEGRATED`)

A task they cannot finish is parked (`STALLED`, `DECLINED`, `DEFERRED`), has the
tag `ase-agent-question` and the question attached, and is assigned to the user.

They need the task lifecycle `enterprise` and a `branch:` changeset, and are used
by the following `.ase/fleet.yaml`. Without the section `integrator`, a task ends
in `QUALIFIED` and is merged by the user.

```yaml
default:
    tool:     claude
    parallel: 1
    timeout:  30m

implementer:
    kind:     lean-implementer

prover:
    kind:     lean-prover
    params:
        retries: 2
        notify:  'notify-send "$ASE_TASK_ID: $ASE_EVENT" "$ASE_MESSAGE"'

integrator:
    kind:     lean-integrator
```

The other parameters are described in `common.mts` (`paramsCommon`) and at the
`params` of each definition.
