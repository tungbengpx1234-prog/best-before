import fs from "node:fs";
import path from "node:path";
import { execFileSync } from "node:child_process";

const root = path.resolve(import.meta.dirname, "..");
const outFile = path.join(root, "dist", "worker.js");
fs.mkdirSync(path.dirname(outFile), { recursive: true });

const bin = path.join(root, "node_modules", ".bin", "esbuild");
if (!fs.existsSync(bin)) {
  console.error("esbuild is not installed. Run npm ci in this directory first.");
  process.exit(1);
}
execFileSync(bin, [
  path.join(root, "src", "worker.ts"),
  "--bundle",
  "--format=esm",
  "--target=es2022",
  "--outfile=" + outFile,
], { stdio: "inherit" });
console.log("Built:", outFile, fs.statSync(outFile).size, "bytes");
