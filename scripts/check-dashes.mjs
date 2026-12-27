// Fails if a tracked text file contains an em dash, en dash or similar long dash.
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";

// Built from character codes so this file does not trip its own check.
const codes = [0x2012, 0x2013, 0x2014, 0x2015];
const DASHES = new RegExp("[" + codes.map((c) => String.fromCharCode(c)).join("") + "]");
const SKIP = [/pnpm-lock\.yaml$/, /\.(png|jpe?g|ico|webp)$/i];

const files = execFileSync("git", ["ls-files", "--cached", "--others", "--exclude-standard"], { encoding: "utf8" })
  .split("\n")
  .filter((file) => file && !SKIP.some((pattern) => pattern.test(file)));

const problems = files.flatMap((file) =>
  readFileSync(file, "utf8")
    .split("\n")
    .flatMap((line, i) => (DASHES.test(line) ? [`${file}:${i + 1}: ${line.trim()}`] : [])),
);

if (problems.length > 0) {
  console.error("Found long dashes. Use a comma, colon, period or hyphen instead:\n" + problems.join("\n"));
  process.exit(1);
}
console.log(`No long dashes in ${files.length} files.`);
