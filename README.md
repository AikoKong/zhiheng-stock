# 瞰·清 · 自选股资讯台

给家里人每天看的个人股票资讯追踪网站：真实行情、交易所公告、公司官网新闻、财经媒体报道、行业政策与竞争对手动态，自动去重、分类、按规则归纳，生成每天北京时间 08:00 和 18:00 更新的资讯日报。

**在线访问（GitHub Pages）：** https://aikokong.github.io/zhiheng-stock/

> 本项目只整理公开信息：每条资讯都保留**发布时间、信息来源、原文链接**；所有“潜在利好 / 潜在利空 / 偏积极 / 偏谨慎”都是基于关键词规则的辅助分析，**不构成投资建议，也不给出买卖指令**。数据获取失败时保留上一次成功数据并明确标注，绝不用虚构数据顶替。

## 一、网站长什么样

页面为纯静态网站（原生 HTML / CSS / JS，无外部 CDN、无框架），手机和电脑浏览器都能用：

1. **今日资讯总览**：持仓 5 只与择机跟踪 2 只分开置顶展示，随后是今日要点、主要指数、潜在利好与利空（附判断依据和原文）、值得持续关注的事件、数据来源状态。
2. **持仓与跟踪股票**：每只股票的实时行情、12 项指标、近 60 个交易日走势图、**关联因子**（把价格、成交量、形态、位置、结构、消息六类影响涨跌的因子客观列出，只摆真实读数、不替人判断预测）、**技术面研判**（道氏理论趋势、波浪理论波段定位、斐波那契回撤、MA/MACD/RSI/KDJ/BOLL/ATR 参数明细、带标注的技术图与逐点文字解释）、客观事实摘要、规则分析、利好/利空/待观察线索、官方渠道入口、全部相关资讯（可按公告 / 财报 / 官网 / 媒体 / 行业 / 政策 / 对手筛选）。切换股票与页面时带平滑过渡动画。顶部有**股票搜索栏**，可搜索 A 股 / 港股 / 美股，弹窗展示实时行情、60 日走势、相关新闻和公告；弹窗和自选股详情里都有“加入自选股 / 从自选股删除”按钮（保存在当前浏览器 `localStorage`，不影响服务器配置和每日自动采集）。
3. **重要新闻与公告**：交易所公告、定期报告、官网新闻、主流财经媒体报道，按日期分组；可按“只看股票”自定义下拉筛选（显示每只股票对应的资讯条数），也可用**两级来源筛选**（先选“监管·证券官方 / 证券权威媒体 / 快讯·综合财经 / 上市公司官网”，再选组内具体网站如“巨潮资讯网”），还可以用**倾向筛选**直接只看“潜在利空 / 潜在利好 / 待观察 / 中性”。所有分类计数不受当前分类筛选影响，始终显示当前股票和来源范围下的真实数量；每条都带原文链接和来源网站入口，方便溯源核实。
4. **行业动态**：按行业分组展示行业动态、政策变化、竞争对手动态。
5. **历史日报**：保留最近 180 天的每日报告（同一天以当天最后一次更新为准）。

右上角提供 **标准 / 大字 / 特大** 三档字号，默认“大字”。

## 二、项目结构

```text
.
├── config/
│   └── stocks.json                  # 自选股、指数、官网、查询词、竞争对手配置
├── scripts/
│   ├── update.py                    # 一键采集 + 分析 + 写数据 CLI
│   └── stockbot/
│       ├── utils.py                 # HTTP、时区、时间解析、去重工具
│       ├── models.py                # 统一资讯条目模型、分类/事件识别
│       ├── quotes.py                # 腾讯行情/K线（备用东财、Yahoo）
│       ├── filings.py               # 巨潮公告/财报（备用东财、港交所、SEC）
│       ├── official.py              # 上市公司官网新闻适配器
│       ├── source_catalog.py        # 来源目录：官方/权威媒体/快讯站点分组与站点归属
│       ├── direct_sources.py        # 11 个权威站点直达抓取 + 中国政府网政策搜索
│       ├── news.py                  # 东方财富搜索 + 直达信源融合、站点多样性挑选
│       ├── analyze.py               # 去重、规则化利好利空判断、摘要聚合
│       └── build.py                 # 更新编排、失败降级、历史归档、数据质检
├── site/                            # GitHub Pages 发布的静态网站目录
│   ├── index.html
│   ├── css/styles.css
│   ├── js/app.js
│   ├── favicon.svg
│   ├── .nojekyll
│   └── data/                        # 自动生成的数据（latest.json / index.json / history/）
├── tests/test_pipeline.py           # 规则与数据质量回归测试
├── .github/workflows/update-and-deploy.yml
├── requirements.txt
└── README.md
```

