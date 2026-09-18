FROM rust:1-alpine@sha256:a10e64dd139b7387337c7fbe8aca31b959b57b2fd4c8ae20a02cf1d6ea424dce AS supervisor-build
RUN apk add --no-cache musl-dev
WORKDIR /build
COPY apps/runner/supervisor/Cargo.toml apps/runner/supervisor/Cargo.lock ./
COPY apps/runner/supervisor/src ./src
RUN cargo build --locked --release

FROM node:24-alpine@sha256:e67514e5d0f6c46656005e1b693b2ec9d52e80b641307de684d4a015ba7a4eaf
RUN apk add --no-cache git && npm install --global pnpm@10.33.2 && mkdir /workspace /inputs && printf 'command-supervisor-v1\n' > /usr/local/share/concord-supervisor-isolation
COPY --from=supervisor-build /build/target/release/concord-supervisor /usr/local/bin/concord-supervisor
LABEL concord.supervisor=command-supervisor-v1
LABEL concord.attestation=command-attestation-v2
USER 1000:1000
ENTRYPOINT ["/usr/local/bin/concord-supervisor"]
CMD ["serve"]
