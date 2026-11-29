<!-- agent-chat export
title: Clear And Then Token Cost And Elided Chat Design
date: 2026-11-28
index: 02
slug: clear-and-then-token-cost-and-elided-chat-design
session: 2d3751708bf363b3
agent: claude
version: 0.21.1 (9961dc6)
-->

# Clear And Then Token Cost And Elided Chat Design

_2026-11-28 · 02 · claude · agent-chat 0.21.1 (9961dc6)_

**USER**

> I notice tokens don’t drop significantly immediately after a use of /clear-and-then. Is the problem asking the agent to read the chat transcript file? 
>
> (Did we use it in past recordings and would any jsonl give us clues?)

<small>took 5.0s</small><br>
**AGENT**

> Step 1 of 3: finding past /clear-and-then uses in the jsonl transcripts, then measuring context tokens before and after each (about 10 minutes).

<small>took 31.6s</small><br>
**AGENT**

> Step 2 of 3 done: found 5 real uses in the jsonl and measured each. Early reading: the transcript read is about 6-10k tokens, while 48-57k is already there before the agent reads anything. Step 3: checking that floor against brand-new sessions, and that I paired the right before/after sessions (about 5 minutes).

<small>took 19.8s</small><br>
**AGENT**

> **Type `/context` in the agent terminal and paste it here.** The transcript read is a small part of it. The main limit is a floor of 48-57k tokens that `/clear` cannot go below.
>
> Step 3 of 3 done: I measured the 5 uses in the jsonl that start with `/clear` and the `resume … read the whole file` line. All are from November. Context tokens, in thousands:
>
> | Use | Before clear | First call after | Transcript read adds | After read | About 9 calls in |
> |---|---|---|---|---|---|
> | Nov 8 (iter) | 87 | 57 | 6 | 65 | 100 |
> | Nov 8 (iter) | 132 | 57 | 7 | 66 | 107 |
> | Nov 9 (iter) | 168 | 57 | 9 | 68 | 98 |
> | Nov 17 (mcp-apps) | 142 | 48 | 10 | 59 | 81 |
> | Nov 18 (swe-swe) | 181 | 54 | 10 | 66 | 77 |
>
> 1. **`/clear` works.** The first call drops to about what a brand-new session starts with in the same folder (iter 56.5k, mcp-apps 47.3k, swe-swe about 54k).
> 2. **The floor is the biggest piece.** 48-57k is already there before the agent reads anything.
> 3. **The transcript costs 6-10k.** That step also includes the `check_messages` result (about 1k or less in four of the five). Skipping the read would save at most that.
> 4. **The count climbs back quickly.** Plan files and source code add another 11-41k within about 9 calls. The first Nov 8 use passed its old 87k and reached 100k, so it looks like no drop.
>
> Limits: "before" is the last call in the previous session in the same folder. I could not confirm by chat id that it was the same chat for the first Nov 8 and Nov 17 uses. I did not measure the older September and October uses.
>
> Next: run `/context` (under 1 minute). It splits the floor into its parts (system prompt, tools, memory files), which the jsonl totals cannot, so we can see what is trimmable.

[Quick replies]
- I'll paste /context
- Cap the transcript read anyway
- Measure the older uses too

**USER**

> Is there a suitable live session i can do that in now or give me a link to resume recording

<small>took 1.8s</small><br>
**AGENT**

> Listing live sessions and resumable recordings to pick one for `/context` (about 2 minutes).

<small>took 21.1s</small><br>
**AGENT**

> **Use this session: open its Terminal tab, type `/context`, press Enter, and paste the output here.** No resume needed.
>
> It suits the floor question because its first call was 46.2k tokens, with no transcript read. The "Messages" line will include today's work. The other lines (system prompt, tools, memory files) are the floor.
>
> If you would rather use a session where `/clear-and-then` ran, the Nov 18 one (181k before, 54k after) can be resumed:
>
> [Resume choonkeat/swe-swe@main, ended Nov 19 (forked)](/api/fork/95d1781d-620e-42da-89ca-67201f6af271)
>
> 1. Click the link. It opens a new session and leaves the recording as it is.
> 2. Type `/context` in its Terminal tab.
>
> Its metadata still names the agent conversation from before the clear (`9c18f70d`), so the fork may load about 181k of messages. I have not clicked it to check. The non-message lines are what we need, and they don't depend on which conversation loads.
>
> Step 1 of 2 done: session picked. Next: `/context` in this session's Terminal tab (under 1 minute).

