#!/usr/bin/env node
/** Fail unless vendor/hi-mesh matches the pinned canonical manifest byte for byte. */
import { createHash } from "node:crypto";
import fs from "node:fs";
import path from "node:path";

const MANIFEST_SHA256 = "52b9487c01c62c2dc5c1a04b9aa3c38b0d03cce4a738f770d3388bde7bc0852e";
const FILE_COUNT = 17;
const PREFIX = "dist/mesh/";

const vendorDir = path.resolve(import.meta.dirname, "..", "vendor", "hi-mesh");
const sha256 = (file) => createHash("sha256").update(fs.readFileSync(file)).digest("hex");
const failures = [];

const manifestPath = path.join(vendorDir, "mesh-manifest.json");
const manifestDigest = sha256(manifestPath);
if (manifestDigest !== MANIFEST_SHA256) {
  console.error(`[mesh] mesh-manifest.json SHA-256 mismatch: ${manifestDigest}`);
  process.exit(1);
}

const manifest = JSON.parse(fs.readFileSync(manifestPath, "utf8"));
const entries = Object.entries(manifest.files);
if (entries.length !== FILE_COUNT) failures.push(`expected ${FILE_COUNT} pinned files, found ${entries.length}`);

const isRegularFile = (file) => fs.lstatSync(file, { throwIfNoEntry: false })?.isFile() === true;
const pinned = new Set();
for (const [name, expected] of entries) {
  const relative = name.startsWith(PREFIX) ? name.slice(PREFIX.length) : "";
  if (!relative || relative !== path.basename(relative)) {
    failures.push(`unexpected manifest path: ${name}`);
    continue;
  }
  pinned.add(relative);
  const file = path.join(vendorDir, relative);
  if (!isRegularFile(file)) failures.push(`missing: ${relative}`);
  else if (sha256(file) !== expected) failures.push(`digest mismatch: ${relative}`);
}

// Besides the pinned files, only the manifest and the declarations of pinned modules may exist.
const allowed = new Set(["mesh-manifest.json", ...pinned]);
for (const name of pinned) {
  if (name.endsWith(".js")) allowed.add(`${name.slice(0, -3)}.d.ts`);
}
if (fs.lstatSync(vendorDir).isSymbolicLink()) failures.push("vendor directory is a symlink");

function walk(directory, prefix = "") {
  for (const entry of fs.readdirSync(directory, { withFileTypes: true })) {
    const relative = `${prefix}${entry.name}`;
    if (entry.isSymbolicLink()) failures.push(`symlink: ${relative}`);
    else if (entry.isDirectory()) {
      failures.push(`unexpected directory: ${relative}`);
      walk(path.join(directory, entry.name), `${relative}/`);
    } else if (!entry.isFile() || !allowed.has(relative)) failures.push(`unexpected file: ${relative}`);
  }
}
walk(vendorDir);

if (failures.length) {
  for (const failure of failures) console.error(`[mesh] ${failure}`);
  process.exit(1);
}
console.log(
  `[mesh] ${manifest.protocol} wire ${manifest.wireMajor} / ${manifest.bridgeRevision}: manifest and ${pinned.size} files verified.`
);
