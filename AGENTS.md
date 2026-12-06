# StudyGuard 4.0 · Codex Rules

## Mandatory Verification Gate

1. 每次修改代码后、结束任务前，必须运行以下命令并确保全部通过（退出码为 0）：
   - `npm run lint`（底层执行 `eslint --no-inline-config .`，会忽略所有行内 `eslint-disable` 注释）
   - `npm test`（包含 `app-guard/fail-fast-contracts.test.mjs` 等全量测试）
   - 也可直接执行 `npm run verify`
2. 严禁通过以下任何手段绕过报错：
   - 添加 `// eslint-disable` 或 `/* eslint-disable */`；
   - 放宽 `eslint.config.mjs` 规则，或向其中的存量外部 I/O 白名单新增文件；
   - 删除、跳过或改松 `app-guard/fail-fast-contracts.test.mjs` 及其他测试中的 `assert.throws` / 拒绝非法输入断言。
3. 若触发 `no-empty`、`no-useless-catch`、`no-constant-condition`、`no-constant-binary-expression` 或 `no-unused-vars`（`caughtErrors`），必须直接删除防御性捕获或冗余判空，让异常自然上抛。
4. 内部核心模块与所有新建 `.mjs` / `.js` 文件严禁静默吞错或为非法输入提供静默默认值；修改核心契约或新增核心逻辑时，必须同步在 `app-guard/fail-fast-contracts.test.mjs` 或对应测试文件中保留/补充“非法状态必须抛错或明确拒绝”的反向用例。
