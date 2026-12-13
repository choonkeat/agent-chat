<!-- agent-chat export
title: Release 0 22 0 Secrets Test Eye Button
date: 2026-12-12
index: 01
slug: release-0-22-0-secrets-test-eye-button
session: 177858331bece981
agent: claude
version: 0.21.1 (23052cb)
-->

# Release 0 22 0 Secrets Test Eye Button

_2026-12-12 · 01 · claude · agent-chat 0.21.1 (23052cb)_

**USER**

> /npm-login-and-publish

<small>took 5.0s</small><br>
**AGENT**

> Starting the npm release: reading the release steps now.

<small>took 8.8s</small><br>
**AGENT**

> Step 1 of 8: drafting release notes. Notes for most changes already exist; two changes are missing from them (the secret pop-up and the "Agent stuck?" link). Reading those now.

<small>took 10.8s</small><br>
**AGENT**

> **Reply OK to use these notes for version 0.22.0** (or tell me what to change).
>
> Step 1 of 8: release notes drafted. Nothing is changed on npm yet.
>
> **Version: 0.22.0.** The last release was 0.21.1. This one adds new features, not only fixes, so the middle number goes up.
>
> **What I'm changing in the notes:**
> 1. The heading "Unreleased" becomes `## [0.22.0] — 2026-12-12`. The 13 entries already under it stay as they are (renaming files, sturdier uploads, upload progress, video previews, Unquote, and the rest).
> 2. I'm adding these 4 entries, because those changes were missing from the notes:
>
> - **Give the agent a password without it showing in the chat.** The agent can ask for a secret (a password or key). A box pops up in the chat and you type the value there, hidden. agent-chat holds it only while it runs. It never goes into the chat, the log or an export. The agent then runs one command with `agent-chat with-secret NAME -- command`. That gives the command the value, and any copy of the value in the command's output is shown as "[NAME hidden]". Only programs started from the agent's own session can get the value.
> - **Secrets are hidden everywhere they turn up.** If a saved secret appears anywhere in the chat, on screen, in the history, in the log or in a download, it is replaced with "[NAME hidden]". Saving a secret also cleans out copies of it that are already there, and the chat suggests you change that password. Secrets shorter than 8 characters are not hidden, and the box tells you so.
> - **Fix: the secret box's Cancel and Save buttons stay in view** on a short screen or while a phone keyboard is open.
> - **"Agent stuck?" link.** When the agent hasn't read your message after a minute, a link to its terminal shows beside the loading dots. This only appears where the app hosting agent-chat turns it on.
>
> After you OK this, I'll raise the version number, save and upload the change to the code repository, then publish to npm. That takes about 10 minutes, plus 1 or 2 approval clicks in your browser.

[Quick replies]
- OK, go ahead
- Change something

**USER**

> Just realised we haven’t tested secrets. Hmm how shall we do it here? Create a secret.txt that has lorem ipsum text with a secret injected? Link me to paynowlah.sg with mobile number as the secret?

<small>took 12.2s</small><br>
**AGENT**

> Release paused. Checking that the agent-chat running here already has the secrets feature.

<small>took 12.1s</small><br>
**AGENT**

> **Reply "Start" and a box will pop up in this chat asking for a secret. Type a made-up 8-digit mobile number, like 91234567.**
>
> The release is on hold until this test is done. The agent-chat running here is built from today's code, so the secret feature is live.
>
> I suggest the secret.txt idea and skipping the paynowlah link. The link test would show nothing new: I never see the real number, so the only link I could make would already say "[MOBILE hidden]". Please use a made-up number, not your real one.
>
> **The test, in 4 steps:**
> 1. You type the number into the pop-up.
> 2. I make a secret.txt file of lorem ipsum text with the number inside it. I do this without seeing the number.
> 3. I show the file in 2 ways:
>    - a. Through `agent-chat with-secret`. You should see "[MOBILE hidden]" where the number is.
>    - b. Opened plainly. This time I do see the number, and I paste the text into this chat. The chat should still show "[MOBILE hidden]" on your screen and in the saved chat log.
> 4. I check the saved chat log on disk and confirm the number isn't in it.
>
> This takes about 5 minutes. If it fails, you'll see the number in this chat, which is another reason to use a made-up one.

