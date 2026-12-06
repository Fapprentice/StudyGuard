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
    // 仅在外部 I/O 入口层、浏览器扩展/UI 层及历史存量 I/O 适配器放行空 catch；
    // 严禁向此列表新增文件，内部核心模块与所有新建模块一律受上方严格规则约束。
    files: [
      'main.js',
      'app-guard/guard.mjs',
      'app-guard/routes-integration.mjs',
      'relay/src/server.mjs',
      'relay/src/db.mjs',
      'app-guard/extension/**/*.js',
      'app-guard/ui-modules/host3-v31.mjs',
      'app-guard/agent.mjs',
      'app-guard/ai-autopilot.mjs',
      'app-guard/backup-diagnostics.mjs',
      'app-guard/evolution-engine.mjs',
      'app-guard/growth.mjs',
      'app-guard/local-ai.mjs',
      'app-guard/mijia-radar.mjs',
      'app-guard/mobile.mjs',
      'app-guard/obsidian-bridge.mjs',
      'app-guard/pagebrain.mjs',
      'app-guard/quota2.mjs',
      'app-guard/sensor-bus.mjs',
      'app-guard/system.mjs',
      'app-guard/validtime.mjs',
      'app-guard/growth-api.test.mjs',
      'app-guard/mobile-e2e.test.mjs',
    ],
    rules: {
      'no-empty': ['error', { allowEmptyCatch: true }],
    },
  },
  {
    // guard.mjs 存量 1 处未使用的 caughtError，保持其余规则严格
    files: ['app-guard/guard.mjs'],
    rules: {
      'no-unused-vars': 'off',
    },
  },
];
