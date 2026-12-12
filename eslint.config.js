import js from '@eslint/js';
import ts from '@typescript-eslint/eslint-plugin';
import parser from '@typescript-eslint/parser';
import react from 'eslint-plugin-react-x';
import hooks from 'eslint-plugin-react-hooks';

export default [
  { ignores: ['.claude/**', 'dist/**', 'release/**', 'mockups/**', '.superpowers/**', '.worktrees/**', '**/node_modules/**', '**/.build/**', '.ci-*/**'] },
  {
    files: ['**/*.ts', '**/*.tsx'],
    languageOptions: { parser, parserOptions: { ecmaFeatures: { jsx: true } } },
    plugins: { '@typescript-eslint': ts, 'react-x': react, 'react-hooks': hooks },
    rules: {
      ...js.configs.recommended.rules,
      ...ts.configs['eslint-recommended'].overrides[0].rules,
      ...ts.configs.recommended.rules,
      'react-x/no-duplicate-key': 'error',
      'react-x/no-missing-key': 'error',
      'react-x/no-direct-mutation-state': 'error',
      'react-hooks/rules-of-hooks': 'error',
      'react-hooks/exhaustive-deps': 'error',
      '@typescript-eslint/no-unused-vars': ['error', { argsIgnorePattern: '^_' }],
      '@typescript-eslint/consistent-type-imports': 'error',
    },
  },
  {
    files: ['**/*.test.ts', '**/*.test.tsx', 'scripts/**/*.ts', 'scripts/**/*.tsx'],
    rules: { '@typescript-eslint/no-explicit-any': 'off' },
  },
];
