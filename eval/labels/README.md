# 标注

这个目录放离线评分用的标注文件。标注只用于评分和人工审核，检测代码读不到。

## 两个字段

每段标注分别回答两个问题：

- `contentType`：这段内容是不是广告（`ad` / `non_ad` / `uncertain`）
- `skipDecision`：这段要不要跳过（`skip` / `keep` / `uncertain`）

广告也可以标为保留，例如一句简短的赞助声明，或者和视频主题分不开的商品介绍。评分只看 `skipDecision`，并且只计入把握为 `high` 的范围，没标到的时间按未知处理。

## 文件

```
labels/
├── human/                          # 人工审核导出的反馈
├── assistant-content-20261004/     # 助手通读字幕后的内容标注，第一批 48 个视频
├── assistant-content-351-20261004/ # 同上，原 351 个视频里的 250 个
├── assistant-content-extra300/     # 同上，新增的 300 个视频
├── assistant-seed-v2.json          # 开发期间的助手建议，供审核参考
├── assistant-challenge-v1.json     # 冻结的助手参考，单独统计
├── semantics.js                    # 标注字段的统一解释
├── validate.cjs                    # 校验标注文件
└── migrate-human-v2.cjs            # 把旧格式的人工反馈转成两个字段的格式
```

人工反馈导出后不再改动，新的反馈另存一个带版本号的文件。
