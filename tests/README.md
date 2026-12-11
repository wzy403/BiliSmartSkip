# 功能回归测试

这里的测试对着指定分支的扩展代码运行。test-branch 不含扩展代码，运行时会把目标分支已提交的 `scr/` 和 `manifest.json` 导出到临时目录，测完删除。

## 运行

```sh
node run-tests.cjs master          # master 换成要测的分支；不写则测切换过来之前所在的分支
node run-tests.cjs master --all    # 连同 eval/ 的测试一起跑
```

需要 Node.js 20+，无其他依赖。要测未提交的改动，把分支名换成包含 `scr/` 的目录。

## 测试文件

```
tests/
├── ad-signals.test.cjs              # 弹幕写法的解析、指路聚类、自动与手动的条件
├── sponsor-passages.test.cjs        # 词表从字幕读出口播段，以及与弹幕空降的配合
├── subtitle-blocks.test.cjs         # 字幕里的商业话术
├── segment-detector.test.cjs        # 从赞助声明到“回到正题”的完整广告段
├── early-timestamp.test.cjs         # 视频开头附近的指路
├── label-confidence.test.cjs        # 章节和简介里的广告标注
├── multiple-segments.test.cjs       # 多段广告，以及各来源结果的取舍
├── regression.test.cjs              # 真实案例回归
├── optimization-regression.test.cjs # 用户报告过的案例
├── issue14-real.test.cjs            # Issue #14 的原始案例
├── skipper-ui.test.cjs              # 跳过按钮、倒计时和跳转
├── api.test.cjs                     # 视频信息、字幕和弹幕的获取
├── page-data.test.cjs               # 读取页面已有的视频信息
├── export-source.test.cjs           # 按分支导出源码
├── harness.cjs                      # 浏览器和播放器替身
└── fixtures/                        # 保存下来的真实输入
```