## 三、当前自选股（5 只持仓 + 2 只择机跟踪）

首页按 `role` 分组：**持仓**在前、**择机跟踪**在后，各自有醒目标识；改配置后首页与个股页会自动同步。

| 代码 | 名称 | 角色 | 行业分组 | 细分行业 / 类型 | 官网新闻适配器 |
| --- | --- | --- | --- | --- | --- |
| 02228.HK | 晶泰控股 | 持仓 | 医药科技 | AI制药 | `rss` |
| 300953.SZ | 震裕科技 | 持仓 | 机器人 | 精密结构件/电机铁芯 | `none`（官网新闻动态页，公告走巨潮） |
| 688787.SH | 海天瑞声 | 持仓 | 人工智能 | AI数据服务 | `generic` |
| 688320.SH | 禾川科技 | 持仓 | 机器人 | 工业自动化 | `hcfa` |
| 159530.SZ | 机器人ETF易方达 | 持仓 | 机器人 | 机器人指数 ETF | `none`（基金公告走天天基金） |
| 688114.SH | 华大智造 | 择机跟踪 | 医药科技 | 基因测序设备 | `none`（官网新闻动态页，公告走巨潮） |
| 002236.SZ | 大华股份 | 择机跟踪 | 人工智能 | 智能物联/安防 | `dahua` |

同时跟踪上证指数、深证成指、创业板指、恒生指数 4 个指数。

## 四、本地运行（可选，日常不需要）

需要 Python 3.11+（推荐 3.12）。

```bash
python3 -m venv .venv
source .venv/bin/activate            # Windows: .venv\Scripts\activate
pip install -r requirements.txt

# 采集一次真实数据（约 30 秒）
python scripts/update.py

# 本地预览网站
python -m http.server 8765 --directory site
# 浏览器打开 http://127.0.0.1:8765/
```

常用参数：

```bash
python scripts/update.py --config config/stocks.json --site-dir site
python scripts/update.py --quiet            # 只打印最终摘要
python scripts/update.py --strict-audit     # 数据质检有问题时返回非零退出码
python -m unittest discover -s tests -v     # 跑回归测试
```

`site/` 是纯静态目录，也可以直接丢到任何静态托管（Nginx、Cloudflare Pages、Vercel 等）。

## 五、怎么改自选股

编辑 `config/stocks.json`，在 `stocks` 数组里增删对象即可。必须字段：

- `symbol`：股票代码。A 股填 6 位代码（如 `600519`）；港股填 5 位代码（如 `00700`）；美股填股票代码（如 `AAPL`）。
- `name`：中文简称（会用于“标题是否直接提及该公司”的判断，尽量与媒体常用名一致）。
- `market`：`CN`、`HK` 或 `US`。
- `exchange`：A 股 `SH` / `SZ`；港股可留空；美股填交易所代码（如 `NASDAQ`、`NYSE`）。
- `role` / `role_label`：`holding`（持仓）或 `tracking`（择机跟踪），决定首页分组、徽标与导航顺序。
- `asset_type`：`stock` 或 `etf`；ETF 的公告会自动改走天天基金披露接口，不按普通 A 股公告处理。

建议一起填好：

- `industry` / `industry_group`：细分子行业、行业分组（行业页按 `industry_group` 归类）。
- `profile`：一句话公司介绍，展示在个股卡片里。
- `keywords`：行业关键词，用于行业资讯的相关性判断。
- `media_queries` / `industry_queries` / `policy_queries`：东方财富资讯搜索的查询词。查询词越克制，结果越干净；太宽泛会混入无关内容。
- `competitors`：竞争对手数组，每项包含 `name`（用于搜索和命中过滤）、`query`；可带 `symbol`。
- `official`：官网与官方渠道链接：
  - `website`、`news_url`、`ir_url`、`financial_url`
  - `news_label`：官网新闻栏目名称
  - `news_adapter`：官网新闻解析器，可选 `rss`、`dahua`、`hcfa`、`generic`，以及 `none`（官网新闻为动态页面或无公司新闻，直接展示说明与官方渠道，不记数据源故障）；旧版适配器 `moutai`、`pingan`、`cypc`、`midea`、`hengrui`、`wanhua`、`byd`、`cmb` 仍保留兼容。

