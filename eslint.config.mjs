import nextVitals from "eslint-config-next/core-web-vitals";
import nextTypescript from "eslint-config-next/typescript";

const config = [
  { ignores: [".claude/**", ".next/**", "node_modules/**", ".data/**", "next-env.d.ts"] },
  ...nextVitals,
  ...nextTypescript,
];

export default config;
