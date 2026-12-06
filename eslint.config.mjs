// 防防御性编程静态检查配置（配合 `eslint --no-inline-config .` 彻底封杀 // eslint-disable 绕过）
export default [
  {
    ignores: [
      'node_modules/**',
      'build/**',
      'android/**',
      'prototypes/**',
      'docs/**',
      'learn-tracker/**',
      'app-guard/backups/**',
      'app-guard/vault/**',
    ],
  },
  {
    files: ['**/*.{js,mjs}'],
    languageOptions: {
      ecmaVersion: 'latest',
      sourceType: 'module',
    },
    rules: {
      // 禁止空 catch {} 静默吞错与空代码块
      'no-empty': ['error', { allowEmptyCatch: false }],
      // 禁止无意义的 try/catch 包装
      'no-useless-catch': 'error',
      // 禁止永远为真/假的冗余条件判断
      'no-constant-condition': 'error',
      // 禁止静态恒定的 || / ?? / && / === 冗余兜底表达式
      'no-constant-binary-expression': 'error',
      // 禁止 catch (e) 捕获异常却完全不使用错误对象（典型静默兜底）
      'no-unused-vars': [
        'error',
        {
          vars: 'local',
          varsIgnorePattern: '.*',
          args: 'none',
          caughtErrors: 'all',
        },
      ],
    },
  },
  {
    files: ['main.js', 'app-guard/extension/**/*.js'],
    languageOptions: {
      sourceType: 'script',
    },
  },
  {
    // 仅桌面入口、守护进程、扩展与 UI 入口允许边界级尽力处理。
    files: [
      'main.js',
      'app-guard/guard.mjs',
      'app-guard/extension/**/*.js',
      'app-guard/ui-modules/host3-v31.mjs',
    ],
    rules: {
      'no-empty': ['error', { allowEmptyCatch: true }],
    },
  },
];
