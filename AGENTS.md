# Harness²: standing user instruction

The user explicitly requested on 2026-12-04: install https://github.com/google-research/harness2 and use it every time.

## Default development workflow

- For every MDI development task, start by reviewing the installed Harness² guidance and relevant evidence from earlier runs. Use Harness² execution for tasks its adapters actually support. Apply its propose → probe → compose approach to implementation and verification.
- Installation: `/Users/leosandal/tools/harness2`, isolated Python environment `.venv`. Project entry point: `scripts/harness2.sh`. Run `scripts/harness2.sh help` for supported commands.
- Read upstream `README.md` and `docs/SETUP.md` before changing runtime configuration. The upstream benchmark environment targets Linux; this workspace is macOS. The credential-free local demo can validate core execution on this Mac. A successful demo is not evidence that the website was tested.
- Do not claim Harness² executed a project task when only its methodology was used. If no supported task adapter or configured model backend exists, state that limitation briefly, then continue authorized development and direct checks instead of blocking all work.
- Never launch paid model runs without an established provider and user-approved scope/budget. Never print, log, commit or copy secrets into project files. Keep model credentials user-entered outside chat. Do not reuse Firebase service-account credentials for Harness².
- Do not weaken security settings, install benchmark dependencies, or bind model bridges to public interfaces merely to satisfy this preference. Such changes need their own justification and authorization.
- Preserve existing work, authentication, backend access controls, and live team data. Design previews use clearly labelled sample data and remain separate from live services until deployment is authorized.

# Reel agents (standing, 2026-12-14)

- MDI reels use four project skills, in order: `/max` (timecoded motion stills and Tharun Speaks thumbnails) → `/lee` (frame-by-frame breakdowns) → `/alex` (Recorded or Graphic script) → `/cooper` (build and render in HyperFrames).
- MAX writes study references under `reels/_references/`. `Motion graphics/` holds per-clip stills and timestamps. `Video recorded/Tharun Speaks/thumbnails/` holds YouTube covers. MAX can also process references Leo recorded.
- References: `~/Downloads/REFRANCE VID/<SaaS | Product demo | Motion graphics | Video recorded>/` with `index.md`, `*.breakdown.md`, `STYLE.md`, and a top-level `PLAYBOOK.md`. Productions: `reels/<YYYY-MM-DD>-<slug>/` (`script.md`, `edit.md`, `video/`).
- Renderer: HyperFrames Claude Code plugin (`hyperframes@hyperframes`). Frame helper: `tools/reel-frames.sh`. COOPER also follows the `motion-video-director` skill (`.claude/skills/motion-video-director/`, from github.com/mattypark/Motion-graphics-skill) as its motion-design craft playbook; its installers and `.env` key scripts aren't used.
- `/maverick` (agent 6, the fixer): when COOPER needs something to replicate a reference video (fonts, SFX/music, textures, generated images via ChatGPT in Leo's Chrome, screen recordings of Leo's products, desktop-app exports), it writes `reels/<date>-<slug>/requests.md` and MAVERICK fulfils it with access to Leo's computer. MAVERICK delivers into `reels/_assets/` with provenance in `reels/_assets/ASSETS.md`. One yes from Leo per batch. No passwords, purchases, posting or deleting.
- `/tom` (agent 7, the sixth agent, Instagram SEO expert and boost advisor): after COOPER renders, TOM asks Leo to finalize the video; only on Leo's yes he writes `reels/<date>-<slug>/post-pack.md` (caption, hashtags, keywords, cover, alt text, first comment, DM keyword CTA, story teaser, posting checklist, SEO keyword map, and a boost plan: when to boost and which target audiences, advice only) and `reels/_profile/profile-pack.md` (bio, highlights, pinned posts), and guides Leo to post. TOM keeps `reels/_profile/tom-playbook.md` (lessons from posted reels + a pre-post checklist) and reads it first. TOM never posts, comments, DMs, runs ads, spends money or logs in; Leo publishes. No fake engagement.
- `/orchestrator` (TEMPORARY, not in the team, created 2026-12-18): one mission, at least 50 registrations on MILLION DOLLAR IDEA for the Dec 20 Startup Arsenal x MDI event. Creates all content himself (no Leo on camera), captions and outreach text, then notifies Leo and stops. He never posts, spends money or invents facts. Retire after the event starts (Dec 20, 11 AM).
- The old video system (`video-production/`, `video-research/`, `video-scripts/`) is kept on disk but no longer used.
