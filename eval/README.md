# 离线评测

这个目录放离线评测、数据采集和词表训练用的脚本，以及各轮实验的记录，不随扩展发布。命令都在 test-branch 根目录运行，需要 Node.js 20+，无其他依赖。

## 常用命令

```sh
node run-tests.cjs master --all         # 全部测试，master 换成要测的分支
node eval/restore-content-inputs.cjs    # 还原 438 基准用到的字幕和弹幕
node eval/content-benchmark.cjs check   # 检查基准是否完整
node eval/experiments/bsb-archive-20261210/replay-benchmark.cjs <scr 目录>   # 用发布的词表回放 438 基准
```

`<scr 目录>` 是扩展代码所在的目录。重新生成 `scr/pitch-model.js` 的命令见 [experiments/bsb-archive-20261210/NOTES.txt](experiments/bsb-archive-20261210/NOTES.txt)。

## 目录结构

```
eval/
├── benchmarks/content-438-v1/   # 438 个已审核视频的基准
├── labels/                      # 标注文件
├── review/                      # 本地审核页
├── experiments/                 # 各轮实验的脚本、结果和记录
├── fixtures/                    # 基准输入的压缩存档
├── archives/                    # 采集中间文件的归档清单
├── snapshots/                   # 旧版扩展代码的快照
├── runner.cjs                   # 在播放器替身里运行扩展
├── content-benchmark.cjs        # 读取并校验 438 基准
├── compare-release-markings.cjs # 给各版本的标记打分
├── train-pitch-model.cjs        # 第 1 代词表的训练
├── collect-public.cjs           # 采集公开的视频信息和弹幕
└── crawl.mjs                    # 扫码登录后采集字幕
```

`eval/data/` 和 `eval/output/` 是本机数据和输出，不入库。
