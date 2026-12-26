// Copies the signed release APK to release/ with a dated name.
import { copyFileSync, mkdirSync, statSync } from "node:fs";
const src = "android/app/build/outputs/apk/release/app-release.apk";
const day = new Date().toISOString().slice(0, 10);
mkdirSync("release", { recursive: true });
const dest = `release/VantiqueOffline-${day}.apk`;
copyFileSync(src, dest);
console.log(`${dest} (${(statSync(dest).size / 1048576).toFixed(1)} MB)`);
