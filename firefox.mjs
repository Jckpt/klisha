// Makes the Firefox version out of the finished build/. Only the manifest differs.
import fs from "node:fs";

fs.rmSync("firefox-build", { recursive: true, force: true });
fs.cpSync("build", "firefox-build", { recursive: true, filter: (file) => !file.endsWith(".DS_Store") });

const manifest = JSON.parse(fs.readFileSync("build/manifest.json", "utf8"));
delete manifest.minimum_chrome_version;
delete manifest.cross_origin_embedder_policy; // Firefox does not know it
manifest.background = { scripts: [manifest.background.service_worker] }; // it has no service workers for extensions
for (const resource of manifest.web_accessible_resources) delete resource.use_dynamic_url; // its addresses are random anyway
manifest.browser_specific_settings = {
  gecko: { id: "klisha@jckpt", strict_min_version: "140.0", data_collection_permissions: { required: ["none"] } },
};
fs.writeFileSync("firefox-build/manifest.json", JSON.stringify(manifest, null, 2) + "\n");