> 如果一只股票没有专属官网适配器，`generic` 会尝试从 `news_url` 抓取带日期的文章链接；部分公司官网是动态 JS 渲染或结构特殊，可改用 `none` 并填写 `news_note` 说明，页面仍会展示官网入口和交易所公告，不会编造官网新闻。

`settings` 里可以调整采集数量、时效和保留天数：

| 字段 | 默认 | 含义 |
| --- | --- | --- |
| `history_keep_days` | 180 | 历史日报保留天数 |
| `news_max_age_days` | 14 | 媒体资讯时效（竞争对手最少 30 天） |
| `official_news_max_age_days` | 60 | 官网新闻时效 |
| `announcement_count` | 16 | 每只股票取最近公告数 |
| `financial_report_count` | 5 | 每只股票取最近定期报告数 |
| `official_news_count` | 6 | 每只股票官网新闻上限 |
| `max_media_items` / `max_industry_items` / `max_policy_items` / `max_competitor_items` | 12 / 6 / 5 / 4 | 各类资讯上限（单站超过上限时会分散到其他来源） |
| `max_negative_media_items` | 4 | 风险关键词专项检索保留的额外媒体利空上限，不占用常规媒体名额 |
| `request_timeout_seconds` | 18 | 单次 HTTP 超时 |
| `request_pause_seconds` | 0.25 | 请求间隔，避免给公开接口造成压力 |

改完配置后本地跑一遍 `python scripts/update.py`，确认输出“状态 ok、问题 0 项”再推送。

## 六、数据来源与“不编造”机制

| 数据 | 主来源 | 备用 / 说明 |
| --- | --- | --- |
| A 股/港股/美股行情 | 腾讯行情 `qt.gtimg.cn` | 东方财富 push2、Yahoo Finance 备用 |
| 近 60 日 K 线 | 腾讯 K 线接口 | 东方财富、Yahoo 备用 |
| A 股公告与定期报告 | 巨潮资讯网（CNINFO） | 东方财富公告接口备用；除最近公告外，还会按“减持、减值、质押、风险、终止、处罚、诉讼、辞职、问询、立案”做近 180 天风险公告专项检索，避免利空公告被最新 16 条上限挤掉；公告链接指向巨潮 PDF 原文 |
| 港股公告 | 港交所披露易（HKEXnews） | — |
| 美股公告 | SEC EDGAR | — |
| 公司官网新闻 | 上市公司官网 | 每家一个适配器；解析失败时标注，不编造 |
| 监管与证券官方 | 证监会官网、上交所、深交所、北交所、中国投资者网 | 直达抓取首页最新要闻；巨潮资讯网公告仍为主力公告源 |
| 政策文件 | 中国政府网政策搜索（`sousuo.www.gov.cn`） | 按各股政策关键词检索国务院/部门文件 |
| 证券权威媒体 | 中证网、上海证券报·中国证券网、证券时报网、经济日报、央视财经 | 直达抓取首页/最新文章；部分媒体文章由东方财富搜索补充并按媒体名归属 |
| 快讯与综合财经 | 财联社、每日经济新闻、第一财经、东方财富网 | 直达抓取快讯/最新页；未列入参考清单的转载媒体归入“其他财经媒体” |
| 媒体报道、行业、竞争对手 | 东方财富公开资讯搜索 | 返回标题、摘要、来源、发布时间和原文跳转链接，作为直达信源的补充；另有“减持 / 诉讼 / 处罚 / 风险”专项检索，标题必须直接点名公司且命中利空规则才计入 |

几条关键规则（都在代码里可查）：

