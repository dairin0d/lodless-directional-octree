// Lint rules aimed at readability: descriptive names, no unused code, consistent style.
import js from "@eslint/js";
import tseslint from "typescript-eslint";

export default tseslint.config(
  { ignores: ["dist/**", "node_modules/**"] },
  js.configs.recommended,
  ...tseslint.configs.recommended,
  {
    languageOptions: { globals: { console: "readonly", process: "readonly" } },
    rules: {
      // Single-letter names only for coordinates, loop counters and the ray parameter.
      "id-length": [
        "error",
        { min: 2, exceptions: ["x", "y", "z", "i", "j", "t", "_"], properties: "never" },
      ],
      "@typescript-eslint/naming-convention": [
        "error",
        { selector: "typeLike", format: ["PascalCase"] },
        { selector: "variable", format: ["camelCase", "UPPER_CASE", "PascalCase"] },
        { selector: "function", format: ["camelCase"] },
      ],
      "@typescript-eslint/no-unused-vars": ["error", { argsIgnorePattern: "^_" }],
      "prefer-const": "error",
      eqeqeq: "error",
    },
  },
  {
    // Browser checks run code inside the page.
    files: ["tools/browserCheck.mjs"],
    languageOptions: { globals: { window: "readonly", document: "readonly" } },
  },
);
