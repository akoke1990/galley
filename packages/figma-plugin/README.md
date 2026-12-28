# Galley for Figma

Insert approved modules, design within their rules, and send the result to Galley as a new draft.

## Load it in Figma

1. Start Galley so the API is on `http://localhost:4710`.
2. Run `pnpm --filter @galley/figma-plugin build`. For another server, set the address first: `GALLEY_API=https://galley.example.com pnpm --filter @galley/figma-plugin build`.
3. In the Figma **desktop** app, open a design file and choose **Plugins > Development > Import plugin from manifest**.
4. Pick `packages/figma-plugin/dist/manifest.json`, then run **Galley** from **Plugins > Development**.
5. Select **Connect**, open the link and confirm the code.

Publishing to your organization needs a plugin ID from Figma. Put it in `manifest.json` as `id`. Changing the ID later signs people out and detaches modules already on the canvas.

## What travels back

| Sent to the draft | Stays in Galley |
|---|---|
| Copy, links, bold, italic, text color, one size per text | Font family, line height, module backgrounds |
| Button label, link, color, text size, corner radius | Links your email platform fills in, such as unsubscribe |
| Replaced pictures, their size and description | Rules, tracking values, audience versions |
| Table cells, custom block text values, module order | Layers added in Figma, which are dropped |

Locked elements are locked on the canvas. If someone unlocks and edits one, the edit isn't exported and the original comes back.

Every export makes a new draft. The plugin shows quick rule checks, but Galley's server has the final say.

## API requirements

The plugin's window has the origin `null`, so the API must allow that origin for bearer-token requests, without cookies. It uses `/oauth/register`, `/oauth/device`, `/oauth/token`, `/v1/libraries`, `/v1/images`, `/v1/figma/*` and `GET /assets/:id` for `asset:<id>` pictures. In declined items, `modules.<n>` must be the module's `order` so the plugin can select the right layer.
