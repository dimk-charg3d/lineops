# Ядро LineOps на Go: статический бинарник в пустом образе, без root.
#   docker build -t lineops-engine-go engine-go
#   docker run --rm -p 127.0.0.1:8092:8092 lineops-engine-go
FROM golang:1.26-alpine AS build
WORKDIR /src
COPY go.mod go.sum ./
RUN go mod download
COPY . .
ARG VERSION=dev
RUN CGO_ENABLED=0 go build -trimpath -ldflags "-s -w -X github.com/dimk-charg3d/lineops/engine-go/pkg/server.Version=${VERSION}" \
    -o /out/lineops-engine ./cmd/lineops-engine

FROM scratch
COPY --from=build /out/lineops-engine /lineops-engine
USER 65534:65534
EXPOSE 8092
ENTRYPOINT ["/lineops-engine", "-addr", "0.0.0.0:8092"]
