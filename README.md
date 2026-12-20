<p align="center">
  <img src="docs/images/voxel-studio.png" width="108" height="108" alt="Voxel Studio">
</p>

<h1 align="center">Voxel Helper Kit</h1>

<p align="center"><strong>Create voxel models with AI, refine them in 3D, and export to Unity, Roblox, or GLB.</strong></p>

<p align="center">
  <a href="#ai-agents">AI agents &amp; MCP</a> &nbsp; · &nbsp;
  <a href="#voxel-studio">Voxel Studio</a> &nbsp; · &nbsp;
  <a href="#export">Export</a> &nbsp; · &nbsp;
  <a href="docs/guide.ru.md">Руководство на русском</a>
</p>

<p align="center">
  <a href="https://github.com/kxtfn/voxel-helper-kit/releases/tag/v1.1.0"><img alt="Release v1.1.0" src="https://img.shields.io/badge/release-v1.1.0-087F79?labelColor=263444"></a>
  <img alt="Studio for Windows x64" src="https://img.shields.io/badge/Studio-Windows%20x64-146EC0?labelColor=263444">
  <a href="https://nodejs.org/"><img alt="CLI requires Node.js 20+" src="https://img.shields.io/badge/CLI-Node.js%2020%2B-38754A?labelColor=263444"></a>
  <a href="LICENSE"><img alt="MIT license" src="https://img.shields.io/badge/license-MIT-7153AC?labelColor=263444"></a>
</p>

<p align="center">
  <a href="https://github.com/kxtfn/voxel-helper-kit/releases/download/v1.1.0/VoxelStudio-Setup-1.1.0-x64.exe"><img width="228" alt="Download Windows installer" src="docs/images/download-installer.svg"></a>
  <a href="https://github.com/kxtfn/voxel-helper-kit/releases/download/v1.1.0/VoxelStudio-Portable-1.1.0-x64.zip"><img width="228" alt="Download Portable app" src="docs/images/download-portable.svg"></a>
  <a href="https://github.com/kxtfn/voxel-helper-kit/releases/download/v1.1.0/VoxelHelper-Agents-1.1.0.zip"><img width="228" alt="Download AI agents &amp; CLI" src="docs/images/download-agents.svg"></a>
</p>

<p align="center"><img src="docs/images/studio-orbit.png" width="900" alt="Orbit view and part editor in Voxel Studio"></p>

## AI agents

**Voxel Helper MCP** gives your agent nine local tools to browse the catalog, create and edit BBT drafts, check geometry, preview models as PNGs, and export files. No GUI required.

1. [Download the source with MCP](https://github.com/kxtfn/voxel-helper-kit/archive/refs/heads/main.zip), extract it, and install [Node.js 20+](https://nodejs.org/) if needed. The v1.1.0 downloads above predate MCP.
2. **Codex on Windows** — run `Connect-Codex.cmd` from the extracted folder. Start a new session and check `/mcp`.
3. **Other MCP clients** — use the `VoxelHelper` entry in [`.mcp.json`](.mcp.json) or run `node tools/voxel_mcp.mjs` over stdio from the project root.

> Use VoxelHelper to create a red and white lighthouse draft. Check the geometry, show me four views, then export a GLB and tell me where you saved it.

[Setup and all nine tools (Russian)](docs/mcp.md) · For shell-only agents, extract **AI agents & CLI** and open the folder containing [SKILL.md](SKILL.md).

## Voxel Studio

Run the installer or extract the portable archive and open `Start-Studio.cmd`. Both versions include Node.js.

- Drag to orbit, scroll to zoom, and press `Ctrl+0` to reset the view.
- Click a part to move, resize, or recolor it. Press `Ctrl+Z` to undo.
- Adjust roughness, transparency, and glow in the material editor.
- Press `Space` in the animation tab to pause or resume playback.

## Export

| Target | Output |
| --- | --- |
| 3D viewers and editors | `.glb` with textures and available animations |
| Unity | `.vhkscene` for the [Unity importer](unity/README.md) |
| Roblox Studio | `.rbxmx` model |
