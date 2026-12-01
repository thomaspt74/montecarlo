import type { Config } from "tailwindcss";
const config: Config = {
  content: ["./app/**/*.{ts,tsx}", "./components/**/*.{ts,tsx}"],
  theme: { extend: { fontFamily: { mono: ["JetBrains Mono", "ui-monospace", "Menlo", "monospace"] } } },
  plugins: [],
};
export default config;
