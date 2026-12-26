import nextVitals from "eslint-config-next/core-web-vitals";
import nextTs from "eslint-config-next/typescript";

const eslintConfig = [
  ...nextVitals,
  ...nextTs,
  { ignores: ["node_modules/**", ".next/**", ".next-*/**","out/**", "build/**", "next-env.d.ts", "public/vendor/**", "test-results/**", "playwright-report/**", "var/**"] },
];

export default eslintConfig;
