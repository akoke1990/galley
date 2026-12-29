# Contributing

1. Run `pnpm install && pnpm dev`. The [README](README.md) covers what you need first.
2. Read [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md). Two rules matter most: every edit goes through `DocumentService.write`, and rules live in `packages/governance`, never in a client.
3. Add a test for what you change.
4. Run `pnpm verify` before you open a pull request.

The most useful contribution is trying a connector against a real vendor test account. [docs/ESP_CONTRACTS.md](docs/ESP_CONTRACTS.md) lists what is still unconfirmed. Never put real credentials or customer data in an issue, a test or a commit.

Describe other products' behavior in your own words. Do not copy their code, text or branding.

## Changing the guide

The pages in `docs/guide` are also the app's **Help**. Write for people who use Galley, not people who build it. Put button names in **bold** exactly as they appear on screen: a test fails if a name, link or picture doesn't exist.

When a screen changes, take the pictures again from a practice copy with fresh demo data:

```sh
GUIDE_URL=http://localhost:4700 pnpm --filter @galley/e2e guide:pictures
```

It creates a campaign as it goes.
