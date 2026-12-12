# codex-max 拓展开发

写拓展只需要[拓展仓](https://github.com/wangbingnan136/codex-max-extensions)，不必检出本仓：

- 开发规范、目录约定、测试与发布：[README · 插件开发标准](https://github.com/wangbingnan136/codex-max-extensions#插件开发标准)
- 完整接口说明：[docs/API.md](https://github.com/wangbingnan136/codex-max-extensions/blob/main/docs/API.md)
- 类型声明：本仓 [`types/codex-plus-extensions.d.ts`](types/codex-plus-extensions.d.ts) 是正本，由 `extension-types.test.ts` 核对与运行时一致；拓展仓保存同一份快照。

改宿主开放给拓展的接口时，同步更新这三处。
