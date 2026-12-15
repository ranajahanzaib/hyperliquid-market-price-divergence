.PHONY: setup estimate ingest ingest-starter ingest-candles api web dev test test-e2e build validate benchmark

setup:
	cd apps/web && pnpm install
	cd apps/api && GOCACHE=$${GOCACHE:-/tmp/basis-gocache} GOPATH=$${GOPATH:-/tmp/basis-gopath} go mod tidy
	CARGO_HOME=$${CARGO_HOME:-/tmp/basis-cargo} cargo fetch

estimate:
	CARGO_HOME=$${CARGO_HOME:-/tmp/basis-cargo} cargo run -p basis-observatory -- estimate

ingest:
	CARGO_HOME=$${CARGO_HOME:-/tmp/basis-cargo} cargo run --release -p basis-observatory -- ingest $(ARGS)

ingest-starter:
	CARGO_HOME=$${CARGO_HOME:-/tmp/basis-cargo} cargo run --release -p basis-observatory -- ingest-starter

ingest-candles:
	CARGO_HOME=$${CARGO_HOME:-/tmp/basis-cargo} cargo run --release -p basis-observatory -- ingest-starter --candles-only

api:
	cd apps/api && go run .

web:
	cd apps/web && pnpm dev

dev:
	@echo 'Run `make api` and `make web` in separate terminals.'

test:
	CARGO_HOME=$${CARGO_HOME:-/tmp/basis-cargo} cargo test --workspace
	cd apps/api && GOCACHE=$${GOCACHE:-/tmp/basis-gocache} GOPATH=$${GOPATH:-/tmp/basis-gopath} go test ./...
	cd apps/web && pnpm test && pnpm typecheck

test-e2e:
	cd apps/web && pnpm build && pnpm exec playwright install chromium && pnpm test:e2e

build:
	CARGO_HOME=$${CARGO_HOME:-/tmp/basis-cargo} cargo build --release -p basis-observatory
	cd apps/api && GOCACHE=$${GOCACHE:-/tmp/basis-gocache} GOPATH=$${GOPATH:-/tmp/basis-gopath} go build ./...
	cd apps/web && pnpm build

validate:
	CARGO_HOME=$${CARGO_HOME:-/tmp/basis-cargo} cargo run -p basis-observatory -- estimate
	cd apps/api && GOCACHE=$${GOCACHE:-/tmp/basis-gocache} GOPATH=$${GOPATH:-/tmp/basis-gopath} go vet ./...
	cd apps/web && pnpm typecheck

benchmark:
	CARGO_HOME=$${CARGO_HOME:-/tmp/basis-cargo} cargo run --manifest-path crates/benchmarks/Cargo.toml --release
