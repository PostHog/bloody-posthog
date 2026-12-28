# Contributing

## Changing the SDK

- Check [PostHog/sdk-specs](https://github.com/PostHog/sdk-specs) for a spec of the behavior you change. Where one exists, it is the contract that all PostHog SDKs share.
- Everything public has a documentation comment. `blood map --sig --docs` shows its first sentence, which is what people and coding agents read first.
- After a change of the public API, run `scripts/api.sh` and commit `skills/posthog/references/api.txt`. CI fails when the file is not current, so the change shows in the pull request.
- Keep the README and `skills/posthog` in step with the code. `scripts/test-docs.sh` compiles every `blood` block in them.
- Describe the change for users in `CHANGELOG.md`, under `## Unreleased`. For a breaking change, say what to do to upgrade, and add a rule to `migrations/` when a rewrite can do it.
- Keep out of the public API what users do not need: `priv` is the default choice.

## Build and test

```sh
blood check && blood lint && blood test
scripts/test-package.sh # installs the SDK from a Git tag, as a user does
scripts/test-docs.sh # compiles the code in the README and in the skill
scripts/api.sh --check # fails when the public API is not the one in skills/posthog/references/api.txt
scripts/test-migration.sh # rewrites a program written for 0.6.3, which it installs from GitHub
```

`supervise` is tested with real processes that crash:

```sh
blood build supervised.main --release --symbols -o supervised
blood build posthog_supervise.main -o posthog-supervise
node scripts/test-supervise.mjs ./supervised ./posthog-supervise
```

The WebAssembly tests need Clang, `wasm-ld` and something to run in, listed in `scripts/test-web.mjs`:

```sh
blood build webcases --release --emit cdylib --target wasm32-unknown-unknown -o cases.wasm
node scripts/test-web.mjs cases.wasm worker "$(command -v google-chrome)" # or Firefox
node scripts/test-web.mjs cases.wasm cli node
```

`compliance` is the adapter for the [SDK test harness](https://github.com/PostHog/posthog-sdk-test-harness):

```sh
PORT=8080 blood run compliance.main
# in a checkout of posthog-sdk-test-harness
uv run posthog-test-harness run --adapter-url http://localhost:8080 --mock-url http://127.0.0.1:8081 --sdk-type server
```

## Release

Blood installs the SDK from the tag. The GitHub release has the notes from [CHANGELOG.md](CHANGELOG.md).

1. Pick the version. Raise the patch number for fixes and the minor number for features. While the version starts with `0`, a breaking change raises the minor number too.
2. Replace the old version everywhere it appears: `posthog/package.blood`, `native/package.blood`, `web/package.blood`, `LIB_VERSION` in `posthog/config.blood`, the READMEs and `skills/posthog`. `git grep -F 0.7.0` lists every place.
3. In `CHANGELOG.md`, rename `## Unreleased` to `## 0.7.0 - <date>`, and check that it describes every change for users.
4. Run `scripts/test-package.sh`. It fails when one of them does not match, and installs the SDK from a local tag. CI runs it too.
5. Commit, get the change on `main` and wait for CI to pass.
6. Tag that commit: `git tag v0.7.0 && git push origin v0.7.0`. Do this right after step 5, because the README on `main` already installs the new tag.
7. Publish the release: `scripts/changelog.sh 0.7.0 | gh release create v0.7.0 --verify-tag --title v0.7.0 --notes-file -`.

Never move a tag that was pushed. Fix a mistake in the next patch version.
