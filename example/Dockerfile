# The Bloody Mary Bar on Linux, for arm64 and x86-64. From the root of the repository:
#
#     docker build -f example/Dockerfile -t bar .                                   # Debian, glibc
#     docker build -f example/Dockerfile -t bar --target alpine --build-arg LIBC=musl .
#     docker run --rm -p 127.0.0.1:8080:8080 --memory 512m -e POSTHOG_PROJECT_TOKEN bar
FROM debian:trixie-slim AS build
ARG TARGETARCH LIBC=gnu BLOOD_VERSION=0.0.30
# The folder is in the debug symbols. `hog` finds the sources when it is that of the checkout.
ARG SOURCE=/src
RUN apt-get update -qq && apt-get install -y -qq --no-install-recommends ca-certificates clang curl git lld musl-tools
RUN set -eu; \
    case "$TARGETARCH" in \
      arm64) host=linux-arm64 sha=db755c912a1de54152ba1cb7bebcc0cf7266356416df4f29e650df3bae96a387 ;; \
      amd64) host=linux-x86_64 sha=634709a5df3dcea0b6922ad6d48c426cfe92987f1457c4a13e678ab4915cf1ab ;; \
      *) echo "no Blood for $TARGETARCH" >&2; exit 1 ;; \
    esac; \
    curl -fsSL --retry 5 -o /tmp/blood.tar.gz "https://github.com/anomalyco/blood/releases/download/v$BLOOD_VERSION/blood-$BLOOD_VERSION-$host.tar.gz"; \
    echo "$sha  /tmp/blood.tar.gz" | sha256sum -c -; \
    mkdir /opt/blood; tar -xzf /tmp/blood.tar.gz -C /opt/blood; rm /tmp/blood.tar.gz
ENV PATH=/opt/blood:$PATH
WORKDIR $SOURCE
COPY . .
RUN set -eu; \
    if [ "$LIBC" = musl ]; then BAR_TARGET="$(uname -m)-unknown-linux-musl"; export BAR_TARGET; fi; \
    example/bar.sh build; \
    mkdir /out; cp -r example/build example/page/dist example/bar.sh /out

# The programs with their symbols, to upload them: see the README.
FROM scratch AS programs
COPY --from=build /out/build /

FROM alpine:3.23 AS alpine
RUN apk add --no-cache bash ca-certificates
WORKDIR /bar
COPY --from=build /out/bar.sh example/
COPY --from=build /out/build example/build
COPY --from=build /out/dist example/page/dist
ENV BAR_ANY_ADDRESS=1
EXPOSE 8080
CMD ["example/bar.sh", "run"]

FROM debian:trixie-slim
RUN apt-get update -qq && apt-get install -y -qq --no-install-recommends ca-certificates && rm -rf /var/lib/apt/lists/*
WORKDIR /bar
COPY --from=build /out/bar.sh example/
COPY --from=build /out/build example/build
COPY --from=build /out/dist example/page/dist
ENV BAR_ANY_ADDRESS=1
EXPOSE 8080
CMD ["example/bar.sh", "run"]
