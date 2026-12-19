import {readdirSync} from "node:fs";
import {fileURLToPath} from "node:url";
import {spawnSync} from "node:child_process";

// Node 20 and Windows shells do not consistently expand test globs.
// Never pass an empty file list: Node would discover archived projects in out/.
const root = fileURLToPath(new URL("../", import.meta.url));
function run(args) {
  const files = readdirSync(new URL("../tests/", import.meta.url), {withFileTypes:true})
    .filter(entry => entry.isFile() && entry.name.endsWith(".test.mjs"))
    .map(entry => "tests/"+entry.name).sort();
  if (!files.length) throw Error("tests/*.test.mjs: no test files found");

  const options = [], selected = new Set();
  for (let i=0; i<args.length; i++) {
    const arg = args[i];
    if (/^--test-(name-pattern|skip-pattern|concurrency|reporter|timeout|shard)$/.test(arg)) {
      if (++i === args.length) throw Error(arg+": missing value");
      options.push(arg+"="+args[i]);
    } else if (arg.startsWith("--")) {
      options.push(arg);
    } else {
      const file = arg.replaceAll("\\","/").replace(/^\.\//,"");
      if (!files.includes(file)) throw Error(arg+": expected an existing tests/*.test.mjs file");
      selected.add(file);
    }
  }
  const result = spawnSync(process.execPath, ["--test", ...options, "--", ...(selected.size ? selected : files)],
    {cwd:root, stdio:"inherit"});
  if (result.error) throw result.error;
  return result.status ?? 1;
}

try { process.exitCode = run(process.argv.slice(2)); }
catch (error) { console.error(error.message); process.exitCode = 1; }
