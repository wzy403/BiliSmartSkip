# 250 个视频的内容标注

原 351 个视频里的 250 个，由助手通读字幕后标出广告范围和跳过或保留的决定。它们是 [438 基准](../../benchmarks/content-438-v1/README.md)的一部分。其余 101 个资料不足，没有标注，不能当作没有广告。

标注依据的是字幕，不是逐帧核对。字幕空白和拿不准的地方按未知处理。

## 文件

- `records/`：250 个视频的标注
- `review-index.md`：351 个视频的索引
- `manifest.json`、`freeze.json`：标注和输入文件的哈希
- `source-bundles.json`：还原字幕和弹幕输入用的清单，对应 `eval/fixtures/` 里的压缩文件
- `supplementary-original-reviews.json`：补充的原始审核记录
- `metadata-retry-summary.json`：补采视频信息的记录

## 还原输入并校验

```sh
node eval/restore-content-inputs.cjs
node eval/audit-full-content.cjs check
```
