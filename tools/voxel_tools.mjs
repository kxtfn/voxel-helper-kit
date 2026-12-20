import {configOf} from "./config.mjs";
import {TOP_GROUPS, EXTRA_GROUPS, SLOTS} from "./bbmodel.mjs";
import * as catalog from "./voxel_catalog.mjs";
import * as drafts from "./voxel_drafts.mjs";

const help = {
  name: "voxel_help",
  description: "Start here to create voxel models. Get BBT syntax, a source template, project defaults and the draft workflow.",
  inputSchema: {type:"object", properties:{}, additionalProperties:false},
  annotations: {readOnlyHint:true, destructiveHint:false, openWorldHint:false}
};

function authoringGuide(cfgOrPath) {
  const cfg = configOf(cfgOrPath);
  const guide = {
    project: {defaultGrid:cfg.defaultGrid, archetypes:Object.keys(cfg.archetypes)},
    syntax: [
      "model <id>",
      "palette <slot> #RRGGBB [<slot> #RRGGBB ...]",
      "group <name> <pivotX> <pivotY> <pivotZ>",
      "box <group> <name> <x> <y> <z> <width> <height> <depth> <slot>"
    ],
    slots:SLOTS, groups:[...TOP_GROUPS,...EXTRA_GROUPS],
    template:"model sample\npalette primary #12AB34\ngroup Body 0 0 0\nbox Body base 0 0 0 2 3 4 primary\n",
    workflow: [
      "Replace sample with the draft id. Pass the entire BBT source to voxel_validate_draft and then voxel_save_draft.",
      "Call voxel_inspect, voxel_preview or voxel_export with the id and draft:true. Omit draft for catalog models.",
      "To edit, use voxel_read_draft and submit the revised source with the returned revision to voxel_save_draft."
    ]
  };
  return {content:[{type:"text", text:JSON.stringify(guide)}]};
}

export const tools = [help, ...catalog.tools, ...drafts.tools];

export async function callTool(name, args, cfgOrPath) {
  if (name === help.name) return authoringGuide(cfgOrPath);
  for (const group of [catalog, drafts]) {
    if (group.tools.some(tool => tool.name === name)) return group.callTool(name, args, cfgOrPath);
  }
  throw Error("Unknown Voxel Helper tool: " + name);
}
