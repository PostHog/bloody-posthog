# Contributing

## Changing the SDK

- Check [PostHog/sdk-specs](https://github.com/PostHog/sdk-specs) for a spec of the behavior you change. Where one exists, it is the contract that all PostHog SDKs share.
- Everything public has a documentation comment. `blood map --sig --docs` shows its first sentence, which is what people and coding agents read first.
- After a change of the public API, run `scripts/api.sh` and commit `posthog/skill/references/api.txt`. CI fails when the file is not current, so the change shows in the pull request.
- Keep the README and `posthog/skill` in step with the code. `scripts/test-docs.sh` compiles every `blood` block in them.
- Describe the change for users in `CHANGELOG.md`, under `## Unreleased`. For a breaking change, say what to do to upgrade, and add a rule to `posthog/skill/migrations/to-X.Y.Z.rules`, named after the version that will have the change, when a rewrite can do it, and a row to `posthog/skill/references/upgrading.md`. The rule files are in the skill, and not `.blood` files, so that an installed package has them and does not compile them. `scripts/test-migration.sh` tries each file on a program of the version before.
- Keep out of the public API what users do not need: `priv` is the default choice.

## Build and test

```sh
blood check && blood lint && blood test
scripts/test-package.sh # installs the SDK from a Git tag, as a user does
scripts/test-docs.sh # compiles the code in the README and in the skill
scripts/api.sh --check # fails when the public API, or what the JavaScript loaders document, is not in posthog/skill/references/api.txt
scripts/examples.sh --check # fails when the examples in the skill are not those of skill-examples
scripts/example-coverage.sh # fails when the demo in example leaves out something public
scripts/test-migration.sh # rewrites a program written for 0.6.3, which it installs from GitHub
```

`supervise` is tested with real processes that crash:

```sh
blood build supervised.main --release --symbols -o supervised
blood build posthog_supervise.main -o posthog-supervise
node scripts/test-supervise.mjs ./supervised ./posthog-supervise
# on Linux with systemd and sudo, add --oom to run out of memory too
```

The WebAssembly tests need Clang, `wasm-ld` and something to run in, listed in `scripts/test-web.mjs`:

```sh
blood build webcases --release --emit cdylib --target wasm32-unknown-unknown -o cases.wasm
node scripts/test-web.mjs cases.wasm worker "$(command -v google-chrome)" # or Firefox
node scripts/test-web.mjs cases.wasm cli node
blood build webcases --release --emit cdylib --target wasm32-wasip1 -o cases-wasi.wasm
node scripts/test-web.mjs cases-wasi.wasm wasi node # Node 24 or later
```

`compliance` is the adapter for the [SDK test harness](https://github.com/PostHog/posthog-sdk-test-harness):

```sh
PORT=8080 blood run compliance.main
# in a checkout of posthog-sdk-test-harness
uv run posthog-test-harness run --adapter-url http://localhost:8080 --mock-url http://127.0.0.1:8081 --sdk-type server
```

The same adapter speaks the harness's second protocol, which runs the acceptance cases of [sdk-specs](https://github.com/PostHog/sdk-specs): identify, alias, group identify, captured exceptions, and flags that are evaluated once and read many times. With checkouts of both repositories:

```sh
scripts/test-acceptance.sh ../posthog-sdk-test-harness ../sdk-specs
```

It compares the cases that do not pass with `compliance/acceptance-expected.txt`, which says for each why. Take a case out of that file when it passes, and add one only with its reason. CI runs the commits of both repositories that `.github/workflows/ci.yml` names.

Make sure that nothing else listens on the adapter's port. An adapter that an earlier run left behind answers in place of the new one.

## Release

Blood installs the SDK from the tag. The GitHub release has the notes from [CHANGELOG.md](CHANGELOG.md).

1. Pick the version. Raise the patch number for fixes and the minor number for features. While the version starts with `0`, a breaking change raises the minor number too.
2. Run `scripts/release.sh X.Y.Z`. It sets the version in the four `package.blood`, in `LIB_VERSION`, and in the READMEs and the skill, where users copy the tag from. It also renames `## Unreleased` in `CHANGELOG.md` to `## X.Y.Z - <date>`.
3. Check that `CHANGELOG.md` describes every change for users.
4. Run `scripts/test-package.sh`. It fails when one place has another version, and installs the SDK from a local tag. CI runs it too.
5. Commit, get the change on `main` and wait for CI to pass.
6. Tag that commit: `git tag vX.Y.Z && git push origin vX.Y.Z`. Do this right after step 5, because the README on `main` already installs the new tag.
7. Publish the release: `scripts/changelog.sh X.Y.Z | gh release create vX.Y.Z --verify-tag --title vX.Y.Z --notes-file -`.

A text that is not for users, such as this file, says `X.Y.Z` instead of a version, so that a release does not have to change it.

Never move a tag that was pushed. Fix a mistake in the next patch version.
