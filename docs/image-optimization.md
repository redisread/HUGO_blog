# 图片响应式优化

文章正文、封面、首页摘要和相册中的远程图片（`cos.jiahongw.com`）统一由本地构建的响应式 WebP 副本承载，原图仅在清单未命中时回退使用。

## 数据流

1. `tools/image-opt/optimize-images.mjs` 扫描 `content/**/*.md` 中的 `cos.jiahongw.com` 图片 URL，下载原图，按宽度 **480 / 960 / 1600** 生成 WebP（不放大），上传到 R2 的 `opt/<解码后的原路径>-<宽度>.webp`。
2. 脚本把 `原 URL → { w, h, v: { 480, 960, 1600 } }` 写入 `data/imgv.json`（Hugo 通过 `hugo.Data.imgv` 读取）。只记录不超过原图宽度 102% 的变体；SVG 和非光栅格式不生成副本。
3. Hugo 模板按清单输出 `srcset` + `sizes`：
   - `layouts/_markup/render-image.html`：Markdown 正文图片（`loading="lazy"`、`decoding="async"`，带 `width`/`height` 防抖动）。
   - `layouts/_partials/summary/classic.html`：首页文章卡片封面（480w）。
   - `layouts/gallery/single.html`：相册网格（480/960/1600w，`data-src` 指向 1600w 原比例大图，点开大图时加载）。
   - `layouts/_partials/perf/img-src.html`：按宽度查清单的公共 partial。
   - `layouts/_shortcodes/img.html`、`layouts/_shortcodes/featuredImage.html`、`layouts/_shortcodes/responsive-img.html`：正文 `{{< img >}}`、封面 `{{< featuredImage >}}` 及其他 shortcode 中的 cos 图片。
4. 清单中没有的 URL 原样输出原图，不影响现有内容。

## 新增图片后刷新清单

```bash
cd tools/image-opt
npm ci
export CLOUDFLARE_API_TOKEN=...   # 需要 R2 写权限，仅从环境变量读取
node optimize-images.mjs --repo ../.. --upload
```

- 脚本可断点续跑（状态保存在 `/tmp/image-opt/state.json`，可用 `--work <dir>` 指定）；已上传成功的 URL 会跳过。
- `--dry-run` 只生成到 `/tmp/image-opt/out` 并写清单，不上传；`--only <regex>` 只处理匹配的 URL；`--limit N` 限制数量。
- 只扫描 Markdown 正文引用的 `cos.jiahongw.com` 链接；其他图床（`i.loli.net`、`raw.githubusercontent.com` 等）不处理。
- `data/imgv.json` 需要随仓库提交。

## 缓存说明

R2 自定义域名 `cos.jiahongw.com` 上 `opt/` 对象不可变（URL 含原路径和宽度），建议在 Cloudflare 侧为 `/opt/` 添加长期浏览器/边缘缓存规则；当前默认 `cf-cache-status: DYNAMIC`。
