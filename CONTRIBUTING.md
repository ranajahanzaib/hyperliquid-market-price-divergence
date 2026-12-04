# Contributing

Contributions to Basis Observatory are welcome. Changes to market matching,
time alignment, volume calculations, or event detection should include the
methodology and validation evidence needed to review their effect on results.

## Development setup

Install Rust and Cargo, Go, Node.js, and pnpm. Then install the project
dependencies:

```sh
make setup
```

The starter can download about 3.3 GB of compressed candle and fill partitions.
Review the estimate before running `make ingest-starter`. For candle-only work,
`make ingest-candles` downloads the smaller candle subset. Generated data stays
local and is excluded from Git.

## Checks

Run the relevant checks before opening a pull request:

```sh
make test
make build
make validate
```

Include tests for analytical changes and explain any limitations that affect
the conclusions. Do not commit credentials, raw market data, or generated
warehouse files.

## Pull requests

Use the pull request template to summarize the change, its motivation, and the
checks performed. Update the documentation when behavior, calculations, data
requirements, or configuration changes. Open issues and feature requests with
the repository's templates.
