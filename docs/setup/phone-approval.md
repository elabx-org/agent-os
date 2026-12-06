# Phone approval

Phone approval keeps the owner-only things in AgentOS yours alone, even if
a chat misbehaves or someone steals your sign-in.

Today those actions are guarded by a proof your browser carries. A chat runs
on the same server as AgentOS, so a chat that was tricked could get hold of
that proof and pose as you. With phone approval on, the change also needs
your iPhone (or your Mac), which holds a key that nothing on the server can
copy.

## What it stops

**A chat gets tricked by something it reads.** A web page, a README or an
issue has hidden text that says "merge this and turn on full access". The
chat tries. Your iPhone shows "Merge pull request #212" and two words. You
didn't ask for that, so you tap Deny, and nothing happens.

**A chat raises its own powers.** Full access for itself, commands on your
Mac, approving its own pipeline: each one waits for your Face ID.

**Your browser sign-in is stolen, or left open.** Whoever has it can look
around, but AgentOS won't merge, delete sessions, sign out your devices or
change a machine's switches for them. Each of those waits for your iPhone.
(A terminal is the exception today: see
[What it does not protect against yet](#what-it-does-not-protect-against-yet).)

**Something slips in beside what you pressed.** The page and your iPhone
show the same two words for the same change. Your approval covers that
exact change, once: a different one, or the same one again, needs a new
approval.

## What it costs

A Face ID tap on about two dozen kinds of change, listed below. Chatting,
answering a chat's permission prompts and questions, and reading anything
are untouched. So are starting an ordinary session, renaming, stopping
things, and turning anything off or down.

It can stay off. Then nothing changes.

## Setting it up

1. On this server, turn on **Approve on your iPhone** in Settings, Labs.
2. On your iPhone, open the AgentOS app and go to **More → Phone
   approval → Add this iPhone**. Face ID confirms it.
3. To use your Mac as a second approver: in the AgentOS Mac app choose
   **Phone approval… → Add this Mac**. Then, in AgentOS on this server,
   open Settings, Phone approval, check the key shown matches the one in
   the Mac's window, and press **Add**. With ask-first on, your iPhone
   approves the Mac first.
4. In Settings, Phone approval, turn on **Ask my iPhone first**.

From then on, an owner-only change shows "Confirm on your iPhone" with two
words on the page. Open AgentOS on your iPhone, tap Phone approval, check
the change and the two words match, and approve with Face ID. The page
goes on by itself. Cancel on the page, or Deny on the phone, and nothing
changes.

## What needs approval

Only the direction that gives more needs your phone. Turning something
off, lowering a permission or removing an allowed thing never does.

**More power for a chat**

- Full access for a session, by any path: switching it on, starting a
  session with it (including a project's default of full access), forking
  or handing off a session that has it, starting a fresh session from a
  summary of one, and restarting into it
- Raising a session's permission (Ask first, Accept edits, Auto)
- Pressing Shift+Tab in a session whose cycle can land on full access
- Starting workers with full access
- Letting new chats in a project start with full access
- Trusting a project's setup steps and scripts
- Letting jobs on a machine run with more freedom
- Letting chats in a project send work to other machines without asking,
  or use GitHub Actions when a machine is off
- Letting chats run commands on this server
- Letting chats use the simulator on a Mac
- The chats' browser: turning it on, allowing a site, running it without
  Chrome's sandbox, or choosing a different Chrome
- Approving or saving a pipeline, and starting a to-do

**What Claude loads**

- Adding an MCP server
- Installing, turning on or updating a plugin, and adding a plugin
  marketplace
- Adding or changing a project's hooks (commands that run in every Claude
  chat of the project)
- Adding a source of skills and agents
- Keeping a machine's Claude setup matching this server's

**Your machines**

- Letting a machine link to this server, and making a code to link one
- Letting chats here use a machine, its terminal and files, or its
  commands
- Letting a machine's chats use this server, and this machine's chats use
  the server
- Keeping copies of a machine's sessions here, and giving a machine copies
  of this server's sessions
- Continuing a copy here when it carries Claude settings that can run
  commands

**Code you can't take back**

- Approving or merging a pull request, and turning on auto-fix for one
- Killing all sessions, deleting a session, deleting a file, deleting a
  background agent

**Who can get in**

- Signing out a device, or every other device
- Changing where phone notifications go
- Turning on a Labs switch
- Adding or removing a phone or Mac that approves, turning ask-first on or
  off, and the lost-phone reset

**What doesn't need it, on purpose**

- Answering a chat's permission prompt or question, including which
  simulator it may use: that's you answering, not a new power
- Starting an ordinary session, running a command or a job again, running
  an approved pipeline or a trusted script
- Deleting a project, a to-do, a plan or an automation: the sessions, files
  and conversations stay
- Cutting a machine off, deleting copies of its sessions, clearing the
  notification history: these take power away
- Editing a file in AgentOS's file view: a chat can already write files
  itself (see below)

## If you lose your phone

In Settings, Phone approval, start a reset. It completes after 24 hours:
then ask-first turns off and every phone and Mac that could approve is
removed, so you can add your new phone.

While it waits, you get a notice when it starts, 12 hours before and 1 hour
before, and a bar on every page says it is running. Any signed-in device can
cancel it, so a thief who starts one can be stopped.

If you added your Mac as a second approver, it can approve instead, and you
don't need a reset at all.

## What it does not protect against yet

Chats run as the same Unix user as AgentOS. A chat that edits AgentOS's
database or code directly, rather than asking AgentOS, could skip the check.
Closing that needs chats to run as a separate user. That is planned, not
built.

The same goes for a terminal. Anyone signed in to AgentOS, you or someone
with your stolen sign-in, can open a terminal, and a terminal runs commands
as AgentOS's user: it could merge with `gh`, or change AgentOS's files. Phone
approval guards AgentOS's own controls, not what is typed in a terminal.

A linked machine's own controls, reached through this server (approving a
pipeline that lives on your Mac, for example), are not asked about by this
server's phone approval yet.

An iPhone or Mac app older than the server may not know a new kind of
change. It then won't describe it, and you can't approve it: update the app.

## How it works

- Adding your iPhone makes a key in its secure chip (the Secure Enclave).
  The private half never leaves the phone; the server keeps only the public
  half. Your Mac does the same.
- When a change needs approval, the server writes down exactly what was
  asked: the method, the address, a fingerprint of the request's body, the
  kind of change and its details, who asked, and when. Those are the exact
  bytes your phone signs.
- Two words are worked out from those bytes. The page and your phone show
  them side by side, so you can tell it is the same change.
- Your phone describes the change from its own built-in wording, never from
  text the server sends.
- An approval works once, for that exact request, and only within 2
  minutes.
