import type { CapacitorConfig } from "@capacitor/cli";

const config: CapacitorConfig = {
  appId: "com.vantiqueproperties.offline",
  appName: "Vantique Offline",
  webDir: "dist",
  backgroundColor: "#1b2333",
  // allowMixedContent: lets the app (https://localhost) call a plain-http sync server on the office LAN,
  // e.g. http://192.168.1.20:3000 (with android:usesCleartextTraffic in AndroidManifest.xml). Prefer https servers.
  android: { allowMixedContent: true },
  ios: { contentInset: "never", backgroundColor: "#1b2333" },
};

export default config;