- **每条资讯必须带** `title`、`url`、`source`、`published_at`、`category`，并附带 `source_group` / `source_group_label` / `source_site` / `source_home` / `source_page_url` 用于来源筛选与溯源；`audit_snapshot()` 会质检，缺字段会被标出来。公告类条目同时保留 PDF 原文链接（`url`）和巨潮公告详情页（`source_page_url`）。
- **只有标题直接出现该公司名**（或来自交易所公告/财报/公司官网）的资讯，才会被判定为这家公司的潜在利好/利空；行业、政策、媒体资讯如果只是泛泛提到行业，一律按“背景信息、中性”展示，并写明原因。
- **基金/ETF/盘面资金/主力资金**等噪声资讯强制中性、降低权重。
- **竞争对手动态**只作为行业参照，绝不直接判定为本公司利好/利空。
- **关键词规则**全部是透明的正则词典，位于 `scripts/stockbot/analyze.py`；没有调用大模型生成新闻或分析，所有判断都附“判断依据”（命中的关键词或未直接提及的原因）。
- **数据获取失败**：某一类数据源本次失败时，复用 `latest.json` 上一次成功的对应字段，并打上 `stale` 标记、标注“沿用上次成功数据”和最后成功时间；如果全部数据源都失败，只更新失败状态与尝试时间，不覆盖历史归档和上次成功快照。
- **不提供买卖指令**：页面与数据里的措辞只有“潜在利好/潜在利空/待观察/中性/偏积极/偏谨慎”，页脚和每只股票分析里都带免责声明。

### 需要 API Key 吗？

当前选用的公开接口都**不需要 API Key**，所以仓库里没有任何密钥。如果你以后接入需要 Key 的付费数据源，请把 Key 放到 GitHub 仓库的 **Settings → Secrets and variables → Actions → New repository secret**，在工作流里用 `${{ secrets.你的名字 }}` 通过环境变量传入，**不要写进代码或配置文件**。

## 七、部署到 GitHub Pages（详细教程）

### 1. 准备

- 一个 GitHub 账号（没有的话到 https://github.com 注册）。
- 一个仓库，例如 `zhiheng-stock`。
- 免费账号的 GitHub Pages 要求仓库为 **Public（公开）**。公开意味着 `config/stocks.json`（自选股名单）和 `site/data/`（整理的公开资讯）任何人都能看到；只是公开信息，但如果不想暴露自选股名单，需要改用 Cloudflare Pages 等支持私有仓库的托管方式，或使用付费 GitHub 方案。

### 2. 创建仓库并推送代码

在 GitHub 网页右上角 **+ → New repository**：

- Repository name：`zhiheng-stock`（可自取）
- 可见性：**Public**
- 不要勾选 “Add a README file”（避免和本项目的 README 冲突）
- 点 **Create repository**

然后在你自己的电脑上（或让助手在云电脑上）执行：

```bash
cd 项目目录
git init -b main
git add .
git commit -m "feat: 瞰清自选股资讯台首版"
git remote add origin https://github.com/<你的GitHub用户名>/zhiheng-stock.git
git push -u origin main
```

推送时如果弹出登录，用 GitHub 用户名 + Personal Access Token（或 GitHub Desktop / `gh auth login`）即可。

### 3. 开启 GitHub Pages

1. 打开仓库 → **Settings** → 左侧 **Pages**。
2. **Build and deployment → Source** 选择 **GitHub Actions**（不要选 Deploy from a branch）。
3. 打开 **Settings → Actions → General**，确认 Workflow permissions 为 **Read and write permissions**（工作流需要把每日数据提交回仓库保留历史）。
4. 打开仓库 **Actions** 标签，若提示启用 Actions，点启用。

### 4. 首次运行

- 推送代码后，`Update 资讯并部署 GitHub Pages` 工作流会自动运行一次（因为 `push` 触发了它）。
- 也可以手动验证：**Actions → 更新资讯并部署 GitHub Pages → Run workflow → Run workflow**。
- 等所有步骤变绿（约 1~2 分钟，采集约 30 秒）。
- 回到 **Settings → Pages**，就能看到 **Visit site** 链接，形如：

```text
https://<你的GitHub用户名>.github.io/zhiheng-stock/
```

这个链接就是长期可访问的独立网站地址（不是豆包域名）。

### 5. 每日自动更新

工作流 `.github/workflows/update-and-deploy.yml` 已配好两条定时：

```yaml
- cron: "0 0 * * *"   # UTC 00:00 = 北京时间 08:00
- cron: "0 10 * * *"  # UTC 10:00 = 北京时间 18:00
```

每次自动执行会：

