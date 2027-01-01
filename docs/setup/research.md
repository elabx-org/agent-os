# Research

Research lets you type a question in AgentOS and get back a written
report. A Claude chat on this server searches the web, reads what it
finds and writes the report, with a numbered list of its sources. You
see it in Runs, like any other run, and you get a notice on your phone
when it is done.

## Turning it on

1. Open Settings, Labs.
2. Turn on Runs, if it isn't on already.
3. Turn on Research.

A Research button now shows at the top of Runs. Press it, type your
question, pick Quick or Thorough and press Start.

- Quick uses about 3 to 5 sources and gives a short answer.
- Thorough uses about 8 to 15 sources and writes a fuller report.

Research runs on this server only, never on a linked machine, and only
you can start one. A chat can't start, stop or delete research.

## What the research chat may do without asking

Each run gets its own empty folder on this server, in the research
folder under AgentOS's data folder (usually
`~/.agent-os/research/<id>/`). The chat starts in that folder in Ask
first mode, never in Full access. AgentOS writes a settings file into
the folder (`.claude/settings.json`) that lets the chat, without asking
you:

- search the web,
- open and read web pages,
- read, write and change files inside its own folder.

It can't change that settings file, or add tools, inside its folder.

## What still asks you

Everything else asks you first, as any chat in Ask first does: running
a command, reading or changing a file outside its folder, or using a
tool it wasn't given. While it waits, the run shows "It is asking" with
the question, and Open the chat lets you answer it there.

The chat is told to treat web pages as information, not instructions.
That lowers the risk of a page talking it into something, but it isn't
a guarantee, which is why anything outside the web and its own folder
still asks.

## Limits

- At most 2 runs go at once, research and comparisons (Compare
  models) together. Others wait their turn.
- A run is stopped after 30 minutes and marked as failed ("It ran out
  of time").
- A question can be up to 2000 characters.
- The report is read from `report.md` in its folder, up to 200 KB. If
  the chat didn't write one, its last message is kept instead.

## Stop and delete

Stop ends a run that is still going and its chat. Delete removes a run
that is over: its report and its folder on this server. If AgentOS
restarts while a run is going, it carries on if its chat is still
there; if the chat is gone, the run is marked as failed.

## Notices

When a run finishes or fails you get one notice, "Research finished"
or "Research failed", using the switches under Settings, Notifications,
Runs: a failed run is told when "When a run fails" is on, and a
finished one when either switch is on. A run you stopped isn't told.

Turning Research off in Labs stops every run still going.
