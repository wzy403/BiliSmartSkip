# 438 个视频的内容基准

438 个已审核视频的广告标注，用来给各版本的检测结果打分。其中 413 个用于开发（development），25 个只在方案定下来之后看（validation），同一个 UP 主不跨组。

标注来自通读字幕后的内容审核，不是逐帧核对的结果。有人工意见的地方以人工为准，两处与原标注冲突的决定记在 `user-decision-overrides.json`。广告可以标为保留，没有把握的范围按未知处理。

## 评分

一个标记的起点和终点都在某段应跳广告的前后 5 秒以内，才算正确，一个标记只能对应一段广告。标记盖到应保留内容的，计为误标正文。

## 运行

```sh
node eval/restore-content-inputs.cjs
node eval/content-benchmark.cjs check
node eval/experiments/bsb-archive-20261210/replay-benchmark.cjs <scr 目录>
```

## 文件

- `manifest.json`：438 个视频的清单、分组和各输入文件的哈希
- `user-decision-overrides.json`：两处人工决定
- `release-baselines.json`：2.0.1 和 2.1.0 两个发布版本的回放结果
- `verification.json`：基准验收时的校验记录

基准已冻结，每次评测前会先校验文件哈希。发现标注有错时另存一个新版本，不要直接改。
