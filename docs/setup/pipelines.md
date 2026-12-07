# Pipelines

A pipeline is a list of steps saved in a project as
`.agent-os/pipelines/<name>.json`. Turn on Labs' Runs and Pipelines to use
them. Each step runs after the one before it passes, in one copy of the
code for the whole run.

Only a version you approved runs (saving from the editor approves it). A
chat can also run a version it saved itself. Any change to the file, a new
step kind included, needs your approval again.

## Step kinds

Each step has a `name` and exactly one kind.

### Command

Runs a shell command in the run's copy of the code.

```json
{ "name": "Test", "run": "npm test", "minutes": 15 }
```

`minutes` (default 30), `keepGoing` and `keep` (files to keep when it ends)
are optional.

### Agent

Gives a task to Claude on the pipeline's machine, in the run's copy of the
code, the way a job runs there: the same permission mode and limits as a
job on that machine, never full access. Claude's answer is the step's
output. If Claude can't finish, the step fails.

```json
{
  "name": "Fix lint",
  "agent": "Fix the lint errors, then say what you changed.",
  "minutes": 20
}
```

Agent steps run only on a linked machine whose "Let sessions on this server
use it" switch is on. Otherwise the step fails and says why.

### Approve

Pauses the run until you approve or reject it on the run page. The run
shows under Runs, "Waiting for you". Only you can answer; a chat can't. With
phone approval on, approving asks your phone first.

```json
{ "name": "Ship it", "approve": "Send this build to TestFlight?", "hours": 4 }
```

Rejecting fails the run with "You rejected it". If nobody answers within
`hours` (default 24, at most 168), the run fails with "Nobody answered in
time".

### Screenshots in each fold pose

On a Mac with the simulator allowed, after an `install-in-simulator` step,
takes one screenshot of the run's simulator in each pose. The pictures are
kept with the run, named by pose (`01-closed.png`, `02-open.png`, ...).

```json
{ "name": "Poses", "screenshots": { "app": "com.example.App", "poses": "all" } }
```

`poses` is a list (`["closed", "open", "book"]`) or `"all"`. `app` (a bundle
id) or `scheme` (a link to open first) is optional; use one, not both.
AgentOS can set `closed`, `open` and `book` today; a step that asks for
`tabletop` or `tent` fails and says so. So does one on a machine without
the simulator, or with it turned off.

## Test reports

A command or agent step can read a JUnit XML report when it ends. Name it
with `report` (a path or a pattern inside the code):

```json
{
  "name": "Test",
  "run": "npm test -- --reporter=junit",
  "report": "test-results/**/*.xml"
}
```

Without `report`, AgentOS looks for `**/junit*.xml` and
`test-results/**/*.xml` written during the step. The run page then shows
how many tests passed, failed and were skipped, the failed tests with their
messages first, and how long they took. The full output stays on the Log
tab. A failed step's line names the failing tests.

Reports are read safely: no DTDs or entities, at most 4 MB per file and 20
files. Xcode's `.xcresult` bundles aren't read yet.