[Quick replies]
- I'll paste /context
- Estimate the floor without it
- Cap the transcript read anyway

**USER**

> Forked. See session f3b42db1-afca-4adc-b17e-cf4d79eac8ee
>
> [image.png #1]

<small>took 1.5s</small><br>
**AGENT**

> Step 2 of 2: reading your screenshot and the forked session's terminal output (about 2 minutes).

<small>took 14.0s</small><br>
**AGENT**

> **Trim `/home/app/.claude/projects/-workspace/memory/MEMORY.md` first.** It is 19 KB, about three quarters of the memory text loaded at the start of every swe-swe session. I estimate that at 8k tokens, about as much as a transcript read.
>
> Your `/context` screenshot, without Messages (about 42k tokens in all):
>
> | Part | Tokens | Can you trim it? |
> |---|---|---|
> | System tools | 16.7k | Not through these files |
> | Memory files (3) | 10.5k | Yes, mostly MEMORY.md |
> | Skills (78) | 8.2k | Yes, remove unused ones |
> | System prompt | 3.1k | Not through these files |
> | MCP tools, server instructions, custom agents | 3.8k | Partly |
>
> 1. **Your answer: the transcript read is not the main problem.** The Nov 18 clear cut 181k to 54k. Reading the chat log and the `check_messages` result then added 10k.
> 2. **The fixed part is the main limit.** 42k of that 54k is the table above. The other 12k is not itemised; my guess is startup reminders and tool lists that count under Messages.
> 3. **What trimming could save:** memory plus skills are 18.7k, and you would keep some of that. A realistic cut is about 10k per start (my estimate), roughly what skipping the transcript read would save, but without losing the chat history.
>
> I checked your fork through its terminal and it shows the same numbers. At 180.6k it matches the pre-clear conversation (180,519), so the resume link loaded the context from **before** the `/clear`. You can end that fork.
>
> Both steps done. Next: reply "Trim it" and I'll draft a shorter MEMORY.md for you to read before I change anything (about 10 minutes).
>
> Separately: the fork link bringing back pre-clear context looks like a swe-swe bug. Look into it next?

[Quick replies]
- Trim it
- Look at the fork bug
- List the 78 skills to prune
- Stop here

**USER**

> Fine: the setup matters more, but let’s still look to improve /clear-and-then since it’s a slash command we ship. Discuss

<small>took 2.8s</small><br>
**AGENT**

> Checking how long your chat logs get, so the suggestions rest on real sizes (about 2 minutes).

<small>took 16.6s</small><br>
**AGENT**

> **Decide one thing: should the agent read only the recent part of the chat after `/clear-and-then`?** I recommend yes.
>
> Today the agent is told to read the whole saved chat. A "token" is the unit used to count how much text the agent is holding. Cost by chat length, estimated from the past uses:
>
> | Saved chat | Size | Cost to read it all |
> |---|---|---|
> | Typical (half are shorter) | 11 KB | about 4k tokens |
> | Long (9 in 10 are shorter) | 37 KB | about 15k tokens |
> | Longest of 244 | 106 KB | about 42k tokens |
>
> So the read is cheap in most chats. But the cost grows with the chat, and one chat used the command three times. A full read at its third use would be about 34k tokens, mostly old discussion.
>
> **What I suggest**
>
> 1. Change the line typed after the reset to: "read the last 150 lines for context; read earlier parts only if the instruction needs them".
> 2. Chats shorter than 150 lines are still read in full, so nothing changes for them.
> 3. For the others, the agent starts with recent messages. In the 7 uses I measured, the last 6 of your messages and the replies to them came to 8-17 KB, or about 3-7k tokens.
>
> **What could go wrong:** you agreed something early on ("never touch the login page"), and the agent doesn't look back and misses it. Telling it to look back when needed lowers that risk but does not remove it. `/clear-and-then` with a short word like "start" is the riskiest case, because the instruction says little about what to look for.
>
> **What it won't fix:** the 42k tokens of fixed setup, or the files the agent opens for the next task.
>
> Step 1 of 2 done: options weighed. Step 2 is the change: one line of wording, its tests and the design note, about 30 minutes, plus about 30 minutes for the full test run. I have changed nothing yet.
>
> Next: reply "Do it" or "Keep reading everything" (under 1 minute).

[Quick replies]
- Do it
- Keep reading everything
- Use a different cutoff
- Only for long chats, over 25 KB

**USER**

> How about borrowing inspiration from https://x.com/Alezander9/status/2115131891766657357 explain their technique and how we can improve ours

<small>took 1.6s</small><br>
**AGENT**

> Step 1 of 2: reading that post (about 3 minutes).

<small>took 19.1s</small><br>
**AGENT**

> The technique is in a 57-second video, not the post text. I'm stepping through its frames and reading a written summary of it (about 5 minutes).

<small>took 47.7s</small><br>
**AGENT**

> Step 1 of 2 nearly done: I have frames from the whole video and am reading the last batch. Next: what it means for `/clear-and-then` (about 2 minutes).

<small>took 25.8s</small><br>
**AGENT**

> **Choose whether to swap my "last 150 lines" idea for theirs: read your messages and the ending, then search for the rest.** I recommend the swap.
>
> ## Their technique: "context retrieval"
>
> I viewed still frames (no sound) from the 57-second video and read the key parts of their public code.
>
> 1. When the agent's memory gets full, they start a fresh session at once, without writing a summary.
> 2. The complete old session stays saved as a file, including the output of commands the agent ran.
> 3. The fresh agent is told where the file is, with this instruction: "search it with rg for what you need, do not read it whole" (`rg` is a text search program).
> 4. It also gets a recipe: read the first message or all of the person's messages, the agent's last message and a small part of the end, then search for key details.
> 5. Standing instructions (up to 4 KB) are given to every fresh session, so those rules don't depend on a search.
>
> Their reported result, on one session of about 400k tokens (a token is a unit of text the agent holds):
>
> | Method | Time to resume | Cost |
> |---|---|---|
> | Summary, when recent text is no longer stored for cheap reuse | 38 s | $1.99 |
> | Summary, when it still is | 29 s | $0.17 |
> | Their search | 15 s | $0.10 |
>
> Five searches brought in 5,423 tokens. I have not verified these numbers, and I saw no test of whether the agent missed anything. They also compare against **summarising**, which our `/clear-and-then` doesn't do.
>
> ## What we already share, and what we lack
>
> We already start fresh and keep the chat file. Two differences matter:
>
> - **We say "read the whole file".** They say the opposite.
> - **Our file holds only what was said.** Theirs also holds command results, such as an exact error message. Claude Code keeps its own fuller record on disk, but our line doesn't mention it.
>
> ## How I'd improve ours
>
> 1. **Do now: change the line.** "Don't read the whole file. Read all the USER messages and the last part, then search the file for anything else you need." Your early rules are more likely to be seen than with my 150-line cutoff, because it reads your messages from the whole chat.
> 2. **Do now: keep short chats simple.** Under about 25 KB (200 of your 244 saved chats), still read everything. It costs roughly 10k tokens or less and nothing is missed.
> 3. **Later: point to the fuller record too,** for exact errors and command results. It only works for Claude, and finding the right file needs help from swe-swe, so it must fall back cleanly when that help is missing.
>
> Rules that must always hold belong in `CLAUDE.md`, which Claude Code loads at every fresh start. That is our version of their standing instructions.
>
> **Remaining risk:** a rule that appears only in the agent's replies can still be missed. People replying to these posts raise the same worry: the agent may not think to look a rule up.
>
> Step 1 of 2 done: technique explained. Step 2 is building items 1 and 2: about 45 minutes, plus about 30 minutes for the full test run. Nothing is changed yet.
>
> Sources: [the post](https://x.com/Alezander9/status/2115131891766657357), [Mainplane code](https://github.com/mainplane-ai/mainplane), [Digg summary with replies](https://digg.com/ai/t90kl0um)
>
> Next: reply "Build 1 and 2" (under 1 minute).

[Quick replies]
- Build 1 and 2
- Only item 1, for every chat
- Explore item 3 first
- Stop here

**USER**

> > **What could go wrong:** you agreed something early on ("never touch the login page"), and the agent doesn't look back and misses it. Telling it to look back when needed lowers that risk but does not remove it.
>
> Seem like this risk you pointed out affects this technique too?
>
> How about we have a way to read the conversation file but with agent parts elided?

<small>took 3.2s</small><br>
**AGENT**

> Step 1 of 2: measuring your idea on all 244 saved chats: how small they get with agent parts cut, and whether your short replies still make sense (about 5 minutes).

<small>took 22.0s</small><br>
**AGENT**

> **Reply "Build it" to replace my last proposal with yours: all your messages kept, agent parts cut.** You are right on both points.
>
> ## Does the Mainplane technique have the same risk?
>
> Yes. Searching only works if the agent thinks to search. A fresh agent doesn't know that "never touch the login page" was ever said, so it has no reason to look for it. Your idea handles rules you typed yourself: they are always shown, with no search needed.
>
> ## How small does it get?
>
> I measured 243 saved chats (about 2.4 bytes per token, based on the past uses; a token is a unit of text the agent holds):
>
> | What is kept | Typical chat | Large chat (9 in 10 are smaller) | Largest |
> |---|---|---|---|
> | Everything (today) | 11 KB | 36 KB | 106 KB |
> | Your messages only | 1 KB | 3 KB | 9 KB |
> | Yours, plus the last 300 characters of the agent message before each | 3 KB | 7 KB | 21 KB |
>
> The middle row is tiny, but it breaks some replies. 311 of your 2,222 messages (14%) are under 40 characters. A reply like "Do it" or "Both" can't be understood without the question before it. So I recommend the **third row**: even the largest chat takes about 9k tokens, against about 42k today.
>
> ## What the fresh agent would read
>
> ```
> USER (line 15): Discuss @tasks/…read-resource.md
> [agent: lines 20-55 cut, ends with: "…choose one. (a) I add
>  items 1-5 to the task file now, or (b) I start the Phase 3 check."]
> USER (line 57): Both: update file, then Phase 3
> ```
>
> 1. Every message you wrote is shown in full.
> 2. Each cut shows how the agent's message ended, usually the question you were answering, and its line numbers in the full file. The agent can open exactly that part.
> 3. The last exchange before the reset is shown uncut, since most next instructions build on it.
> 4. agent-chat writes this shortened copy to a temporary file at reset time, so your saved chats folder is untouched.
> 5. The same copy can be used for every chat, so the "under 25 KB" exception from my last message is no longer needed.
>
> ## What is still not covered
>
> - **A rule the agent proposed and you accepted with "yes".** You see "yes" and the ending, but the rule may be in the middle of the cut part. The line numbers let the agent open it, but it still has to decide to.
> - **Facts only the agent found**, such as an error message. It must open or search the full file. The instruction will say so.
>
> So the risk drops a lot, but does not reach zero.
>
> Step 1 of 2 done: your idea measured, design ready. Step 2 is building it: shortened copy, new reset line, tests and design note, about 2 hours, plus about 30 minutes for the full test run. Nothing is changed yet.
>
> Next: reply "Build it" (under 1 minute).

[Quick replies]
- Build it
- Keep more of each agent message
- Keep agent messages I said yes to in full
- Stop here

**USER**

> I want to Build it, but in a new session with its own worktree

<small>took 3.4s</small><br>
**AGENT**

> Step 1 of 3: writing the plan for the new session. Then: create its worktree (a separate copy of the code on its own branch), then start it (about 5 minutes).

<small>took 30.2s</small><br>
**AGENT**

> **[Open the new session](/session/b34df387-51ec-44e4-9a6a-71bdf3adba16)** and watch for its first message there.
>
> Steps 1-3 of 3 done:
>
> 1. Worktree created (a separate copy of the code, on its own branch): `/repos/agent-chat/worktrees/clear-and-then-elided`, branch `clear-and-then-elided`, starting from 0.21.1.
> 2. Plan saved there: `tasks/2026-11-29-clear-and-then-elided-chat.md`. It holds the design you approved, the measurements and the tests to run. It is not committed.
> 3. Session started and the build instruction sent. I told it to ask you before it commits, merges, pushes or releases. The message was delivered, but I have not yet seen it start.
>
> Estimate: about 2 hours to build, plus about 30 minutes for the full test run.
>
> Next: click the link and check it has replied (under 1 minute).
>
> Separately: the resume link that loaded the conversation from before the `/clear` is still not looked into. Handle it next, here?

[Quick replies]
- Yes, look at the resume link
- Check that the new session started
- Trim MEMORY.md next
- Stop here

**USER**

> /commit-log-then-end

<small>took 2.9s</small><br>
**AGENT**

> Saving and committing this session's chat log, then ending the session.

