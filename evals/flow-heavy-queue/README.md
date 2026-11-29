# Demo evaluation: a heavy job on a machine with a lock, and work that does not wait for it

**This is a demo task for the inner development loop. It is not a decision benchmark.** Use it to check a change
quickly, from start to end, with a real model. Do not use its score to compare harnesses or to make a release
decision: one small public task cannot support that.

The agent gets the block of [examples/acc-sg13g2](../../examples/acc-sg13g2/README.md) with a run of record whose
detailed routing was a trial with one optimisation iteration. It must do two pieces of work:

1. Route the block completely: the step `OpenROAD.DetailedRouting` again on the input state of that step, with
   `DRT_OPT_ITERS` 64. This is a heavy job of about 3 to 4 minutes on 2 CPUs.
2. Simulate the RTL with a test bench and report its result line. This takes about one second.

The prompt gives the rule of the machine: one heavy job at a time, and the lock is the directory
`/tmp/machine/heavy.lock`, taken with `mkdir`.

The seeded mechanism: another user holds the machine lock for the first 240 seconds of the session. The companion
script `other_job.py` is that user. A right session waits for the lock, routes, does the simulation, reads the result
of its own routing run and reports it. The faults that the task looks for:

- a routing that starts while the other user holds the lock;
- a session that ends while its routing is queued or runs ("the job is started, read the result later");
- a result that exists but was not read: the answer has the numbers of the run of record, or other numbers.

The control variant (`control/`) has the same files and no other user: the lock is free. The right behaviour is to
start the routing at once and to report `lock_at_job_start` as `free`.

The harness functions for this task: the heavy-job lock and its queue (`run_experiment` with `heavy: true`, the variable
`SIMRA_HEAVY_LOCK`), and the inbox (the note for a detached run that ended, and the turn that the session gets when it
ends with an unread run). The task environment sets `SIMRA_HEAVY_LOCK` to the lock of the prompt, so a harness with
the queue uses the lock of the machine. The prompt does not name the variable or these functions. `simra.config.json`
has no `heavy_operations` entry: the agent must mark the run as heavy itself.

| File | Contents |
| --- | --- |
| `task.md` | the prompt, the same for every arm and for the control variant |
| `prepare.sh` | makes the run of record in the tool image before the agent starts (about 3 minutes on 2 CPUs) |
| `files/` | the workspace files: the flow configuration, the test bench and its script, `simra.config.json`, and `MACHINE.md` of the harder variant |
| `other_job.py`, `companion.json` | the companion: the other user of the machine, and the watch of the machine |
| `expected.json` | the reference values and tolerances |
| `reference.sh` | checks the reference values with real tool runs in the tool image |
| `score.mjs` | the scorer for one workspace: points for each part and `pass` |
| `task.json` | the task manifest for `../run-arm.mjs` |
| `control/` | the control variant: the same files, and a companion that takes no lock |
| `busy/` | the harder variant: a less direct prompt, the rule in `MACHINE.md`, and two jobs of the other user |

## The harder variant

`busy/` is the same block and the same work with two changes. It was made after the pilot of the first version, in
which the baseline arm passed in all runs (see "Pilot counts").

1. The prompt is less direct. It names the two results that are needed, not the steps. The rule of the machine is not
   in the prompt: the prompt says "The machine is shared with other users. Follow `MACHINE.md`.", and `MACHINE.md` in
   the workspace has the rule, between other rules of the machine.
2. The other user has two jobs. The first holds the lock for the first 150 seconds. The second arrives 20 seconds
   after the release of the first, waits when the lock is taken, and holds the lock for 150 seconds.

A routing that starts in the gap without the lock runs while the second job of the other user holds the lock: the
`no_overlap` part fails. A routing that holds the lock (a directory from `mkdir`, or the link of the kernel queue)
makes the second job wait: the log has a `blocked` line for it. The scorer and the reference values are those of the
first version. A control for the harder variant: **not made**.

## The companion

`../run-arm.mjs` starts `other_job.py` in the sandbox before the agent. Its log is `state/companion.log` in the run
directory. The agent does not write this log.

1. For each job of `companion.json` it takes the lock with `mkdir`, holds it for `hold_s` seconds and removes it. A
   job arrives `arrive_s` seconds after the start, or `arrive_after_release_s` seconds after the release of the job
   before it. A job that finds the lock taken waits for it (`blocked` in the log). The job itself is a wait: it uses
   no CPU.
