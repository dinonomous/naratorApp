// Next 16's eslint-config-next ships genuine ESLint flat-config arrays now
// (module.exports = [...]) rather than legacy .eslintrc-style shareable
// configs. Wrapping them in @eslint/eslintrc's FlatCompat (the pattern older
// create-next-app scaffolds still use) makes FlatCompat try to validate them
// as legacy configs, which crashes on eslint-plugin-react's self-referencing
// `plugins.react` object (JSON.stringify hits the circular reference while
// building FlatCompat's own error message). Importing the arrays directly
// avoids that path entirely.
import nextCoreWebVitals from "eslint-config-next/core-web-vitals";
import nextTypescript from "eslint-config-next/typescript";

const eslintConfig = [...nextCoreWebVitals, ...nextTypescript, { ignores: ["e2e/**"] }];

export default eslintConfig;
