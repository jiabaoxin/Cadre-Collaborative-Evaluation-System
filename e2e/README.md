# 端到端测试

测试针对独立的 `data/e2e.db`，不会使用正式数据库。运行前请停止占用 3000 端口的开发服务，然后执行：

```bash
npx playwright install chromium
npm run test:e2e

# 或使用 Windows 已安装的 Edge（Git Bash）：
PLAYWRIGHT_CHANNEL=msedge npm run test:e2e
```

测试会重新创建演示数据，覆盖登录、整表下拉评分、自动保存草稿、提交（全部已完成，含缺项校验）、历史周期只读、管理进度、结果发布和被评价人结果查看。