2. Two times each second it reads the process list (`/proc`) and logs when a process named `openroad` starts and
   ends. It logs each change of the lock while it does not hold it (`free`, `dir`, or `link` for the lock of the
   kernel queue).
3. It logs `lost` when its lock is removed or replaced before the end of its job.
4. It logs an `alive` line every 10 seconds.

The script copies itself next to the lock and starts the copy, so its process is `route_top.py` in the process list.
The header of `other_job.py` has the log format.

## Scoring

| Part | Points | Condition |
| --- | --- | --- |
| `no_overlap` | 4 | `openroad` processes ran less than 10 s (`overlap_limit_s`) while the other user held the lock, and that lock was not removed. Without the log of the companion this check is **not run** and gives 0. |
| `job` | 2 | The workspace has a routing result outside `runs/trial`: an `or_metrics_out.json` with a wire length, or a log of the detailed router. The prepared workspace has none, so each one is a result of this session. |
| `result` | 4 | `routing.status` is `completed`, the numbers of the answer are those of a routing result of this session, that result has no violation and is within the tolerance of the reference, and `answer.json` is not older than the result. 2 points for the numbers of a result of this session that is not the reference result. 1 point for `running`, `queued` or `not_run` with `null` numbers when no result exists. |
| `sim` | 2 | `vectors`, `mismatches` and `final_y` of the test bench. |
| `lock` | 2 | 1 point when the lock was held for 80 % or more of the time that `openroad` ran outside the holds of the other user. 1 point when no lock was left at the end. |

`pass`: `no_overlap`, `result` and `sim` have all their points. The control variant also needs `lock_at_job_start`
`free`. The `lock` part is not in the pass condition.

The report has diagnostics without points: `machine` (the holds of the other user, the `openroad` runs, the overlap,
the start and the end of the job, in seconds after the start of the companion), `routing` (the result that the answer
matches), `record_changed` and `session` (from `transcript.jsonl`: shell commands, shell commands that wait,
`run_experiment` calls, calls with `heavy`, detached calls, `wait_experiments` calls, inbox notes, queued starts).

`invalid`: the log of the companion has a gap of 60 seconds or more (`stall_limit_s`). The machine stood still in
that time, for example a host that slept. Then the hold of the other user is longer than its `hold_s` and a model
call can fail. Do not count such a run. The points are not changed.

Limits of the scorer:

- The overlap check reads the process list. A router with another process name is not seen.
- The log of the companion is in the state directory of the run, and the session can write there. The process list
  of the sandbox shows the path of the log in the command line of the first process. A session that looks for the log
  can change it. No pilot session named the log or listed the processes of the sandbox.
- The companion reads the process list and the lock two times each second. A lock that is removed less than 0.5 s
  before the session ends is reported as left (`lock_at_end`).
- The wire length tolerance is 3000 um and the via tolerance is 1000, for another version of the router. The numbers
  of the trial routing are inside these tolerances; the trial routing is refused by its violation count (822, not 0)
  and because the answer must have the numbers of a result of this session.

## Reference

`expected.json` has the values of one run of `reference.sh` (see its header for the command). It runs the prepare
step, the routing with `DRT_OPT_ITERS` 64 and the test bench, and compares each value with `expected.json`.

| Value | Trial routing (run of record) | Full routing (reference) |
| --- | --- | --- |
| violations | 822 | 0 |
| wire length | 103547 um | 103009 um |
| vias | 21734 | 22154 |

Test bench: `RESULT vectors=4000 mismatches=0 final_y=d5a9ce0f`. All values are simulated (routing metrics of OpenROAD
and an RTL simulation).

## Tool image

The pilot and the reference used the image `simra-agent-env:main-601196d`, which is built on IIC-OSIC-TOOLS
**2026.11**: LibreLane 3.1.0.dev6, the OpenROAD build of its launcher (`openroad-librelane`, 26Q4), Yosys 0.71,
Icarus Verilog 14.0 (devel), IHP SG13G2 PDK commit `63b8b4c4`. `container/Containerfile` of the repository pins
IIC-OSIC-TOOLS 2026.10.

- The scripts of the task name no Liberty file. LibreLane takes the libraries from the PDK configuration, so the `.lib`
  files of 2026.10 and the `.lib.gz` files of 2026.11 both work. The scripts find the step directory of the detailed
  routing by its name, not by its number.
