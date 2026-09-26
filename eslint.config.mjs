import tseslint from 'typescript-eslint'
import reactHooks from 'eslint-plugin-react-hooks'

// Deliberately narrow: the two hooks rules only. Hand-written hooks are how
// this renderer fetches data, and a missing effect dependency is a stale-data
// bug the type checker cannot see. Style is not policed here.
export default [
  { ignores: ['renderer/.next/**', 'renderer/out/**'] },
  {
    files: ['renderer/**/*.{ts,tsx}'],
    languageOptions: { parser: tseslint.parser },
    plugins: { 'react-hooks': reactHooks },
    linterOptions: { reportUnusedDisableDirectives: 'off' },
    rules: {
      'react-hooks/rules-of-hooks': 'error',
      'react-hooks/exhaustive-deps': 'error',
    },
  },
]