1. 安装依赖并运行回归测试；
2. 采集最新数据，生成 `site/data/latest.json`、`site/data/index.json`，并写入 `site/data/history/YYYY-MM-DD.json`；
3. 把 `site/data` 的变化提交回 `main`（提交信息 `chore(data): 更新每日资讯 YYYY-MM-DD`）；
4. 打包 `site/` 并部署到 GitHub Pages。

**关于定时任务的实话：**

- GitHub Actions 的 cron 用 UTC，且**不保证准点**：到了 08:00 / 18:00 可能排队几分钟到几十分钟，偶尔极端情况会跳过某一次，下一次会补上。
- 公开仓库如果连续 60 天没有任何提交，GitHub 会自动暂停定时工作流；本项目每次运行都会提交数据，所以只要定时任务在跑就不会触发这个限制。
- 如果某次全部数据源都失败，工作流仍会成功部署“上一次成功数据 + 明确失败提示”的页面，不会用假数据顶替。

### 6. 怎么确认它真的在自动跑

- 仓库 **Actions** 页面：每次运行应有绿色对勾，点进去能看到“本次更新：YYYY-MM-DD 早间版/收盘后版，状态=ok，资讯 N 条，问题 0 项”。
- 网站顶部横幅：显示“数据已更新：YYYY-MM-DD HH:MM（北京时间）· 早间版/收盘后版”，以及本次各数据源是否成功。
- 如果失败：顶部会变成“数据更新失败，正在显示最后一次成功数据”，并列出失败的数据源。

### 7. 常见问题排查

| 现象 | 处理 |
| --- | --- |
| Actions 报 `Permission denied to github-actions[bot]` 或 push 403 | Settings → Actions → General → Workflow permissions 改为 **Read and write permissions**，再重新运行 |
| Pages 页面 404 | Settings → Pages → Source 必须是 **GitHub Actions**；等 `deploy-pages` 步骤完成后刷新 |
| 页面显示“数据暂时无法加载” | 打开 F12 或查看 Actions 日志，确认 `site/data/latest.json` 已生成；工作流首次部署通常需要 1~2 分钟生效 |
| 某只股票出现“沿用上次成功数据” | 该数据源本次请求超时或被限流。先手动 Run workflow 一次；若持续失败，检查 `config/stocks.json` 里的代码、官网链接或查询词 |
| 官网新闻一直是 0 条 | 该公司官网可能是 JS 渲染或页面结构变化。先看“公司官网”入口和交易所公告；要修适配器可在 `scripts/stockbot/official.py` 增加解析函数并注册到 `ADAPTERS` |
| 改了自选股但网站没变 | 确认改动已 push 到 `main`；工作流会在 push 后自动重跑（仅改 `site/data` 的自动提交不会触发循环） |
| 想立刻重跑 | 仓库 Actions → 更新资讯并部署 GitHub Pages → Run workflow |

## 八、自动任务怎么工作（给维护者看）

```text
scripts/update.py
  └── build.collect_snapshot()
        ├── quotes.fetch_quotes / fetch_history        # 行情与 60 日 K 线
        ├── filings.fetch_filings                      # 公告与财报
        ├── official.fetch_official_news               # 官网新闻
        ├── direct_sources.collect_direct_articles     # 11 个权威站点直达抓取
        ├── news.collect_stock_news                    # 东方财富搜索 + 直达信源融合（含政府网政策搜索）
        └── analyze.analyze_stock / build_overview / build_industry_groups
  └── build.save_snapshot()
        ├── site/data/history/YYYY-MM-DD.json          # 当天报告（同日以最后一次为准）
        ├── site/data/index.json                       # 历史列表
        └── site/data/latest.json                      # 首页读取的最新快照

scripts/update.py 退出码：
  0  正常（即使个别数据源失败，也会生成带降级提示的页面）
  1  未处理异常
  2  配置文件错误
  3  --strict-audit 下数据质检存在问题
```

前端 `site/js/app.js` 只读取静态 JSON，不调用任何后端接口；更新数据 = 更新仓库里的 JSON 文件。

## 九、隐私与合规提醒

- 免费 GitHub Pages 需要公开仓库，自选股名单和所有整理出的公开资讯会公开可查；如介意，请改用私有仓库 + 支持私有仓库的静态托管。
- 所有采集均为公开页面/公开接口的普通请求，已设置请求间隔；请勿把间隔改成 0 或高频轮询。
- 本项目只做公开信息整理与关键词规则归纳，不构成投资建议。股市有风险，投资需谨慎。
