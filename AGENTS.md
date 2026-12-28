# BeeCount Cloud 开发约定

本自用仓库默认直接在 `main` 上开发、验证、提交并推送至 `origin/main`。开始前核对当前分支、工作区和远端进度，保留其他人的改动，只提交本次任务文件。默认不开功能分支、不创建 PR。只有用户明确要求时才走 PR 流程。

提交采用 Conventional Commits 格式，主题和正文使用中文。推送后核对远端提交。打标签、发版和生产部署另行授权。

技术约定见 [开发指南](CLAUDE.md)。涉及跨端同步时，先阅读[同步架构与核心路由](docs/SYNC_ARCHITECTURE.md)。
