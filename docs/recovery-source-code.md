# Source-code backup & recovery

What to do if GitHub access to this repository (or its sibling, `Reservia_Website`) were lost,
revoked, or the repository itself were deleted. This is about the **code**, not the data (that is
Admin -> Backup & Restore) and not the deployment **environment**
(that is [`recovery-environment-checklist.md`](recovery-environment-checklist.md)). No real
account names, tokens or URLs are reproduced here - names/roles only.

## 1. Where the source code actually lives today

| Repository | GitHub | What it is | Deploys to |
| --- | --- | --- | --- |
| `reservia_accounting_system` | `hashem03x/reservia_accounting_system` | This repo - `backend/` (Node/Express/Mongoose) + `frontend/` (React/TS/Vite, Mantine) - the ERP/CRM/Deal Engine/HR portal | Two separate Vercel projects, one per folder (see `recovery-environment-checklist.md`) |
| `reservia_website` | `hashem03x/reservia_website` (per `server/services/website/githubService.js`'s own example) | The public marketing site + CMS build client, a **separate sibling repository** | Its own Vercel project |

Every developer's local clone is itself an informal, complete mirror of full history (not just the
latest commit) - `git log` on any clone has everything GitHub has, as of that clone's last fetch.
That is the cheapest and most immediate recovery path if GitHub itself is the thing that is
unavailable: push any up-to-date local clone to a newly created empty repository.

**`Reservia_Website` has no backup/restore mechanism of its own, and this change does not add
one.** Its *content* (pages, blog posts) lives in the SAME MongoDB database the backend's Admin ->
Backup & Restore already covers, so that content is protected. Its *code* (the Vite build, the
CMS build client, any website-specific logic) is protected only by the same mechanisms on this
page - git history and whatever mirrors you set up. If the website repository ever needs its own
independent backup cadence (distinct from "someone's local clone exists somewhere"), that is a gap
to close separately - flagged here, not built.

## 2. Recommended independent mirror (checklist - requires an account owner, not just a developer)

A mirror means: a second remote that receives every push to `main` (and, ideally, every branch),
living outside GitHub, so a GitHub-side incident (account compromise, accidental deletion,
billing lockout) is not a single point of failure for the source code. Steps (whoever holds the
organization's/owner's credentials should do this - a developer token is not enough to set up
organization-level mirroring):

1. **Choose a second host.** Any of these work equally well as a pure mirror target: a private
   repository on GitLab, Bitbucket, or Azure DevOps; or a bare git repository on a private server/
   cloud storage bucket the organization already controls.
2. **Create an empty private repository there** for each of the two repositories
   (`reservia_accounting_system`, `reservia_website`).
3. **Add it as a second remote** in a trusted clone (`git remote add mirror <url>`), then
   `git push mirror --all && git push mirror --tags` once, to seed it.
4. **Automate the ongoing sync** - pick one:
   - A scheduled CI job (GitHub Actions, on a schedule or on every push to `main`) that runs
     `git push mirror --mirror` using a deploy key/token scoped only to the mirror repository.
   - GitHub's own built-in **repository mirroring** feature if available on the plan in use.
   - A simple cron job on any server the organization controls, running the same `git push
     --mirror` on a schedule, using a key that has push access to the mirror only (not to GitHub).
5. **Verify** the mirror periodically: `git log mirror/main` should match `git log origin/main`.
   A mirror nobody has checked in months is not a backup, it is an assumption.
6. **Document where the mirror lives** and who has access to it, somewhere the organization
   controls outside GitHub itself (so the pointer to the mirror does not disappear along with
   GitHub access).

This is a checklist, not an implementation - creating the actual second account/repository and
CI credentials needs an organization-owner decision and credentials this change does not have.

## 3. GitHub recovery procedure (if the repository itself is gone or inaccessible)

In rough order of how likely each is, and what to do:

1. **Lost personal access / collaborator access, repository intact.** The organization/repository
   owner re-invites the affected GitHub account under Settings -> Collaborators and teams. No code
   is at risk - this is an access problem, not a data-loss problem.
2. **Repository accidentally deleted.** GitHub retains deleted repositories for a limited recovery
   window (currently documented by GitHub as up to 90 days for most deletions) - the organization
   owner can restore it from the organization's deleted-repositories list within that window.
   After that window, or for an organization/account-level loss GitHub itself cannot reverse, fall
   back to step 3.
3. **No GitHub-side recovery available.** Recreate an empty repository (same name, same
   visibility) and push from whichever is most current:
   - The independent mirror from section 2, if one was kept - this is the whole point of having
     it, and is the only option that does not rely on a particular developer's machine.
   - The most recently updated developer clone, if no mirror exists - check `git log -1` across
     everyone's local clones and any CI runner's checkout, use the one with the newest commit on
     `main`.
   - A Vercel deployment's build source is NOT a usable fallback for this - Vercel stores a
     deployment artifact (the built output), not a restorable git history.
4. **Re-wire CI/CD and Deploy Hooks** after re-creating the repository: Vercel's Git integration
   (both backend and frontend projects, and the website's), GitHub Actions workflows if any exist,
   and `WEBSITE_GITHUB_TOKEN`/`WEBSITE_GITHUB_REPO` on the backend (Website > Code workspace) all
   reference the repository by owner/name and will need re-linking even though the code itself is
   recovered.

## 4. Branch & tag protection recommendations

Not currently enforced by anything in this repository - recommendations for the account/org owner
to configure in GitHub's own Settings -> Branches:

- **Protect `main`**: require a pull request before merging (no direct pushes, including by
  admins, if the team's workflow allows it); require at least one approving review; require status
  checks to pass if/when CI is added.
- **Require linear history or at least disallow force-pushes to `main`** - a force-push is the one
  git operation that can make even a healthy repository lose commits that were never mirrored
  anywhere else in time.
- **Tag releases that actually go to production** (e.g. `v2026-12-22-go-live`) and protect tags
  matching that pattern from deletion/overwrite (GitHub's tag protection rules) - this repository's
  own `docs/go-live-runbook-2026-11-final.md` and `docs/launch-runbook-2026-11.md` already
  reference specific commit hashes for exactly this reason (knowing precisely what shipped); a
  protected tag makes that reference durable even if those commits are later rebased off `main`'s
  history in some future cleanup.
- **Restrict who can delete the repository or transfer ownership** (organization owner only, not
  every collaborator) - this is the single action that most directly prevents the "repository
  gone" scenario in section 3 from being self-inflicted.
- **Require signed commits**, if the team is willing to adopt it, so a compromised collaborator
  token cannot silently rewrite authorship on history that is otherwise fine.

None of the above requires code changes in this repository - it is entirely GitHub organization/
repository configuration, done by whoever holds owner-level access.
