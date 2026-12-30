# Agent instructions

- Read and follow [CONTRIBUTING.md](./CONTRIBUTING.md) before changing the SDK. It has the commands to build and test, and the steps of a release.
- Before you finish, run `blood check && blood lint && blood test`, then `scripts/test-package.sh`, `scripts/test-docs.sh` and `scripts/api.sh --check`. After a change of `posthog/skill/migrations/`, also `scripts/test-migration.sh`.
- Before implementing or reviewing SDK behavior, check [PostHog/sdk-specs](https://github.com/PostHog/sdk-specs) for a spec that covers it.
- A change of the public API, of a default or of what is sent to PostHog needs a person's review. Say so in the pull request, and show the diff of `posthog/skill/references/api.txt`.
- To use the SDK in a program, read [posthog/skill/SKILL.md](./posthog/skill/SKILL.md) instead. This file is for work on the SDK itself.
- Change the version with `scripts/release.sh` alone. In a text that is not for users, write `X.Y.Z`.
- Never move a tag that was pushed, and do not tag or publish a release unless you are asked to.
