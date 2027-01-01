# Bloody Mary Bar

A demo of everything in the SDK. Guests order drinks on a web page, a server takes the order, a kitchen makes the drink, and the staff has a command line. The page says what each click sent.

| Folder | What it is | What it shows |
| --- | --- | --- |
| [`server`](server) | the page's API, with `posthog.native.Live` | people, groups, flags, errors with stack traces, crash reports, `Redact`, `BeforeSend`, `Reporter` |
| [`kitchen`](kitchen) | a second service, with `posthog.Live` under `posthog-supervise` | traces across services, `otel`, spans with times of their own, forked tasks, printed lines as logs |
| [`barkeep`](barkeep) | a command line for one person | `supervise_with_context`, `CrashSteps`, flags kept with `detach`, client settings |
| [`page`](page) | a WebAssembly module next to `posthog-js` | a kept client, `posthog.web.Page`, consent, crash reports of the loader, a Web Worker |
| [`bar`](bar) | what they share | the config of all clients |

## Run it

It runs on macOS and Linux. It needs Blood, and for the page a `wasm-ld` at least as new as your Clang: `brew install lld` on macOS, `apt install clang lld` on Debian. From the root of the repository:

```sh
POSTHOG_PROJECT_TOKEN=phc_... example/bar.sh
```

Set `POSTHOG_HOST=https://eu.i.posthog.com` too for a project in the EU. Open http://127.0.0.1:8080 in a browser with [JSPI](https://github.com/WebAssembly/js-promise-integration), such as Chrome or Brave. **Turn off Shields or the ad blocker for the page**, or nothing that it sends arrives.

The staff's commands, once the bar was built:

```sh
export POSTHOG_PROJECT_TOKEN=phc_...
example/build/barkeep stamp <guest>  # the page says the guest's id after you sign in
example/build/barkeep close          # a failure that nothing catches
example/build/barkeep drop           # a crash, with the steps that led to it
```

### Linux, in a container

[`Dockerfile`](Dockerfile) builds the bar for arm64 and x86-64, also on a Mac with Docker or OrbStack:

```sh
docker build -f example/Dockerfile -t bar .
docker run --rm --name bar -p 127.0.0.1:8080:8080 --memory 512m -e POSTHOG_PROJECT_TOKEN=phc_... bar
docker exec bar example/build/barkeep drop
```

- For Alpine, with musl, add `--target alpine --build-arg LIBC=musl` to the build.
- An x86-64 image on an Apple silicon Mac works, but the crash reports of the kitchen have no files and lines there: Rosetta hides from `posthog-supervise` where the program was loaded.
- The memory limit is for the button that fills the memory. Without one the server refuses, because it would take the whole computer along.

## Flags

The demo works without them. To see them, create in your project:

- `demo-checkout`, on or off.
- `demo-layout`, with the variants `control` and `blue`, and the payloads `{"columns": 1}` and `{"columns": 2}`.

## Find it in PostHog

Every event, log record and span of a run has the same `run_id`, which is `BAR_RUN_ID` or the time of the start. The crash reports of the kitchen and of the page do not: `posthog-supervise` and the loader send them, and know only the program or the person.

## Files and lines in stack traces

Upload the symbols of what you built, before you open the bar. Building again without a change gives the same programs, so the symbols still fit.

```sh
example/bar.sh build
hog error-tracking upload example/build/*.dSYM --include-source --release-name bloody-mary-bar --release-version 1.0.0 # macOS
hog error-tracking upload example/build/{server,kitchen,barkeep} --include-source --release-name bloody-mary-bar --release-version 1.0.0 # Linux
```

For the programs of a container, take them out of the build. `SOURCE` makes the paths in the symbols those of your checkout, where `hog` looks for the source files. Give the image the same arguments, or its programs are others:

```sh
docker build -f example/Dockerfile --build-arg SOURCE="$PWD" -t bar .
docker build -f example/Dockerfile --build-arg SOURCE="$PWD" --target programs --output example/build/linux .
hog error-tracking upload example/build/linux/{server,kitchen,barkeep} --include-source --release-name bloody-mary-bar --release-version 1.0.0
```

`hog` warns about the files of Blood's standard library and packages, which are not in the checkout. Leave out `--include-source` to keep your source code to yourself: files and lines work without it.
