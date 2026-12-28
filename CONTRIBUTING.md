# Contributing

1. Run `pnpm install && pnpm dev`. The [README](README.md) covers what you need first.
2. Read [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md). Two rules matter most: every edit goes through `DocumentService.write`, and rules live in `packages/governance`, never in a client.
3. Add a test for what you change.
4. Run `pnpm verify` before you open a pull request.

The most useful contribution is trying a connector against a real vendor test account. [docs/ESP_CONTRACTS.md](docs/ESP_CONTRACTS.md) lists what is still unconfirmed. Never put real credentials or customer data in an issue, a test or a commit.

Describe other products' behavior in your own words. Do not copy their code, text or branding.
