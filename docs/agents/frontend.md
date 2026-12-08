# Frontend — what `apps/web/AGENTS.md` and the CSS rule do not say

The design-system source of truth is `apps/web/AGENTS.md` (visual direction, tokens, pitfalls);
the CSS rules are `.claude/rules/css.md`. This file keeps the lineage, the skill entry points and
a pointer to the visible-UI card rule.

## Design-system lineage: do not re-propose the rejected generations

The current system is the third generation, 動森 (Animal Crossing × ゆるキャン) on
`animal-island-ui`; its current visual direction is the one `apps/web/AGENTS.md` states.
Generation one (京吹夏季 double-accent blue, 2026-04-21) and generation two (リズ浅蓝 `#7aade4`,
2026-04-30, rejected by the owner as "太淡") were dropped; do not bring either back as an option.
The original design contract files are archived under `docs/archive/root-docs/`, and every file in
`docs/design/animal-island-ref/` carries a stale, superseded banner.

## Design work goes through the design skills first

The owner caught manual px→rem fixes, a header redesign and i18n done by hand and required a
restart ("在做刚刚的那些事情的时候你用了对应的 skill 了吗"). `.claude/rules/css.md` requires
`/css-audit` before a frontend commit; the wider habit is to invoke the skill before the work:
`/css-audit` or `/shadcn` before CSS, `impeccable` before redesigning a component and its
`typeset`, `harden` and `animate` commands for fonts, for i18n and error states, and for motion,
`/design-overhaul` to orchestrate a multi-step redesign.

## Visible-UI cards (owner, 2026-09-21)

A card with a user-visible surface in `apps/web` differs in three ways: kimi writes it; its
before/after comparison screenshots and screenshots of the flow go to the owner as files; and it
merges only once the owner has accepted it. After that acceptance the coordinator may merge it
(owner, 2026-12-03: 「我本人验收之后编排可以点」). A change inside `apps/web` with no
user-visible surface (a test helper, a build config) is not a visible-UI card. Its review looks at
whether the component looks right as well as at the code ("不光要看代码，还要看组件是否好看",
2026-09-13). The review brief carries that check as an instruction of its own (the
visible-UI reviewer instruction in `docs/ops/orca-card-delivery.md`): #2144 passed three
review rounds that read only the code, and the owner sent it back on its first screenshots
("当前版本第一眼不好看", 2026-12-02). Before it is submitted, its author starts it locally and shows it to the owner
("在你提交之前本地启动给我看看", 2026-09-05).

The screenshots stay out of the PR (替身 2026-12-03 凌晨代定，owner 2026-12-03 认可: "截图交付：放在本地固定目录，汇报里列出路径就行，
我自己看。PR 里不用嵌图，正文写「owner 已看截图验收」"; the owner corrected it later that day, before any
acceptance: "PR 正文先别写「owner 已看截图验收」"). They are kept in a fixed local directory, named
in the machine-local notes, and the report to the owner lists their paths. The PR body says
「owner 已看截图验收」 only once the owner has looked at them and accepted.

An acceptance covers the version the owner looked at. If the visible UI changes after it, the
acceptance no longer counts: the screenshots are taken again and go back to the owner for a new
acceptance (owner, 2026-12-03, asked whether an earlier acceptance still counts once the UI
changes: 「不算，一改就重发截图重新验收」). Until the owner accepts again, the PR body does not say
「owner 已看截图验收」. Read together with the merge rule above, this means the coordinator merges
only the head the owner accepted, pinned with `gh pr merge --match-head-commit`. So that the pin
names the head the owner saw, the report that sends the screenshots names the head they were taken
from, and any other head has not been accepted. Naming the head and pinning it are how a merge is
made here, not the owner's words.

The same 2026-09-21 message said "不需要等机器人窗口，你看一下memory，之前给你提过机器人的事情". It
pointed back to the rule that a bot which left nothing does not block (`docs/ops/review-gate.md`),
and it is not an exception for visible-UI cards. No bot window stands between the card and the
owner's look: the screenshots can go to the owner as soon as the candidate is ready. The merge,
whoever makes it, still passes the merge hook in `docs/ops/review-gate.md`, including its
refusal in the first minutes before the bots have spoken.

## Cite the installed API, never a remembered major version

Read the installed `.d.ts` and the lockfile (`node -p "require('ai/package.json').version"` from
`apps/web`) before naming an API or a version in a brief.
