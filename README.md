# Codex Memory UI

给人看的 Codex 记忆管理界面。它会扫描本机 Codex 相关的 Markdown 记忆文件，提供浏览、搜索、编辑、备份保存和 token 预算统计。

## 功能

- 扫描 `~/.codex/AGENTS.md`、`~/.codex/skills/**/SKILL.md`、`~/.codex/vendor_imports/skills/**/*.md` 和当前项目的 `AGENTS.md`
- 左侧按来源和目录分组浏览文件
- 中间 Markdown 原文编辑，支持 `Cmd+S` / `Ctrl+S` 保存
- 保存前自动创建同名 `.bak` 备份
- 右侧显示 token 估算、来源分布、最大文件和相似标题
- 每 3 秒检测外部文件变更，未编辑时自动刷新

## 使用

```bash
git clone https://github.com/braveheartforeverever-coder/codex-memory-ui.git
cd codex-memory-ui
npm start
```

打开 http://localhost:3456

如果 `3456` 被占用：

```bash
PORT=3457 npm start
```

这个项目没有 npm 依赖，clone 后直接 `npm start` 即可运行。也可以直接执行：

```bash
node server.js
```

## 配置

| 环境变量 | 默认值 | 说明 |
| --- | --- | --- |
| `PORT` | `3456` | 本地服务端口 |

## API

| Endpoint | Method | Description |
| --- | --- | --- |
| `/api/files` | GET | 返回所有已扫描文件、分组树和统计信息 |
| `/api/changes` | GET | 返回当前文件指纹，用于自动刷新 |
| `/api/file/:id` | GET | 返回单个文件内容 |
| `/api/save` | POST | 保存单个文件并创建 `.bak` |
| `/api/export` | GET | 导出 JSON 快照 |

## 安全边界

服务只允许保存已扫描到的文件，不接受任意文件路径。不会读取 `.env`、token、私钥或非 Markdown 文件。
