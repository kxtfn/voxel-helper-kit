# Voxel Helper Kit

Create voxel models with an AI agent or edit them in Voxel Studio, a native Windows app. Export to GLB, Unity, or Roblox.

![Voxel Studio showing a voxel model in the 3D viewport with the part editor open](docs/images/studio-orbit.png)

## Download

| Package | Get started |
| --- | --- |
| [Windows installer](https://github.com/kxtfn/voxel-helper-kit/releases/download/v1.1.0/VoxelStudio-Setup-1.1.0-x64.exe) | Run setup on Windows x64. |
| [Portable app](https://github.com/kxtfn/voxel-helper-kit/releases/download/v1.1.0/VoxelStudio-Portable-1.1.0-x64.zip) | Extract and run `Start-Studio.cmd` on Windows x64. |
| [AI agents & CLI](https://github.com/kxtfn/voxel-helper-kit/releases/download/v1.1.0/VoxelHelper-Agents-1.1.0.zip) | Extract and open the folder in your agent. Requires [Node.js 20+](https://nodejs.org/). |

Both Windows packages include Node.js. The AI toolkit works without Voxel Studio.

## Create with an AI agent

Open the extracted kit in an agent that can run local commands. Try this prompt:

> Read SKILL.md and voxel.config.json. Build a red and white voxel lighthouse with a glowing lantern. Show me four views, then export a GLB and tell me where you saved it.

## Edit in Voxel Studio

- Drag to orbit, scroll to zoom, and press `Ctrl+0` to reset the view.
- Click a part to move, resize, or recolor it. Use `Ctrl+Z` to undo.
- Adjust roughness, transparency, and glow in the material editor.
- Preview animation clips and press `Space` to pause or resume playback.

## Export

| Target | Output |
| --- | --- |
| 3D viewers and editors | `.glb` with textures and available animations |
| Unity | `.vhkscene` for the [Unity importer](unity/README.md) |
| Roblox Studio | `.rbxmx` model |

[Full guide (Russian)](docs/guide.ru.md) · [MIT license](LICENSE)
