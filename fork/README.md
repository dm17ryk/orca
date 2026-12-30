# Fork patches

This fork (dm17ryk/orca) is upstream stablyai/orca plus a few changes. Each upstream
stable release gets rebuilt here with those changes on top.

## Tracking work

- Every fork patch or change has an issue: a `type:` label (`feature`, `bug`, `chore` or `docs`),
  an `area:` label, `upstream-pr` (carried from an open stablyai/orca PR) or `fork-only`, and
  `priority:` and `effort:` labels. The issue names its patch number and upstream PR. The
  "Fork patches no longer apply" issues the release job opens are trackers: they get `type: bug`,
  `area: release` and a priority, but no `upstream-pr`/`fork-only` or `effort:` label.
- Fork PRs name their issue with `Closes #N` (from PR #11 on), so merging the PR closes the issue.
- Milestones are fork releases (`v1.4.299-dm.2`). An issue's milestone is the release that first
  ships it.
- The [Orca fork project](https://github.com/users/dm17ryk/projects/7) tracks all of it. Its
  statuses are Backlog, Ready, In progress, In review, Carried and Done. Carried means shipped in a
  fork release and still waiting for upstream. Done means the upstream release includes it, or a
  fork-only change has shipped. The status follows shipping, not the issue: an issue closed by its
  PR can still be Carried. Start and Target are the planned dates, ready for a roadmap layout view
  if one is added in the project UI.
- When a carried patch no longer applies to a new tag, link its issue by hand as a sub-issue of that
  tag's "Fork patches no longer apply" issue. The release job only opens that issue or comments on it.

## How it fits together

- `fork/patches/*.patch` is the fork's own change set, exported with `git format-patch`.
  It does not include the release workflow.
- `.github/workflows/fork-release.yml` takes the latest upstream stable tag `T`, checks
  it out on `release/v<version>-dm.1`, applies the patches with `git am --3way`, and
  builds an unsigned Windows installer. It publishes that as the `v<version>-dm.1` release,
  which the in-app updater reads.
- The orcad template, the Windows agent-browser driver and the two Windows ripgrep binaries
  come from the official `T` installer, not from npm. The template pins their checksums,
  so the workflow copies the official bytes before packaging.

## The Markdown composer patch

`0004-feat-native-chat-Markdown-toolbar-and-source-editing.patch` is one squashed commit of the
open upstream PR stablyai/orca#57368 (branch `feat/native-chat-markdown-source` here), taken
against upstream `main`. It replaces the earlier Markdown patches. Until the PR merges upstream,
regenerate it from that branch after each change. `upstream` is the stablyai/orca remote, not
this fork, whose `main` carries the fork patches:

```bash
c=$(git commit-tree "feat/native-chat-markdown-source^{tree}" -p "$(git merge-base upstream/main feat/native-chat-markdown-source)" -m "feat(native-chat): Markdown toolbar and source editing in the chat composer (stablyai/orca#57368)")
git format-patch -1 --no-stat --no-signature --start-number 4 -o fork/patches "$c"
```

Drop it once an upstream release includes the PR.

When the PR's base on `main` holds upstream changes to the same files that the release tag does
not have yet, the plain squash conflicts with the tag. Then rebuild 0004 on the tag with those
changes folded in: apply 0001-0003 to the tag, cherry-pick the missing upstream commits, apply the
plain squash, and export the result as one commit. Go back to the plain squash once a tag holds
those changes: the v1.4.294 series folded in upstream stablyai/orca#59142, and v1.4.295 has it.
For v1.4.296, 0004 is rebuilt on the tag: its composer CSS keeps upstream's zero-size hidden
markers and code-pill edges, and adds the PR's link and table styles.

## Carried upstream PRs

Open upstream PRs the fork carries until a release includes them. Each one is a single squashed
commit of the PR's head on its merge base with upstream `main`:

| Patch | Upstream PR         | What it fixes                                                                                                                       |
| ----- | ------------------- | ----------------------------------------------------------------------------------------------------------------------------------- |
| 0004  | stablyai/orca#57368 | Markdown toolbar and source editing in the chat composer                                                                            |
| 0005  | stablyai/orca#54802 | Windows: an error on an agent's stderr pipe no longer crashes the daemon and every terminal and chat                                |
| 0006  | stablyai/orca#59183 | Claude chats start a new conversation when the stored transcript is gone                                                            |
| 0007  | stablyai/orca#57329 | Windows: System32 stays ahead of Git for Windows' MSYS directories in PATH                                                          |
| 0008  | stablyai/orca#54738 | The browser pane no longer steals focus or raises background windows                                                                |
| 0009  | none (fork only)    | Profiles that used the fork's Enter swap keep Shift+Enter to send; the setting itself is upstream's now                             |
| 0010  | stablyai/orca#59655 | Scheduled workspace cleanup deletes only when "Let scheduled cleanup delete workspaces" is on (#56504)                              |
| 0011  | stablyai/orca#59676 | A stale terminal daemon holding only ended agents is replaced after an update (#57828)                                              |
| 0012  | stablyai/orca#59802 | Setting to choose the graphics processor (GPU): Chromium switch plus the Windows per-app GPU preference                             |
| 0013  | none (fork only)    | Subagents tab in the right sidebar: the focused chat's subagents and background work as a tree, with elapsed time and Stop          |
| 0014  | none (fork only)    | Emoji picker in the chat Markdown toolbar: Unicode category tabs (data from emojibase-data 18.0.0) and search across all categories |

0010-0013 come from this fork's branches (`feat/workspace-cleanup-guard`, `fix/stale-daemon-after-update`,
`feat/gpu-preference`, `feat/subagents-panel`), refreshed the same way with the branch in place of
`upstream-pr/N`.

Refresh one from its PR (`N` is the PR number, `K` its patch number):

```bash
git fetch upstream pull/N/head:refs/remotes/upstream-pr/N
c=$(git commit-tree "upstream-pr/N^{tree}" -p "$(git merge-base upstream/main upstream-pr/N)" -m "<PR title> (stablyai/orca#N)")
git format-patch -1 --no-stat --no-signature --start-number K -o fork/patches "$c"
```

Drop a patch once an upstream release includes its PR, and renumber the ones after it.

From v1.4.299 on, 0006, 0010 and 0013 are rebuilt on the tag instead, and from v1.4.304 on 0014
too: apply the series up to the patch, resolve the conflict, and export that commit with
`git format-patch -1 --start-number K`.
0006 keeps the WSL desktop-selection check from stablyai/orca#60193. 0010 imports
`restoreAutomaticAccountSwitchProviderMap` in `automatic-switch-reason.ts`, and on v1.4.300 adds its
switch row to the reworked cleanup settings pane. On v1.4.304 it keeps upstream's run recorder,
which records a scheduled run the switch held once and then only when its holds change. 0013
waits for the GPU registry write after v1.4.300's restart routing hands a non-main window's
request to the main window, and on v1.4.304 after the profile relaunch's commit hook. 0014 adds
its `rightSidebar` locale keys after v1.4.304's `statusBar`. Go back to the plain squash once a
tag holds the upstream changes the PR branches sit on.

For v1.4.308 the whole series is rebased on the tag (apply it to v1.4.304, then
`git rebase --onto v1.4.308 v1.4.304`). 0001 drops upstream's Windows publisher-name list along
with `publisherName`. 0004 routes its text commands through upstream's
`native-chat-prompt-input-adapter.ts` with its disposed-editor guard, and keeps upstream's
`~~`-only strikethrough and disabled setext underlines. 0007 keeps upstream's append-only PATH
seeds last. 0010 checks the unattended-deletion switch inside upstream's `beforePtyStop` re-check
too. 0013 waits for the GPU registry write after `relaunchApp` registers the relaunch, and the WSL
drive conversion uses `relaunchAppIfPossible`.

For v1.4.326 the whole series is rebased on the tag again, and the numbers after 0010 moved down by
one. The numbers in the notes above are the ones of their time.

- The old 0011 (stablyai/orca#59672) is gone: upstream starts Orca's hook exe directly itself.
- 0009 shrank to a settings migration, since upstream has its own send-shortcut setting. It no
  longer needs 0004.
- 0006, 0007 and 0008 stay although upstream closed their PRs.
- 0004 puts the formatting buttons in the composer's bottom row; a narrow composer folds them into
  the "More formatting" menu (into "More chat controls" up to v1.4.326-dm.2, which put two "…"
  buttons side by side). Its Markdown preview has its own parser with setext underlines on,
  because upstream's composer parser has them off, and it sorts its decorations: prosemirror-view
  1.42.9 drops node decorations added out of order.
- 0014 has a Hands category and leaves out Unicode 18 emoji, which Windows fonts cannot draw yet.
  After v1.4.326-dm.2 it also has a Recent tab with the last 36 picked.
- From v1.4.326-dm.2 on, 0012 reads Orca's own GPU entry through `reg.exe` when another app's value
  in the shared key is malformed. In v1.4.326-dm.1 the choice was silently not written then.

For v1.4.327 0004, 0005, 0010 and 0012 are rebased on the tag. 0005 adds its stderr error listener after
upstream's moved stderr reader. The runtime stubs in 0010's tests follow upstream's `runtime.parts`, and
0011's test moves its fake clock until the work settles instead of by a fixed amount.

From v1.4.327-dm.2 on, 0010-0012 carry the review fixes from their upstream pull requests: a queued folder
follows the unattended-deletion switch until one of its worktrees is gone (0010), a stale daemon is stopped only
when its pid, start time and launch nonce all match (0011), and a GPU choice made in Windows is kept until the
user picks one in Orca again (0012).

v1.4.327-dm.2 also has the second review round. A stale daemon is first asked to retire by itself and is shut
down only when it refuses (0011). Switching profiles writes the GPU choice of the profile being opened, and the
wait for GPU registry writes before a restart has one 3 s limit in total (0012).

## Regenerating the patches

Run these when the fork's own changes (0001-0003) change. Use the upstream release tag the
changes were made on as the base, and leave out the commits that only touch `.github/workflows/`.
This removes only the fork's own patches: 0004 and the carried PRs come from the sections above
and stay as they are.

```bash
git log --reverse --no-merges --format=%H v<base-tag>..main -- ':!.github/workflows' > fork/commits.txt
rm -f fork/patches/000[1-3]-*.patch
i=0
while read sha; do
  i=$((i+1))
  git format-patch -1 --no-stat --start-number "$i" -o fork/patches "$sha"
done < fork/commits.txt
```

Then check that the series still applies to the tag:

```bash
git worktree add --detach ../orca-patch-test v<base-tag>
git -C ../orca-patch-test am --3way "$PWD"/fork/patches/*.patch
```

## Upstream bumps

When the next upstream stable tag comes out, the release job applies the series one patch at a
time with `git am --3way`. 0001-0003 are required: if one of them no longer applies, the job
fails before anything is built. A carried-PR patch (0004 and later) that no longer applies is
skipped: the installer is still built, but only kept as a workflow artifact. Nothing is published, the
job fails, and it opens (or comments on) a "Fork patches no longer apply to T" issue. `fork/patches/depends`
names patches cut on top of another one (`0014 0004`): such a patch is skipped together with the
patch it needs, so it never applies half a feature. Add a line there when a new patch is cut on top
of another carried patch. A failed scheduled run
opens a "Fork release failed" issue. Either way, rebase the patches by hand on the new tag,
regenerate `fork/patches/`, push, and run the workflow with `rebuild` to publish the next
`-dm.<n>` with every patch.
