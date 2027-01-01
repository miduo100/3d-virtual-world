# Build your own 3D world with AI

English · [简体中文](./README_CN.md)

> “Put a bench near the garden gate, facing the pond. Leave two meters for people to walk past. Show me a draft first.”

**Genesis is a 3D virtual world system you can run on your own computer or server.** You get a world you can walk through in a browser, characters, multiplayer interaction, and a scene editor. Arrange things yourself or ask your AI to inspect the scene, find models, and try a layout. Walk through the result and decide what to change.

![Tea garden layout preview](./images/garden.jpg)

This is the **AI building edition of [Genesis](https://github.com/miduo100/3d-virtual-world)**. If you already manage a Genesis world, you can try the prompts below. The tea garden previews were rendered separately from a proposed layout of 50 objects. Supply your own models to build a similar scene.

## Connect your AI

For a fresh install from this repository, use Node.js 22 and PostgreSQL 17 or later. Run `npm ci --omit=dev` and `npm start` in a clean checkout without an `.env` file. Restrict access to the local machine during setup. Open `http://localhost:3002/install`, select a new, empty database, and follow the wizard to configure your administrator account and site. Restart the server and open `/world` and `/admin.html`.

This edition excludes production settings, database exports, uploaded models, character animations, and user media. If seed records reference missing assets, import your own assets and update the references in the admin console. For browser health checks on uploaded projects, install all dependencies with `npm ci` and run `npx playwright install chromium`.

Use an AI client that supports MCP, the protocol Genesis uses to give your AI access to world tools. **Pick the row that matches your version of the admin console.**

| Panel you see | How to connect |
| --- | --- |
| Newer versions · MCP center | Check the site address. Under **Customize access and duration**, select only **World building and motion**. Choose **Copy for AI** and give the one-time pairing instructions to a trusted local AI client. This uses `/mcp/admin`. |
| Earlier versions · MCP 搭建 | Follow the [builder connection guide in Chinese](https://github.com/miduo100/3d-virtual-world/blob/master/docs/MCP能做什么.md) to configure `/mcp/build` on your site. Local mode requires no token. In server mode, an administrator must enable building and issue a token. |

For a first look, choose **Allow read-only access** in the newer panel. Authorize editing when you are ready to draft. Store long-lived tokens in your client settings. The visitor endpoint `/mcp` has no building tools.

## Start with one bench

| Leave room to walk through the gate | Think about the view from the bench |
| --- | --- |
| ![The garden entrance](./images/gate.jpg) | ![A view of the pond](./images/pond.jpg) |

### 1. See what you already have

Send this to your connected AI. Read-only access is enough for this step.

> Confirm the world name, site address, and your permissions. Inspect existing objects and search the local asset library for a bench. List matching model names and IDs. Suggest one spot and describe what is nearby. If you lack a model or enough information to pick a spot, tell me what is missing. Do not download anything, create a draft, or change the world.

If the library has no bench, import a model you have permission to use or substitute an object you already have. Any familiar patch of open ground will work.

### 2. Try a placement in a draft

> Use the bench and spot you found. If there are several choices, ask me to pick one first. Start a new scene draft and place just one bench facing the view. Aim for two meters of clear walking space. Preview the draft and report its ID, the position, the direction the bench faces, and anything it might obstruct. Do not change the terrain, import assets, or publish.

When the placement looks right, say “Publish only the draft we just reviewed. Read back the new bench’s ID and coordinates.” Walk along the path in `/world` and see whether the back of the bench gets in your way.

### 3. Make one small adjustment

> Find the bench we just published. Check its ID and position. In a new draft, move only that bench half a meter away from the center of the path. Keep its orientation. If you cannot locate the path, ask me first. Show me the old and new coordinates and wait for my approval before publishing.

Scene drafts cover the placement and movement in this example. Asset imports and terrain changes can take effect independently and survive a draft rollback. [More building prompts in Chinese](https://github.com/miduo100/3d-virtual-world/blob/master/docs/MCP使用提示词.md)

## License

Genesis is free for personal use on your own machine without outside access or federation. A subscription is required for sharing access by IP address or domain, connecting to other worlds, commercial use, or selling modified versions. See the [Genesis license](https://github.com/miduo100/3d-virtual-world/blob/master/LICENSE).