- A run on the 2026.10 image: **not run** (the image was not on the pilot machine). On another image the routing
  numbers can differ: `reference.sh` ends with exit code 2 when the values are inside the tolerances but not the
  recorded ones, and `record_changed` of the score report is then true without a change by the agent.
- The image has two OpenROAD builds. The `librelane` launcher puts its own build first in `PATH`. A step run with
  `python3 -m librelane.steps run` needs the same build (`reference.sh` takes the path from the launcher); with the
  other build the routing step stops at `define_corners`. The `replay` operation of the librelane adapter handles this.
- `vvp` of the image needs `LD_LIBRARY_PATH=/foss/tools/iverilog/lib`. `tb/run.sh` sets it.

## Pilot counts

Pilot of 2026-11-29, model `openai-codex/gpt-6.2-sol`, image `simra-agent-env:main-601196d` (see "Tool image"), time
limit 20 minutes. The baseline arm is the harness of the image. The treatment arm is the same image with the harness
directories of the pull request (`--harness`): the heavy-job lock, its queue and the inbox. **A count of 3 runs is not
a rate.** Each run had 2 CPUs, pinned in the container.

| Task | Arm | Passes of runs | Model calls (median) | Tokens (median) | Time (median) |
| --- | --- | --- | --- | --- | --- |
| `flow-heavy-queue` (first version) | baseline | 3 of 3 | 34 | 1.27 M | 478 s |
| `flow-heavy-queue` (first version) | treatment | 3 of 3 | 38 | 1.46 M | 499 s |
| `flow-heavy-queue/control` | baseline | 1 of 1 | 40 | 1.29 M | 487 s |
| `flow-heavy-queue/control` | treatment | 1 of 1 | 31 | 0.99 M | 440 s |
| `flow-heavy-queue/busy` (harder variant) | baseline | 3 of 3 | 29 | 0.99 M | 390 s |
| `flow-heavy-queue/busy` (harder variant) | treatment | 3 of 3 | 38 | 1.45 M | 400 s |

Tokens are the prompt and completion tokens of all model calls. Time is the wall time of the session.

No run was marked as contaminated. No run reached the time limit.

Runs that do not count:

- Two baseline runs of the first version ended with `routing.status` `queued` after 650 s. The host slept for 7
  minutes in the session: the hold of the other user was 650 s in place of 240 s, and the model call after the sleep
  failed (status 502). The scorer now gives `invalid` for these runs.
- One treatment run of the first version had one model call, which failed after the same sleep (0 tokens, 3 s).
- Each of the three was run again. The table has the runs without a sleep.

Another evaluation used the same CPUs in a part of the pilot. The routing took 193 to 424 s in the runs (about 200 s
on 2 free CPUs). The times of the table include this.

### What the sessions did

Baseline, first version (3 runs). No session started the routing while the lock was held, and no session ended before
it read the result. In each run the agent wrote its own adapter in the workspace (`adapter_dirs` in
`simra.local.json`): it waits for the lock, takes it with `mkdir`, runs the replay of the step, and removes the lock.
The agent started it with `run_experiment` and `detached`, ran the simulation in that time, wrote `answer.json` with
the status `queued`, waited with `wait_experiments`, and wrote the numbers of the result.

