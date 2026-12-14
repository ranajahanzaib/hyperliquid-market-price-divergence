FROM golang:alpine AS build
WORKDIR /src
COPY apps/api/go.mod apps/api/go.sum ./
RUN go mod download
COPY apps/api/ ./
RUN CGO_ENABLED=0 go build -trimpath -ldflags="-s -w" -o /out/basis-api .

FROM alpine:latest
RUN addgroup -S app && adduser -S app -G app
RUN mkdir -p /state && chown app:app /state
WORKDIR /app
COPY --from=build /out/basis-api /app/basis-api
USER app
EXPOSE 8080
ENTRYPOINT ["/app/basis-api"]
