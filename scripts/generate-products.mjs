import { createHash } from "node:crypto";
import { readFile, readdir, writeFile } from "node:fs/promises";
import { join, relative, extname, basename } from "node:path";

const roots = [
  { folder: "images/products/coffee", type: "Coffee" },
  { folder: "images/products/nutraceuticals", type: "Nutraceuticals" }
];
const allowed = new Set([".jpg", ".jpeg", ".png", ".webp", ".avif"]);
const statuses = new Set(["current", "upcoming"]);

function slugFromFilename(name) {
  return basename(name, extname(name))
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "");
}

function titleFromFilename(name) {
  return basename(name, extname(name))
    .replace(/[-_]+/g, " ")
    .replace(/\s+/g, " ")
    .replace(/\b\w/g, c => c.toUpperCase())
    .trim();
}

function normalizePath(path) {
  return path.split("\\").join("/");
}

const details = JSON.parse(await readFile("data/product-details.json", "utf8"));
let existingProducts = [];
try {
  existingProducts = JSON.parse(await readFile("data/products.json", "utf8"));
} catch {
  existingProducts = [];
}
const existingById = new Map(existingProducts.map(product => [product.id, product]));

async function walk(folder) {
  let entries;
  try {
    entries = await readdir(folder, { withFileTypes: true });
  } catch (error) {
    if (error.code === "ENOENT") return [];
    throw error;
  }

  const files = [];
  entries.sort((a, b) => a.name.localeCompare(b.name, undefined, {
    numeric: true,
    sensitivity: "base"
  }));

  for (const entry of entries) {
    const fullPath = join(folder, entry.name);
    if (entry.isDirectory()) {
      files.push(...await walk(fullPath));
    } else if (entry.isFile() && allowed.has(extname(entry.name).toLowerCase())) {
      files.push(fullPath);
    }
  }
  return files;
}

async function scan(root) {
  const files = await walk(root.folder);
  return files.map(file => {
    const filename = file.split(/[\\/]/).pop();
    const id = slugFromFilename(filename);
    const known = details[id] || {};
    const existing = existingById.get(id) || {};
    const relativePath = normalizePath(relative(root.folder, file));
    const pathParts = relativePath.split("/");
    const folderStatus = pathParts.length > 1 &&
      statuses.has(pathParts[0].toLowerCase())
      ? pathParts[0].toLowerCase()
      : null;

    // A current/upcoming folder overrides status metadata. Legacy root-level
    // images keep their existing status until they are moved into a status folder.
    const status = folderStatus || known.status || existing.status || "current";

    return {
      id,
      name: known.name || existing.name || titleFromFilename(filename),
      type: known.type || existing.type || root.type,
      description: known.description ?? existing.description ?? "",
      image: normalizePath(file),
      packageSize: known.packageSize ?? existing.packageSize ?? "",
      status,
      featured: known.featured ?? existing.featured ?? false,
      upcoming: status === "upcoming",
      published: known.published ?? existing.published ?? true,
      ...(known.topCategory || existing.topCategory
        ? { topCategory: known.topCategory || existing.topCategory }
        : {})
    };
  });
}

const detected = (await Promise.all(roots.map(scan))).flat();
const idPaths = new Map();
const imageHashes = new Map();
for (const product of detected) {
  const paths = idPaths.get(product.id) || [];
  paths.push(product.image);
  idPaths.set(product.id, paths);

  const hash = createHash("sha256").update(await readFile(product.image)).digest("hex");
  const previousImage = imageHashes.get(hash);
  if (previousImage && previousImage !== product.image) {
    throw new Error(`Duplicate image content detected in two product folders:\n- ${previousImage}\n- ${product.image}\nKeep one copy and remove or replace the duplicate.`);
  }
  imageHashes.set(hash, product.image);
}
const duplicates = [...idPaths.entries()].filter(([, paths]) => paths.length > 1);
if (duplicates.length) {
  const message = duplicates
    .map(([id, paths]) => `- ${id}: ${paths.join(", ")}`)
    .join("\\n");
  throw new Error(`Duplicate product image IDs detected. Keep only one image per product ID:\\n${message}`);
}

const detectedIds = new Set(detected.map(product => product.id));

const catalogOnly = Object.entries(details)
  .filter(([id]) => !detectedIds.has(id))
  .map(([id, product]) => {
    const existing = existingById.get(id) || {};
    const status = product.status || existing.status || "review";
    return {
      id,
      name: product.name || existing.name || id,
      type: product.type || existing.type || "Nutraceuticals",
      description: product.description ?? existing.description ?? "",
      image: product.image || "",
      packageSize: product.packageSize ?? existing.packageSize ?? "",
      status,
      featured: product.featured ?? existing.featured ?? false,
      upcoming: status === "upcoming",
      published: product.published ?? existing.published ?? true,
      ...(product.topCategory || existing.topCategory
        ? { topCategory: product.topCategory || existing.topCategory }
        : {})
    };
  });

const products = [...detected, ...catalogOnly];

await writeFile("data/products.json", JSON.stringify(products, null, 2) + "\n");
console.log(`Generated ${products.length} products from image folders + product details.`);