[Quick replies]
- Start
- Different test

**USER**

> Start

<small>took 37.6s</small><br>
**AGENT**

> MOBILE provided

<small>took 2.0s</small><br>
**AGENT**

> Step 1 of 4 done: secret saved. Step 2: writing secret.txt with the number inside it.

<small>took 8.2s</small><br>
**AGENT**

> Step 3 test. I opened the file plainly, so I've seen the number. These 3 lines contain it as I see it. Each should show "[MOBILE hidden]" on your screen:
>
> 1. Lorem ipsum dolor sit amet, call me at [MOBILE hidden] consectetur adipiscing elit.
> 2. Same number in coded form (base64): [MOBILE hidden]
> 3. In a link: https://example.com/pay?mobile=[MOBILE hidden]

<small>took 12.6s</small><br>
**AGENT**

> **Look at the test message above, the one starting "Step 3 test". If all 3 numbered lines say "[MOBILE hidden]", reply "Passed".**
>
> Steps 1 to 4 of the secret test are done, and every check I can make from here passed:
>
> 1. **The pop-up** saved the number. It was never sent back to me.
> 2. **The file**: I wrote secret.txt without seeing the number.
> 3. **What each route showed:**
>    - a. Through `with-secret`: both copies came back as "[MOBILE hidden]".
>    - b. Plain text, coded form (base64) and inside a link: all 3 are "[MOBILE hidden]" in the saved chat log and the event log (the record of everything that happened in the chat). The number is in neither file.
> 4. **Clean-up:** secret.txt is deleted.
>
> One limit, as designed: once I open the file plainly, the number is in my own working notes (Claude Code's transcript). agent-chat only cleans its own chat and logs.
>
> Next: if you reply "Passed", I go back to the release and ask you to OK the 0.22.0 notes.

[Quick replies]
- Passed
- Something showed the number

**USER**

> > **Clean-up:** secret.txt is deleted
>
> Ah you should’ve left it for me to check
>
> > once I open the file plainly, the number is in my own working notes (Claude Code's transcript)
>
> Yes but in our task, why did you need to do that? Or it’s not up to you; you must open it?
>
> I gave a fake number, so you can check yourself if it exists in our chat log or agent terminal output: [MOBILE hidden]
>
> Also, i don’t think we need to hide the content given in modal textarea in dots — OR at minimum, must provide an eye icon to show clear text. Otherwise I’m not even sure what content i provided

<small>took 5.8s</small><br>
**AGENT**

> Putting secret.txt back for you, then searching the chat log and terminal recordings for [MOBILE hidden].

<small>took 21.5s</small><br>
**AGENT**

> **secret.txt is back: `/tmp/claude-1000/s/051246997763/scratchpad/secret.txt`.** I made it the same way as before, without seeing the number.
>
> **1. Why I opened the file plainly.** I didn't need to. Nothing made me do it. I chose it as test step 3b, to check that the chat hides a copy I paste in. In a real task the `with-secret` command is enough, and I would never see the value. That step is the only reason the number reached me.
>
> **2. Where [MOBILE hidden] turns up now:**
> - **Chat log** (`agent-chats/2026-12/12-01-untitled-3384b740-….md`): 0 times. Your own message with the number is saved as "[MOBILE hidden]" too.
> - **Event log** (the record of everything that happened in the chat): 0 times.
> - **My working notes** (Claude Code's transcript): yes. It got there from step 3b and from your message. agent-chat hands me your messages exactly as you typed them, so the agent can act on them. Only the saved copies are cleaned.
> - **Terminal recording** (`/workspace/.swe-swe/recordings/session-e5bd35e9-….log`): yes, at least in the search commands I typed after you gave me the number. agent-chat can't clean this file, because swe-swe writes it, not agent-chat.
>
> **3. The dots in the pop-up.** I recommend keeping the dots by default, since people might be looking at your screen, and adding an eye button that switches between dots and plain text. That's a small change: about 20 minutes, including a test.
>
> Next: pick one. The release waits until this is decided.

[Quick replies]
- Add the eye button, keep dots by default
- No dots at all
- Leave as is, continue release

<small>took 3m 55s</small><br>
**AGENT**

> **Pick one for the secret pop-up's dots. The release is on hold until you do.**
>
> 1. **Add an eye button** that switches between dots and plain text, with dots by default (my pick). About 20 minutes, including a test.
> 2. **No dots at all.** About 10 minutes.
> 3. **Leave it as it is** and go back to the release.
>
> Where things stand: the secret test is done, and secret.txt is back for you at `/tmp/claude-1000/s/051246997763/scratchpad/secret.txt`. My last message may not have reached you. It explained where the number turned up: it's hidden in the chat log and event log, but it's still in my working notes and swe-swe's terminal recording.

[Quick replies]
- Add the eye button, keep dots by default
- No dots at all
- Leave as is, continue release

**USER**

> > Your own message with the number is saved as "[MOBILE hidden]" too
>
> oh that might have been the cause of my message appearing as unread and i sent as interrupted only to notice i seem to have sent my message and you’ve replied before then when i reload page i don’t see my message twice like before. check this bug?
>
> Add the eye button, keep dots by default

<small>took 3.9s</small><br>
**AGENT**

> Step 1 of 2: looking into why your message stayed "unread". Step 2 after that: the eye button.

<small>took 12.7s</small><br>
**AGENT**

> Step 1 of 2, still going: tracing how the page matches your sent message to the server's copy. I suspect that matching breaks when the server swaps the number for "[MOBILE hidden]".

<small>took 13.7s</small><br>
**AGENT**

> Step 1 of 2: cause found. The page matches your sent message to the server's copy by comparing the words. The server's copy has "[MOBILE hidden]" in place of the number, so the words don't match. The page then left your own copy dimmed as unread and drew a second copy. Writing the fix now.

<small>took 37.5s</small><br>
**AGENT**

> Both fixes are written: the message-matching fix and the eye button. Next: adding automatic browser tests for each, then rebuilding agent-chat.

<small>took 1m 7s</small><br>
**AGENT**

> Both fixes pass their browser tests (7 of 7 secret tests). I also ran the new message test against the old code, and it showed your bug: 2 bubbles instead of 1. Next: a screenshot of the eye button for you, while the Go tests run.

<small>took 17.5s</small><br>
**AGENT**

> Screenshots done. Waiting for the Go tests to finish (usually 1 to 3 minutes).

<small>took 11.0s</small><br>
**AGENT**

> **Reply "Commit" and I'll save both fixes to the code repository, add them to the 0.22.0 release notes, and go back to the release.**
>
> Both fixes are done and tested.
>
> 1. **Your message stuck as "unread".** Cause: the page matched your sent message to the server's copy by comparing the words exactly. The server's copy had "[MOBILE hidden]" where your copy had the number, so they didn't match. The page left your own copy dimmed forever, drew a second copy, and kept the text box locked. Reloading showed only the server's copy, which is why you saw it once. Fixed: the page now treats "[NAME hidden]" as matching any text in that spot, and swaps your copy for the hidden one. A test reproduced the bug on the old code (2 bubbles) and passes on the new code (1 bubble, box unlocked).
> 2. **Eye button.** Dots by default. Tap the eye to see what you typed, and tap again for dots. Every new pop-up starts with dots. Screenshot below.
>
> **Tests:** all 7 browser tests for the secret feature passed, and the Go tests passed. I haven't run the full browser test suite (about 30 minutes).
>
> **Two lines for the release notes:**
> - Added to the secret pop-up entry: "An eye button shows what you typed; it starts hidden."
> - New fix: "A message with a saved secret in it no longer sticks as unread with a second copy below it."
>
> The agent-chat in this chat window is still the old version until this session restarts.
>
> [eye-dots.png #1]
> [eye-shown.png #2]

[Quick replies]
- Commit
- Run the full 30-min tests first
- Change something

**USER**

> Commit, make build, and then run the full tests

<small>took 6.7s</small><br>
**AGENT**

> Step 1 of 3: saving the 2 fixes to the code repository. Then step 2, the build, and step 3, the full tests (about 30 minutes).

<small>took 30.9s</small><br>
**AGENT**

> Steps 1 and 2 of 3 done: both fixes are saved to the code repository, and the build finished. Step 3: the full tests are starting now and take about 30 minutes. I'll post progress every few minutes.

<small>took 4m 8s</small><br>
**AGENT**

> Step 3 of 3, full tests: 56 of 332 done, none failed so far. That's more tests than the 167 I expected, so this could take closer to an hour.

<small>took 4m 10s</small><br>
**AGENT**

> Full tests: about 48 of 166 done. The 332 counts a second try for each test, so it should still take about 30 minutes in total.
>
> 1 test failed both tries: an upload test (`chunk-upload.spec.cjs`, "a piece the tunnel refuses is sent again"). It expected the file box to say "retry 2/8" and saw "0%". This comes from the upload work in an earlier commit, not today's 2 fixes. I'll look into it after the run finishes.

<small>took 6.1s</small><br>
**AGENT**

> Full tests are still running, no new failures. While waiting I read the failed upload test: after 10 seconds the file box still said 0%, meaning it hadn't sent a single piece. I'll run that test again on its own after the full run ends, to tell a slow moment from a real bug.

<small>took 29m 2s</small><br>
**AGENT**

> **Reply OK to start the 0.22.0 release.**
>
> Steps 1 to 3 of 3 are done: both fixes are saved to the code repository, the build ran, and the full tests passed.
>
> **Full tests:** 329 passed, 1 skipped (by design), 2 failed on the first try and passed on the second. 37 minutes in all.
> - Correction: earlier I said the upload test failed both tries. It failed only the first try, then passed. The other test that needed a second try was a list-formatting test. Neither involves today's changes.
>
> **Release notes for 0.22.0:** these are the notes you saw before, with 2 small changes:
> 1. The secret pop-up entry now mentions the eye button.
> 2. A new fix line: "A message with a saved secret in it no longer sticks as unread."
>
> **After your OK, about 15 minutes:**
> 1. Raise the version number to 0.22.0.
> 2. Save and upload the notes and the new version number to the code repository.
> 3. Publish to npm. You'll get 1 or 2 approval links to click in your browser.

[Quick replies]
- OK
- Show me the full notes first

**USER**

> OK

<small>took 2.6s</small><br>
**AGENT**

> Release step 1 of 3: one required check first, which compares the text the agent receives with the last release. Then raising the version number.

<small>took 34.6s</small><br>
**AGENT**

> **Open this link and log in to npm** (it expires in about 5 minutes):
>
> https://www.npmjs.com/login?next=/login/cli/[REDACTED]
>
> Release step 2 of 3 is done: version 0.22.0 and the notes are uploaded to the code repository. The npm login had expired, which is why I need this. I'll notice by myself when you've logged in. Meanwhile the files for each computer type are building.

<small>took 2m 8s</small><br>
**AGENT**

> **Open this link and approve the npm publish:**
>
> https://www.npmjs.com/auth/cli/[REDACTED]
>
> You're logged in and all 6 computer-type packages are built at 0.22.0. Expect a second approval link after this one. 7 packages are going out in total.

**USER**

> Fyi to note if it changes our /npm-login-and-publish for future https://github.blog/changelog/2026-07-08-npm-install-time-security-and-gat-bypass2fa-deprecation/

<small>took 8.7s</small><br>
**AGENT**

> Noted. I'll read that npm article after the publish finishes.
>
> Release step 3 of 3, publishing: still waiting on your approval at https://www.npmjs.com/auth/cli/[REDACTED]. No packages are out yet.

<small>took 26.7s</small><br>
**AGENT**

> **Still needed: approve the publish at https://www.npmjs.com/auth/cli/[REDACTED].** No packages are out yet, and npm is waiting on that click.
>
> **About the npm article: our release steps don't need to change now.**
> 1. **The publishing change** affects only a special kind of npm token that skips the second login check (2FA). From around January 2027, those tokens can't publish directly. We don't use one. We log in through the browser and approve each publish in the browser, which is the human approval step the article recommends.
> 2. **The install change** (npm version 12): setup scripts in packages no longer run by default when someone installs them. agent-chat has one such script, and it only marks a file as runnable, which npm does on its own anyway. I expect nothing to break, but I haven't tested an install with npm 12.
>
> Separately: the article suggests "trusted publishing", which lets GitHub publish without a login link. That would mean moving publishing off this machine. Look into it after this release?

[Quick replies]
- Approved it
- Look into trusted publishing later
- Link expired

**USER**

> Approved it

<small>took 9.1s</small><br>
**AGENT**

> Approval received. The first package is uploading now. I'm watching for a second approval link.

<small>took 5m 41s</small><br>
**AGENT**

> **agent-chat 0.22.0 is live on npm.** To check: `npm view @choonkeat/agent-chat version` prints 0.22.0.
>
> The release is done. All 7 packages are published and each one shows on npm at 0.22.0:
> 1. @choonkeat/agent-chat
> 2. @choonkeat/agent-chat-linux-x64
> 3. @choonkeat/agent-chat-linux-arm64
> 4. @choonkeat/agent-chat-darwin-x64
> 5. @choonkeat/agent-chat-darwin-arm64
> 6. @choonkeat/agent-chat-win32-x64
> 7. @choonkeat/agent-chat-win32-arm64
>
> Your one approval covered all 7, so no second link came. The release commit, `chore(release): 0.22.0`, is uploaded to GitHub together with the eye-button and stuck-message fixes.
>
> Next: this chat is still running the old version. To get the eye button and the stuck-message fix here, start a new session.

[Quick replies]
- Thanks
- Look into trusted publishing next

**USER**

> Look into trusted publishing next

<small>took 2.2s</small><br>
**AGENT**

> Reading npm's trusted-publishing guide and checking what this repo would need. About 5 minutes.

<small>took 35.8s</small><br>
**AGENT**

> **Recommendation: switch to "GitHub publishes, you approve on npmjs.com".** Reply "Go" and I'll write the GitHub side (about 30 minutes). The npmjs.com side needs your clicks (about 10 minutes).
>
> **How a release would work after the switch:**
> 1. I write the notes and raise the version number, the same as now.
> 2. I upload a version tag (a name like v0.23.0 attached to that commit) to GitHub. GitHub then builds the 7 packages and sends them to npm as "waiting for approval". There's no login link and no npm password on this machine.
> 3. You open the "Staged Packages" tab on npmjs.com and approve the 7 there, using your second login check. Approving many at once is still being rolled out by npm.
> 4. Bonus: npm shows a "built by GitHub from this commit" badge on each package.
>
> **What it takes:**
> - **Me:** one GitHub file that does the build and upload, plus a repository link added to the 6 computer-type packages. npm refuses them without it, and today only the main package has one. One catch: the publish script is generated by another tool (`distribute-go-bin`), so the same change belongs there too.
> - **You, on npmjs.com, for each of the 7 packages:** Settings, then Trusted publishing, then enter choonkeat / agent-chat / the GitHub file's name. After the first release works, also turn on "disallow tokens".
> - **Limits:** the first release through GitHub must happen within 2 days of setting this up, or the setup expires. It only works if the GitHub repo is public. I couldn't check that from here.
>
> **Unclear until we try it:** whether one GitHub run can send all 7 packages, since npm's guide doesn't say. I'd test it on the next real release, and keep today's way working as a fallback.

[Quick replies]
- Go
- Not now
- Just publish from GitHub, no approval step

**USER**

> Must we move? Will our current process continue to work?

<small>took 3.6s</small><br>
**AGENT**

> Checking whether our current release steps keep working.

<small>took 3.6s</small><br>
**AGENT**

> **No, we don't have to move. Our current way should keep working, and you don't need to do anything.**
>
> 1. **What npm is ending:** publishing with a special token that skips the second login check (2FA). That's planned for around January 2027.
> 2. **What we do instead:** log in through the browser, then approve each publish in the browser with your second login check. That approval is the human check npm says it wants to keep. The article doesn't name it as something being stopped.
> 3. **Evidence it still works:** we released 0.22.0 this way, months after npm's first round of changes in August.
>
> **The one risk:** npm could change more later. If a release ever fails at the approval step, moving to GitHub is the backup plan, and I've already found out what it needs.
>
> Moving would only be worth it for convenience (no login link on this machine) or for the "built by GitHub" badge. It isn't needed.

[Quick replies]
- Keep current way
- Move anyway

**USER**

> /commit-log-then-end

<small>took 1.4s</small><br>
**AGENT**

> Saving this session's chat log, then ending the session.

