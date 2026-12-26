# Deployment

The frontend in this repo is deployed to S3 by the `s3-deploy` job in [`.github/workflows/ci.yml`](../.github/workflows/ci.yml). It uses the [s3-deploy-action](https://github.com/concord-consortium/s3-deploy-action), which uploads the built `dist/` contents to `s3://models-resources/davai-plugin/` (under a `branch/` or `version/` subfolder depending on the trigger).

Releases — promoting a built version's `index-top.html` to top-level `index.html` — are handled by the `release` workflow in [`.github/workflows/release.yml`](../.github/workflows/release.yml), triggered manually via **Actions → Release → Run workflow** with a git tag.

## The frontend's backend

The client talks to the LLM backend in [`/backend`](../backend), which runs on AWS Bedrock AgentCore. Which stack and endpoint a build uses is fixed **at build time** from its deploy path (`src/utils/agentcore-config.ts`): **version tags** (production releases) use the production stack's `production` endpoint, **`main`** uses the production stack's `DEFAULT` endpoint, and **every other branch** uses the staging stack. See [Environments and the LLM backend](../README.md#environments-and-the-llm-backend) for the developer-facing view.

## Backend deployment

The backend is **not deployed by CI**; only the frontend is. It is deployed **manually** from a developer's machine to one of two CloudFormation stacks:

| Environment | Stack | Account |
|---|---|---|
| Production | `davai-agentcore-production` | main (612297603577) |
| Staging | `davai-agentcore-staging` | QA (816253370536) |

[infra/README.md](../infra/README.md) has the commands for building an image, deploying it, checking what each endpoint runs and promoting a version. [infra/DEPLOYED.md](../infra/DEPLOYED.md) records each stack's fixed details.

## Promoting a change to production

Frontend and backend promote through **separate** paths, and there is no atomic frontend+backend release. Because a **tagged release** uses the production stack's `production` endpoint, promote the backend first:

1. **Backend first.** Run `./infra/status.sh production`. If the `DEFAULT` endpoint's image isn't built from the commit being released (image tags end in the commit's short SHA) and the backend has changed since, build and deploy a new image with `./infra/deploy.sh production <image-uri>`. Test it on `DEFAULT`, which the `branch/main/` preview uses, and with `node scripts/agentcore-cognito-smoke.mjs --stack davai-agentcore-production`.
2. **Promote.** Run `./infra/promote.sh <runtime-version>` with the version `DEFAULT` is serving, then check it with `node scripts/agentcore-cognito-smoke.mjs --stack davai-agentcore-production --qualifier production`. (Merging to `main` does **nothing** to any backend.)
3. **Then tag & release the frontend.** Push a version tag (`vX.Y.Z`) and wait for its CI build, which publishes to `version/vX.Y.Z/`. Run the manual **Release** workflow (above) to promote that build to the production `index.html`.
4. **Add a GitHub release entry.** Create a release for the tag on the repo's [Releases page](https://github.com/concord-consortium/davai-plugin/releases), or with `gh release create vX.Y.Z --verify-tag --title "Version X.Y.Z - Released <Month D, YYYY>" --notes-file <file>`. Follow the earlier entries: a `### ✨ Features & Improvements:` section and a `### 🐞 Bug Fixes:` section (plus `### 🛠 Maintenance:` when needed), one line per change as `*DAVAI-NNN:* <Jira summary>`, or the pull request number when there is no Jira issue.
5. **Why this order.** The released frontend uses the `production` endpoint immediately. If you tag before promoting, the new frontend talks to an older backend. Keep backend changes backward-compatible with the released frontend, since promoting changes the backend under it.

## Rolling back

- **Frontend:** run the Release workflow with an earlier tag, no earlier than `v0.8.0`. That is the first release that runs on AgentCore.
- **`v0.7.3` and earlier** can't be rolled back to. They call the SAM server, which was deleted in December 2026. Fix forward with a new release instead.
- **Rolling the frontend back past the release that added description templates** also needs the backend rolled back. Older plugin versions can't answer the backend's dataset summary request, so dataset descriptions fail.
- **Backend:** run `./infra/promote.sh` with the previous runtime version.

## AWS Access

The GitHub Actions in this project are allowed to update files in S3 using OIDC. An IAM role has been created in AWS with a trust policy that allows GitHub Actions in this specific repository to assume the role. The role has a `RepoName` tag and a managed policy that uses this tag to give the role's users permission to update files in `models-resources/davai-plugin`.

For one-time setup details (creating the IAM role, OIDC provider, shared policy), see the canonical setup doc in [starter-projects/doc/deploy-setup.md](https://github.com/concord-consortium/starter-projects/blob/main/doc/deploy-setup.md).
