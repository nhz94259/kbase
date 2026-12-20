# KBase Web

```bash
npm install
npm run dev:workspace
```

在 Go 应用监听 9380 后，打开 `http://localhost:9222/knowledge-workspace`。

```bash
npm run build:workspace
npm run type-check
npm test
```

构建结果写入 `dist-workspace`，由 Go 应用直接提供静态资源。
