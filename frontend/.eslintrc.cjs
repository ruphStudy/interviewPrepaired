/**
 * Project ESLint config for the frontend (QA Phase 0).
 *
 * `root: true` stops ESLint from walking up the folder tree and picking up a
 * personal config outside the repository (for example an `eslintConfig` key in
 * a home-folder package.json), which previously made `npm run lint` fail to
 * load at all. Uses only plugins already in devDependencies; no rules are
 * relaxed to hide existing problems.
 */
module.exports = {
  root: true,
  env: { browser: true, es2020: true },
  extends: [
    'eslint:recommended',
    'plugin:@typescript-eslint/recommended',
    'plugin:react-hooks/recommended',
  ],
  ignorePatterns: ['dist', 'node_modules', '.eslintrc.cjs', '*.config.js', '*.config.ts', '*.config.cjs'],
  parser: '@typescript-eslint/parser',
  parserOptions: { ecmaVersion: 'latest', sourceType: 'module' },
  plugins: ['react-refresh'],
  rules: {
    'react-refresh/only-export-components': ['warn', { allowConstantExport: true }],
  },
};
