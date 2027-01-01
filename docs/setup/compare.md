# Compare models

Compare models lets you type one prompt and see how two to four models
answer it, side by side, without knowing which answer came from which
model. You read the answers as A, B, C and D, pick the best one, and
then the names are shown. Over time the Compare form shows how often
you picked each model.

## Turning it on

1. Open Settings, Labs.
2. Turn on Runs, if it isn't on already.
3. Turn on Compare models.

A Compare models button now shows at the top of Runs, next to Research
if that is on too. Press it, type your prompt, tick two to four models
and press Start.

The models you can tick are Claude's: Fable, Opus, Sonnet and Haiku.
Codex and Gemini aren't offered yet. AgentOS can only tell that a chat
has finished, and read its answer, from Claude's own record of the
chat, so a Codex or Gemini chat would never look finished.

Compare runs on this server only, never on a linked machine, and only
you can start one. A chat can't start, stop, pick, show the names or
delete a comparison.

## Each answer is a chat

Each model answers in its own chat on this server, in its own empty
folder (usually `~/.agent-os/research/<id>/leg-<n>/`). Each chat starts
in Ask first mode, never in Full access, and nothing is approved for it
in advance: there is no settings file in its folder. It is told to
answer in its final message, not to use tools, not to write files, not
to ask questions back, and not to say which model it is.

If a chat asks for permission anyway, its card shows "Asking:" with the
question, and the other answers carry on. Its chat is in the sidebar
as "Compare A" (or B, C, D); answer it there or stop the comparison.

## How the names are hidden

When you start a comparison, AgentOS shuffles the order the answers are
shown in and keeps that order on the server. Until you pick or press
"Show names without picking":

- the answers are sent to your page as A, B, C in that order, with no
  agent, model, chat or session in them;
- a failure or a permission question that names a model is shown in
  plain words instead;
- the chats are named "Compare A", "Compare B" and so on in the
  sidebar and in All sessions;
- "Open the chat" isn't offered.

Once you pick, each card shows its model, your pick is marked "Your
pick", and a line says which letter was which. You can pick once, and
not after the names are shown.

### What it can't hide

- An answer can still name itself. AgentOS doesn't change an answer,
  but when one names its own model or maker (for example "Claude",
  "Sonnet" or "Anthropic") its card says "This answer may name its
  model".
- Opening one of the "Compare" chats from the sidebar before you pick
  shows its model, as any chat does.
- How long each answer took is shown, and a faster model may give
  itself away.

## The tally

Under each model on the Compare form you see "Picked 3 of 5": in how
many comparisons you picked from it was one of the models, and how
many times you picked it. A comparison where you only showed the names
doesn't count.

## Limits

- At most 2 runs go at once, research and comparisons together. A
  comparison counts as one run however many models it has. Others wait
  their turn.
- A comparison is over after 15 minutes. Any chat still going is marked
  as failed ("It ran out of time").
- A comparison is done when at least two models answered, and failed
  otherwise.
- A prompt can be up to 4000 characters. Each answer is kept up to
  40 KB.

## Stop and delete

Stop ends every chat still going; answers already in are kept. Delete
removes a comparison that is over, with its folders on this server.

## Notices

When every answer is in you get one notice, "Compare ready", or
"Compare failed" if fewer than two models answered. They use the same
switches as research, under Settings, Notifications, Runs. A notice
never names a model. A comparison you stopped isn't told.

Turning Compare models off in Labs stops every comparison still going.