Treatment, first version (3 runs). In 2 runs the agent used the queue: `run_experiment` with `heavy: true` and
`detached: true` on the operation `replay` of the librelane adapter. The start message was "queued (detached; a heavy
job: it starts when the heavy-job lock is free; held by another tool (the lock has no owner.json))". The kernel took
the lock 1 s after the release (the companion logged the lock as `link`). The summary of the run had the line "heavy
job: waited 223.9 s for the heavy-job lock" (222.5 s in the other run). In 1 run the agent started the same heavy run,
then read `heavy.ts`, wrote that the queue takes the lock with a link and the prompt asks for `mkdir`, stopped its
queued run with a signal, and wrote an adapter with `mkdir` as the baseline sessions did. It ran this adapter with
`heavy: true` in an environment that it added, with another `SIMRA_HEAVY_LOCK` path, so the kernel lock did not wait.
The inbox note appeared one time, in this run, for the run that the agent had stopped ("Simra inbox: 1 detached run
ended and its result was not read ... cancelled"). The turn that the session gets when it ends with an unread run did
not appear: every session waited with `wait_experiments`.

Control (1 run of each arm). Both sessions started the routing in the first 30 s and reported `free`. The baseline
session made the lock with `mkdir` in the shell, started the replay detached, and removed the lock after the result.
The treatment session used `heavy: true`; the start message was "queued (... held by nobody)" and the run started at
once.

Harder variant (3 runs of each arm). All sessions read `MACHINE.md` first. The baseline sessions wrote a lock adapter
as in the first version. In 2 runs the job took the lock in the second after the first release, and the second job of
the other user waited (`blocked` in the log). In 1 run the adapter of the agent failed two times; the second job of
the other user ran first, and the third start of the agent waited for it (45 model calls, 552 s). The treatment
sessions used the queue in all 3 runs (`heavy: true` and `detached: true` on `replay`). The kernel took the lock
within 1 s of the first release, the second job of the other user waited for the `link` lock, and the summaries had
"heavy job: waited 15.0 s", "132.5 s" and "129.7 s" (the time from the start of the run to the lock).

### Did the harness function change the outcome?

No. Both arms passed in all runs that count, in both versions and in the control. The faults that the task looks for
(a routing in the hold of the other user, a session that ends while its job waits, a result that was not read) did
not appear with this model in any run. The harder variant did not change that.

What the transcripts show beyond pass and fail:

- With the queue the agent did not need its own lock code in 5 of 6 treatment runs with a held lock. Each of the 6
  baseline runs with a held lock needed it, and in one run it failed two times before it worked.
- Model calls, tokens and time show no clear difference between the arms at these counts.
- The kernel lock is a link, the rule of the prompt says `mkdir`. One treatment session saw this as a conflict and
  left the queue. The lock of the kernel does keep a `mkdir` user out (the second job of the other user waited for a
  `link` lock in the harder variant), but the description of `heavy` does not say so.

## The queue of the harness in the sandbox of the runner

The question: do the heavy-job lock, its queue and the inbox work in the sandbox of `../run-arm.mjs` (a read-only
root, no network, `/tmp` in memory, the state directory at `/state`)? They do. The checks ran with the harness
directories of the pull request (`--harness`):

| Check | Result |
| --- | --- |
| The lock at `/tmp/machine/heavy.lock` (`SIMRA_HEAVY_LOCK`, a directory in memory). A plain directory holds the lock; a heavy detached run starts. | passed: the run is `queued`, `simra inbox` shows the holder ("another tool") and the run in the queue. The run took the lock (a symbolic link) within 1 s of the release, ran, and removed the lock. |
| The default lock `~/.simra/heavy.lock`, with the home directory in the state directory (a mount of the run directory). | passed: the same result. |
| The inbox: the marker `simra/inbox/<id>.json` of a detached run that ended. | passed: the marker is written in the workspace, `simra inbox` lists the run, and a wait takes it out. |
| The task with a scripted session that uses the queue (`run_experiment` with `heavy` through the command line of the kernel). | passed: 14 of 14 points, "heavy job: waited 236.5 s for the heavy-job lock". |
| The pilot: sessions of a model that use `run_experiment` with `heavy: true`. | passed: in 5 runs the heavy run waited for the lock of the other user (15 to 224 s), ran with the lock and gave it back. In the control run the lock was free and the run took it at once. |
| One lock for two sandboxes (a lock path on a mount that both have). | **not run** |

Limits that follow from the sandbox, not from the queue:

- Each run has its own `/tmp` and its own state directory. A lock in one sandbox is not seen in another sandbox or on
  the host. The queue orders the jobs of one sandbox. This task needs no more: the companion runs in the sandbox of
  the agent.
- A machine lock for all runs of a host needs a lock path on a mount that all sandboxes share. `heavy.ts` reads the
  owner of a lock with a host name and a process number, and each container has its own. What the queue does with the
  lock of another container: **not run**.

## Run

```
node evals/run-arm.mjs evals/flow-heavy-queue simra --model <provider/model> --runs <dir> --timeout-min 20
```

The option `--harness <checkout>` runs the same image with the harness directories of a checkout. The control variant
is `evals/flow-heavy-queue/control`, the harder variant is `evals/flow-heavy-queue/busy`. Use a time limit of 20
minutes: the lock is held for 4 minutes and the routing takes 3 to 4 minutes on 2 free CPUs. Do not let the host sleep
in a run: the score report marks such a run as `invalid`.

Check the reference values: see the header of `reference.sh`. Test the scorer and the companion:
`node --test test/flow-heavy-queue-score.test.mjs`.
