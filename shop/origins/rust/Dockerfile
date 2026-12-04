# syntax=docker/dockerfile:1
# The Rust origin. Built with the shop/ directory as its context (compose.yaml does that), so it
# can copy the templates, data and static files every origin language shares.
#
# cargo-chef compiles the dependencies from Cargo.toml and Cargo.lock alone, so that layer stays
# cached until they change and an edit to src/ rebuilds only this crate. The cache mount keeps the
# downloaded crates across builds. The builder is Debian 12, like the runtime image, so the binary
# links against the glibc it will find there.
FROM lukemathwalker/cargo-chef:0.1.78-rust-1.100-slim-bookworm AS chef
WORKDIR /build

FROM chef AS planner
COPY origins/rust/Cargo.toml origins/rust/Cargo.lock ./
COPY origins/rust/src ./src
RUN cargo chef prepare --recipe-path recipe.json

FROM chef AS builder
COPY --from=planner /build/recipe.json recipe.json
RUN --mount=type=cache,target=/usr/local/cargo/registry \
    cargo chef cook --release --locked --recipe-path recipe.json
COPY origins/rust/Cargo.toml origins/rust/Cargo.lock ./
COPY origins/rust/src ./src
RUN --mount=type=cache,target=/usr/local/cargo/registry \
    cargo build --release --locked --bin edge-supply-origin

# No shell, no package manager, no wget: the binary is its own health check.
FROM gcr.io/distroless/cc-debian12:nonroot
WORKDIR /app
COPY --from=builder /build/target/release/edge-supply-origin /app/edge-supply-origin
COPY templates /app/templates
COPY data /app/data
COPY static /app/static
ENV SHOP_ROOT=/app PORT=8000
USER nonroot
EXPOSE 8000
HEALTHCHECK --interval=5s --timeout=3s --start-period=10s --retries=3 \
  CMD ["/app/edge-supply-origin", "healthcheck"]
ENTRYPOINT ["/app/edge-supply-origin"]
