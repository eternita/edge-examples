# The Go origin. Built with the shop/ directory as its context (compose.yaml does that), so it
# can copy the templates, data and static files every origin language shares.
FROM --platform=$BUILDPLATFORM golang:1.27 AS build
WORKDIR /src
COPY origins/go/go.mod origins/go/go.sum ./
RUN --mount=type=cache,target=/go/pkg/mod go mod download
COPY origins/go/*.go ./
ARG TARGETOS TARGETARCH
RUN --mount=type=cache,target=/go/pkg/mod --mount=type=cache,target=/root/.cache/go-build \
    CGO_ENABLED=0 GOOS=$TARGETOS GOARCH=$TARGETARCH go build -trimpath -ldflags="-s -w" -o /out/origin .

# A static binary needs no libc and no shell: distroless, as its nonroot user.
FROM gcr.io/distroless/static-debian12:nonroot
COPY --from=build /out/origin /app/origin
COPY templates /app/templates
COPY data /app/data
COPY static /app/static
ENV SHOP_ROOT=/app PORT=8000
USER nonroot
EXPOSE 8000
# There is no shell or wget in the image: the binary does the GET itself.
HEALTHCHECK --interval=5s --timeout=3s --start-period=10s --retries=3 \
  CMD ["/app/origin", "healthcheck"]
ENTRYPOINT ["/app/origin"]
