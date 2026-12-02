# 静态发布验收样例

| 样例 | 发布输入 | 路由 | HTTPS 验收 |
| --- | --- | --- | --- |
| A 单 HTML 双版本 | 分别上传 `single-html/v1.html` 和 `single-html/v2.html` | `STATIC` | 对同一目标先后检查根路径返回 `560-static-example-v1` 与 `560-static-example-v2`，点击按钮检查对应版本的脚本状态。分别记录远程版本和部署 ID |
| B 多页面 | `multi-page/` 的内容，以目录或 ZIP 上传 | `STATIC` | 打开首页并点击指南。直接读取 `/guide/` 页面和 `/assets/site.css`，任意不存在路径返回 404 和自定义文本 |
| C WebGL | `webgl/` 的内容，以目录或 ZIP 上传 | `STATIC` | 使用启用 WebGL 的浏览器打开根路径，`geometry.json` 和 `renderer.js` 均为 200，Canvas 实际绘制三角形并报告状态 |
| D SPA | `spa/` 的内容，以目录或 ZIP 上传 | `SPA` | 从首页导航到 `/projects/example`。直接打开该地址后刷新，仍显示「项目详情」。用浏览器退回首页再前进 |

通过 Web 上传 ZIP 时，先在本机将示例目录打包。CLI 可以直接打包目录。通过 Web 或 CLI 创建版本时，按表选择路由模式。如果目标适配器报告该路由能力不可用，换用支持该路由的获授权测试目标再验收。

## React 和 Three.js 样例

在项目根目录执行 `pnpm examples:build`。上传 `examples/react-spa/dist/` 时选择 SPA 模式，并验证 `/guide/chapter-one` 的直达和刷新。上传 `examples/three-js/dist/` 时选择静态模式，并检查状态行、模型、纹理及 WebGL 动画。
