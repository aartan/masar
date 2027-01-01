import js from "@eslint/js";
import globals from "globals";
import tseslint from "typescript-eslint";
import react from "eslint-plugin-react";
import reactHooks from "eslint-plugin-react-hooks";
import reactRefresh from "eslint-plugin-react-refresh";
import prettier from "eslint-config-prettier";

export default tseslint.config(
  {
    ignores: [
      "node_modules/**",
      "dist/**",
      "coverage/**",
      "desktop/dist/**",
      "desktop/runtime/**",
      "dist-desktop/**",
      "playwright-report/**",
      "test-results/**",
      "release/**",
      "*.tsbuildinfo",
      // Vendored Impeccable payload (pinned upstream release).
      ".claude/**",
      ".opencode/**",
      ".impeccable/**",
    ],
  },
  {
    files: ["**/*.{js,jsx,ts,tsx}"],
    extends: [js.configs.recommended, ...tseslint.configs.recommended],
    languageOptions: {
      globals: {
        ...globals.browser,
        ...globals.node,
      },
    },
    plugins: {
      react,
      "react-hooks": reactHooks,
      "react-refresh": reactRefresh,
    },
    settings: {
      react: {
        version: "detect",
      },
    },
    rules: {
      ...react.configs.recommended.rules,
      ...reactHooks.configs.recommended.rules,

      "react/react-in-jsx-scope": "off",
      "react/prop-types": "off",

      // Apostrophes and double quotes are safe in JSX text; only `>` and `}`
      // can break parsing. Keeping them allowed avoids `&apos;` noise in
      // user-facing copy.
      "react/no-unescaped-entities": ["error", { forbid: [">", "}"] }],

      // Intentionally underscore-prefixed unused variables (e.g. Hono
      // handlers that ignore the context, omitted rest siblings, unused
      // mock arguments) are a deliberate convention.
      "@typescript-eslint/no-unused-vars": [
        "error",
        {
          argsIgnorePattern: "^_",
          varsIgnorePattern: "^_",
          caughtErrorsIgnorePattern: "^_",
          destructuredArrayIgnorePattern: "^_",
        },
      ],

      // Co-located cva variants and context hooks are idiomatic; keeping them
      // in the component file preserves the shadcn/context convention.
      "react-refresh/only-export-components": [
        "warn",
        {
          allowConstantExport: true,
          allowExportNames: ["badgeVariants", "buttonVariants", "useTheme", "useWorkspace"],
        },
      ],
    },
  },
  {
    // CommonJS electron-builder hooks, loaded via require() by
    // electron-builder itself. Converting them to ESM would risk packaging.
    files: ["desktop/scripts/**/*.js"],
    rules: {
      "@typescript-eslint/no-require-imports": "off",
    },
  },
  prettier,
);
