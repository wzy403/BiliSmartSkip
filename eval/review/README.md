# 本地审核页

审核页只在本机读取数据、保存进度和导出反馈，不上传任何数据。

## 继续已有的审核

```sh
node eval/review/serve.cjs --file eval/output/review.html
```

然后用原来的浏览器打开 `http://127.0.0.1:8765/`。进度保存在浏览器的 localStorage 里，换浏览器、换端口或改用 `localhost` 都读不到原来的进度。

页面代码更新后，用保存的审核包重新生成页面：

```sh
node eval/review/build.cjs --input eval/data/review-bundle.json --out eval/output/review.html
```

## 审核

点击候选区间载入，核对起止时间，分别选择内容性质和是否跳过，再点确认。只有点过确认的范围才算人工反馈。审完后点“导出人工反馈”保存 JSON，“导入人工反馈”可以把之前导出的文件合并回来。

## 新增一批要审核的视频

```sh
node eval/review/prepare.cjs --input <语料.jsonl> --out eval/data/new-review-bundle.json
node eval/review/build.cjs --input eval/data/new-review-bundle.json --out eval/output/new-review.html
```
