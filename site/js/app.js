/* 瞰·清 · 自选股资讯台 — dependency-free front-end */
(function () {
  'use strict';

  const TABS = ['overview', 'stocks', 'news', 'industry', 'history'];
  const CATEGORY_LABELS = {
    announcement: '公告',
    financial_report: '财报/业绩',
    official_news: '官网新闻',
    media: '媒体报道',
    industry: '行业动态',
    policy: '政策动态',
    competitor: '对手动态',
  };
  const BIAS_LABELS = {
    positive: '潜在利好',
    negative: '潜在利空',
    watch: '待观察',
    neutral: '中性',
  };
  const CURRENCY_LABELS = { CNY: '元', HKD: '港元', USD: '美元' };
  const STANCE_CLASS = { 偏积极: 'positive', 偏谨慎: 'negative', 多空交织: 'watch', 中性: 'neutral' };
  const STOCK_CATEGORY_ORDER = ['announcement', 'financial_report', 'official_news', 'media', 'industry', 'policy', 'competitor'];
  const NEWS_CATEGORY_ORDER = ['announcement', 'financial_report', 'official_news', 'media', 'industry', 'policy', 'competitor'];
  const SOURCE_GROUP_ORDER = ['official', 'professional', 'fast', 'company'];
  const SOURCE_GROUP_LABELS = { official: '监管·证券官方', professional: '证券权威媒体', fast: '快讯·综合财经', company: '上市公司官网' };
  const FONT_KEY = 'zhiheng_font_size';
  const NEWS_PAGE_SIZE = 30;

  const state = {
    data: null,
    historyIndex: { entries: [] },
    tab: 'overview',
    selectedStock: null,
    stockFilter: 'all',
    roleFilter: 'all',
    newsCategory: 'all',
    newsStock: 'all',
    newsBias: 'all',
    newsSourceGroup: 'all',
    newsSourceSite: 'all',
    newsLimit: NEWS_PAGE_SIZE,
    industryGroup: null,
    historyDate: null,
    historyLoading: false,
    historyError: null,
    historyCache: {},
    lookup: {
      query: '',
      suggestions: [],
      suggestionState: 'idle',
      suggestionMessage: '',
      lastLoadedQuery: '',
      modal: null,
    },
    localWatchlist: [],
    hiddenSymbols: [],
    lastRenderedTab: '',
    lastRenderedStock: '',
  };

  const appEl = document.getElementById('app');
  const headerUpdate = document.getElementById('header-update');
  const headerUpdateText = document.getElementById('header-update-text');
  const lookupRoot = document.getElementById('lookup-root');

  /* ------------------------------------------------------------------
     Small utilities
     ------------------------------------------------------------------ */
  function esc(value) {
    return String(value == null ? '' : value).replace(/[&<>"']/g, function (ch) {
      return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[ch];
    });
  }

  function safeUrl(url) {
    if (!url) return '#';
    try {
      const parsed = new URL(String(url), window.location.href);
      if (parsed.protocol === 'http:' || parsed.protocol === 'https:') return parsed.href;
    } catch (err) { /* ignore */ }
    return '#';
  }

  function isNum(value) {
    return value !== null && value !== undefined && value !== '' && !Number.isNaN(Number(value));
  }

  function fmtNum(value, digits) {
    if (!isNum(value)) return '—';
    const d = digits === undefined ? 2 : digits;
    return Number(value).toLocaleString('zh-CN', { minimumFractionDigits: d, maximumFractionDigits: d });
  }

  function fmtSigned(value, digits) {
    if (!isNum(value)) return '—';
    const d = digits === undefined ? 2 : digits;
    const num = Number(value);
    const sign = num > 0 ? '+' : '';
    return sign + num.toLocaleString('zh-CN', { minimumFractionDigits: d, maximumFractionDigits: d });
  }

  function fmtPct(value) {
    if (!isNum(value)) return '—';
    const num = Number(value);
    return (num > 0 ? '+' : '') + num.toFixed(2) + '%';
  }

  function fmtBig(value) {
    if (!isNum(value)) return '—';
    const num = Number(value);
    const abs = Math.abs(num);
    const sign = num < 0 ? '-' : '';
    if (abs >= 1e12) return sign + (abs / 1e12).toFixed(2) + '万亿';
    if (abs >= 1e8) return sign + (abs / 1e8).toFixed(2) + '亿';
    if (abs >= 1e4) return sign + (abs / 1e4).toFixed(2) + '万';
    return sign + abs.toFixed(0);
  }

  function dirClass(value) {
    if (!isNum(value) || Number(value) === 0) return 'flat';
    return Number(value) > 0 ? 'up' : 'down';
  }

  function priceDigits(s) {
    const p = s && s.quote ? s.quote.price : null;
    return (s && s.asset_type === 'etf') || (isNum(p) && Math.abs(Number(p)) < 10) ? 3 : 2;
  }
  function fmtPrice(value, s) { return fmtNum(value, priceDigits(s)); }
  function isHolding(s) { return !!(s && s.role === 'holding'); }
  function roleLabel(s) { return (s && s.role_label) || (isHolding(s) ? '持仓' : '择机跟踪'); }
  function roleBadge(s) {
    return '<span class="role-badge ' + (isHolding(s) ? 'holding' : 'tracking') + '">' + esc(roleLabel(s)) + '</span>';
  }

  function parseDateParts(iso) {
    if (!iso) return null;
    const m = String(iso).match(/^(\d{4})-(\d{2})-(\d{2})(?:[T ](\d{2}):(\d{2}))?/);
    if (!m) return null;
    return { y: m[1], m: m[2], d: m[3], hh: m[4] || null, mm: m[5] || null, date: m[1] + '-' + m[2] + '-' + m[3] };
  }

  function fmtPublished(item) {
    const p = parseDateParts(item && item.published_at);
    if (!p) return '时间未标注';
    let text = p.y + '年' + p.m + '月' + p.d + '日';
    const timeMissing = !p.hh || !p.mm || (p.hh === '00' && p.mm === '00');
    if (!timeMissing && item.published_precision !== 'date') text += ' ' + p.hh + ':' + p.mm;
    if (item.date_note) text += '（' + item.date_note + '）';
    return text;
  }

  function fmtDateTime(iso) {
    const p = parseDateParts(iso);
    if (!p) return '时间未标注';
    let text = p.y + '-' + p.m + '-' + p.d;
    if (p.hh && p.mm && !(p.hh === '00' && p.mm === '00')) text += ' ' + p.hh + ':' + p.mm;
    return text;
  }

  function fmtShortDateTime(iso) {
    const p = parseDateParts(iso);
    if (!p) return '时间未标注';
    return p.m + '-' + p.d + (p.hh && p.mm ? ' ' + p.hh + ':' + p.mm : '');
  }

  function fmtFullDateCN(dateStr) {
    const p = parseDateParts(dateStr);
    return p ? p.y + '年' + p.m + '月' + p.d + '日' : String(dateStr || '');
  }

  function truncateText(text, max) {
    const s = String(text || '').replace(/\s+/g, ' ').trim();
    return s.length > max ? s.slice(0, max - 1) + '…' : s;
  }

  function currencyLabel(code) {
    return CURRENCY_LABELS[code] || '元';
  }

  function chipBias(bias, label) {
    const key = ['positive', 'negative', 'watch', 'neutral'].includes(bias) ? bias : 'neutral';
    const text = label || BIAS_LABELS[key];
    const prefix = key === 'positive' ? '▲ ' : key === 'negative' ? '▼ ' : key === 'watch' ? '◷ ' : '• ';
    return '<span class="chip chip-' + key + '">' + prefix + esc(text) + '</span>';
  }

  function chipStance(stance) {
    const cls = STANCE_CLASS[stance] || 'neutral';
    return '<span class="chip chip-' + cls + '">' + esc(stance || '中性') + '</span>';
  }

  function staleChip(isStale, text) {
    return isStale ? '<span class="chip chip-stale">' + esc(text || '沿用上次成功数据') + '</span>' : '';
  }

  function runStatusText(status) {
    if (status === 'ok') return '全部数据源正常';
    if (status === 'partial') return '部分数据源未更新';
    if (status === 'failed') return '更新失败，展示上次成功报告';
    return '状态未知';
  }

  function externalLink(url, label, cls) {
    const href = safeUrl(url);
    return '<a' + (cls ? ' class="' + cls + '"' : '') + ' href="' + href + '" target="_blank" rel="noopener noreferrer">' + label + '</a>';
  }

  /* ------------------------------------------------------------------
     Sparkline & price chart (pure SVG, no libraries)
     ------------------------------------------------------------------ */
  function sparklineSvg(history) {
    const rows = (history || []).filter(function (r) { return r && isNum(r.close); }).slice(-30);
    if (rows.length < 2) return '<div class="muted small" style="padding-top:18px">暂无走势数据</div>';
    const w = 240, h = 56, pad = 5;
    const closes = rows.map(function (r) { return Number(r.close); });
    const min = Math.min.apply(null, closes);
    const max = Math.max.apply(null, closes);
    const range = max - min || 1;
    const points = closes.map(function (c, i) {
      const x = pad + (i / (closes.length - 1)) * (w - pad * 2);
      const y = h - pad - ((c - min) / range) * (h - pad * 2);
      return [x, y];
    });
    const line = points.map(function (p, i) { return (i ? 'L' : 'M') + p[0].toFixed(1) + ' ' + p[1].toFixed(1); }).join(' ');
    const area = line + ' L' + (w - pad) + ' ' + (h - pad) + ' L' + pad + ' ' + (h - pad) + ' Z';
    const up = closes[closes.length - 1] >= closes[0];
    const color = up ? '#b8372a' : '#177553';
    return '<svg viewBox="0 0 ' + w + ' ' + h + '" preserveAspectRatio="none" aria-hidden="true" focusable="false">' +
      '<path d="' + area + '" fill="' + color + '" fill-opacity="0.09"></path>' +
      '<path d="' + line + '" fill="none" stroke="' + color + '" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" vector-effect="non-scaling-stroke"></path>' +
      '</svg>';
  }

  function priceChartSvg(history, gradientId) {
    const rows = (history || []).filter(function (r) { return r && isNum(r.close) && r.date; }).slice(-60);
    if (rows.length < 2) {
      return '<div class="empty"><strong>暂无可用历史行情</strong>历史行情本次获取失败，且暂无缓存数据。</div>';
    }
    const gid = gradientId || 'priceAreaFill';
    const w = 600, h = 200, padX = 4, padY = 8;
    const closes = rows.map(function (r) { return Number(r.close); });
    const rawMin = Math.min.apply(null, closes);
    const rawMax = Math.max.apply(null, closes);
    const pad = (rawMax - rawMin || rawMax * 0.02 || 1) * 0.08;
    const min = rawMin - pad;
    const max = rawMax + pad;
    const range = max - min || 1;
    const points = closes.map(function (c, i) {
      const x = padX + (rows.length === 1 ? 0 : (i / (rows.length - 1)) * (w - padX * 2));
      const y = h - padY - ((c - min) / range) * (h - padY * 2);
      return [x, y];
    });
    const line = points.map(function (p, i) { return (i ? 'L' : 'M') + p[0].toFixed(1) + ' ' + p[1].toFixed(1); }).join(' ');
    const area = line + ' L' + (w - padX) + ' ' + (h - padY) + ' L' + padX + ' ' + (h - padY) + ' Z';
    const up = closes[closes.length - 1] >= closes[0];
    const color = up ? '#b8372a' : '#177553';
    let grid = '';
    for (let i = 0; i <= 3; i += 1) {
      const y = padY + (i / 3) * (h - padY * 2);
      grid += '<line x1="0" y1="' + y.toFixed(1) + '" x2="' + w + '" y2="' + y.toFixed(1) + '" stroke="#e6dfd1" stroke-width="1" vector-effect="non-scaling-stroke"></line>';
    }
    return '<svg class="price-chart-svg" viewBox="0 0 ' + w + ' ' + h + '" preserveAspectRatio="none" role="img" aria-label="近' + rows.length + '个交易日收盘价走势">' +
      '<defs><linearGradient id="' + gid + '" x1="0" y1="0" x2="0" y2="1">' +
      '<stop offset="0%" stop-color="' + color + '" stop-opacity="0.22"></stop>' +
      '<stop offset="100%" stop-color="' + color + '" stop-opacity="0.015"></stop>' +
      '</linearGradient></defs>' +
      grid +
      '<path d="' + area + '" fill="url(#' + gid + ')"></path>' +
      '<path d="' + line + '" fill="none" stroke="' + color + '" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round" vector-effect="non-scaling-stroke"></path>' +
      '</svg>';
  }

  function chartStats(history, s) {
    const rows = (history || []).filter(function (r) { return r && isNum(r.close) && r.date; }).slice(-60);
    if (rows.length < 2) return '';
    let hi = rows[0], lo = rows[0];
    rows.forEach(function (r) {
      if (Number(r.close) > Number(hi.close)) hi = r;
      if (Number(r.close) < Number(lo.close)) lo = r;
    });
    const first = Number(rows[0].close);
    const last = Number(rows[rows.length - 1].close);
    const pct = first ? ((last / first - 1) * 100) : 0;
    return '<div class="chart-stats">' +
      '<span>区间最高 <b>' + fmtPrice(hi.close, s) + '</b>（' + esc(String(hi.date).slice(5)) + '）</span>' +
      '<span>区间最低 <b>' + fmtPrice(lo.close, s) + '</b>（' + esc(String(lo.date).slice(5)) + '）</span>' +
      '<span>区间累计 <b class="' + dirClass(pct) + '">' + fmtPct(pct) + '</b></span>' +
      '<span>交易日 <b>' + rows.length + '</b> 个（' + esc(rows[0].date) + ' 至 ' + esc(rows[rows.length - 1].date) + '）</span>' +
      '</div>';
  }

  /* ------------------------------------------------------------------
     Banner & header
     ------------------------------------------------------------------ */
  function updateHeader() {
    const data = state.data;
    if (!data) {
      headerUpdateText.textContent = '正在读取数据…';
      return;
    }
    const run = data.run || {};
    const last = run.last_success_label || data.generated_label || '暂无成功记录';
    headerUpdate.classList.remove('is-partial', 'is-failed', 'is-ok');
    if (run.status === 'failed') {
      headerUpdate.classList.add('is-failed');
      headerUpdateText.textContent = '更新失败 · 上次成功 ' + fmtShortDateTime(last);
    } else if (run.status === 'partial') {
      headerUpdate.classList.add('is-partial');
      headerUpdateText.textContent = '部分更新 · ' + fmtShortDateTime(last);
    } else {
      headerUpdate.classList.add('is-ok');
      headerUpdateText.textContent = '已更新 ' + fmtShortDateTime(last) + '（北京时间）';
    }
  }

  function statusBanner(data) {
    const run = data.run || {};
    const status = data.status || {};
    const issues = status.issues || [];
    const last = run.last_success_label || data.generated_label;
    const attempt = run.attempted_label || fmtShortDateTime(run.attempted_at);
    if (run.status === 'failed') {
      const detail = last
        ? '展示最近一次成功报告：' + esc(last) + '（北京时间）· 最近尝试：' + esc(attempt)
        : '暂无成功更新记录，页面不会使用虚构数据替代。最近尝试：' + esc(attempt);
      return '<div class="status-banner is-failed" role="status"><span class="banner-icon" aria-hidden="true">!</span><div><strong>本次自动更新未成功，当前不是最新数据</strong><span class="banner-detail">' + detail + '</span></div></div>';
    }
    if (run.status === 'partial' || issues.length) {
      const detail = '完整更新时间：' + esc(last || data.generated_label) + '（北京时间）· 共 ' + esc(String(issues.length)) + ' 项数据源未更新，相关板块保留上次成功数据并已标注。';
      return '<div class="status-banner is-partial" role="status"><span class="banner-icon" aria-hidden="true">!</span><div><strong>部分数据源本次未更新</strong><span class="banner-detail">' + detail + '</span></div></div>';
    }
    return '<div class="status-banner is-ok" role="status"><span class="banner-icon" aria-hidden="true">✓</span><div><strong>数据已更新：' + esc(data.generated_label || last) + '（北京时间）· ' + esc(data.slot || run.slot || '') + '</strong>' +
      '<span class="banner-detail">全部数据源本次正常 · 自动更新：每天 08:00 / 18:00（北京时间）</span></div></div>';
  }

  /* ------------------------------------------------------------------
     Overview tab
     ------------------------------------------------------------------ */
  function renderIndicesSection(indices) {
    const list = indices || [];
    const cards = list.map(function (idx) {
      const hasPrice = isNum(idx.price);
      const dir = dirClass(idx.change_pct);
      const stale = !!idx.stale;
      const metaTime = stale
        ? '上次成功 ' + fmtShortDateTime(idx.last_success_at)
        : '截至 ' + fmtShortDateTime(idx.as_of);
      return '<div class="card index-card">' +
        '<div class="index-name"><span>' + esc(idx.name || idx.code || '指数') + '</span>' + staleChip(stale, '上次数据') + '</div>' +
        '<div class="index-price ' + dir + '">' + (hasPrice ? fmtNum(idx.price) : '—') + '</div>' +
        '<div class="index-change ' + dir + '"><span>' + fmtSigned(idx.change) + '</span><span>' + fmtPct(idx.change_pct) + '</span></div>' +
        '<div class="index-meta">' + esc(metaTime) + (idx.source ? ' · ' + esc(idx.source) : '') + '</div>' +
        '</div>';
    }).join('');
    return '<section class="section">' +
      '<div class="section-head"><div><div class="section-kicker">Market · 大盘温度</div><h2 class="section-title">主要指数</h2></div>' +
      '<p class="section-note">红涨绿跌 · 行情时间以数据源为准</p></div>' +
      (cards ? '<div class="indices-grid">' + cards + '</div>' : '<div class="card empty"><strong>暂无指数行情</strong>本次指数数据获取失败，且没有历史缓存。</div>') +
      '</section>';
  }

  function renderBulletsSection(bullets, title, kicker) {
    const items = bullets || [];
    const body = items.map(function (b, index) {
      const url = safeUrl(b.url || b.pdf_url);
      const stockChip = b.stock_name ? '<span class="chip chip-stock">' + esc(b.stock_name) + '</span>' : '';
      const catChip = '<span class="chip chip-cat">' + esc(b.category_label || CATEGORY_LABELS[b.category] || '资讯') + '</span>';
      return '<div class="bullet-item">' +
        '<div class="bullet-rank">' + String(index + 1).padStart(2, '0') + '</div>' +
        '<div class="bullet-main">' +
        '<a class="bullet-title" href="' + url + '" target="_blank" rel="noopener noreferrer">' + esc(b.title || '未命名资讯') + '</a>' +
        '<div class="bullet-meta">' + stockChip + catChip + '<span>来源：' + esc(b.source || '未标注') + '</span><span>' + esc(fmtPublished(b)) + '</span>' +
        '<a href="' + url + '" target="_blank" rel="noopener noreferrer">查看页面 ↗</a></div>' +
        '</div>' +
        '<div class="bullet-side">' + chipBias(b.bias, b.bias_label) + '</div>' +
        '</div>';
    }).join('');
    return '<section class="section" id="daily-bullets">' +
      '<div class="section-head"><div><div class="section-kicker">' + esc(kicker || 'Daily Brief') + '</div><h2 class="section-title">' + esc(title || '今日要点') + '</h2></div>' +
      '<div class="section-head-side"><p class="section-note">按公开信息的关注度与时效综合排序，点击标题看原文</p>' +
      '<button type="button" class="section-link" data-action="open-news-all">查看全部整理资讯 →</button></div></div>' +
      (items.length ? '<div class="card bullets-card">' + body + '</div>' : '<div class="card empty"><strong>本次暂无要点</strong>未获取到可用的最新资讯，请查看数据说明或稍后再试。</div>') +
      '</section>';
  }

  function renderWatchGrid(stocks) {
    const list = stocks || [];
    const held = list.filter(isHolding);
    const tracking = list.filter(function (s) { return !isHolding(s); });
    function cardHtml(s) {
      const q = s.quote || {};
      const dir = dirClass(q.change_pct);
      const hasPrice = isNum(q.price);
      const stance = (s.analysis || {}).stance || '中性';
      const total = (s.items || []).length;
      const tone = isHolding(s) ? 'is-holding' : 'is-tracking';
      return '<button type="button" class="watch-card ' + tone + '" data-action="open-stock" data-symbol="' + esc(s.symbol) + '" aria-label="查看' + esc(s.name) + '行情与资讯">' +
        '<div class="watch-top"><span class="watch-name">' + esc(s.name) + '</span><span class="watch-top-meta">' + roleBadge(s) + '<span class="watch-code">' + esc(s.symbol) + '</span></span></div>' +
        '<div class="watch-price-row">' +
        (hasPrice ? '<span class="watch-price ' + dir + '">' + fmtPrice(q.price, s) + '</span><span class="watch-pct ' + dir + '">' + fmtPct(q.change_pct) + '</span>' : '<span class="muted">暂无行情</span>') +
        staleChip(!!q.stale, '上次行情') +
        '</div>' +
        '<div class="watch-spark">' + sparklineSvg(s.history) + '</div>' +
        '<div class="watch-foot"><span>资讯 ' + total + ' 条 · <span class="watch-stance">规则观点：' + esc(stance) + '</span></span><strong>查看详情 →</strong></div>' +
        '</button>';
    }
    function groupHtml(title, kicker, items, tone) {
      if (!items.length) return '';
      return '<div class="watch-group ' + tone + '">' +
        '<div class="watch-group-head">' +
        '<div class="watch-group-title"><span class="role-badge ' + tone.replace('is-', '') + '">' + esc(kicker) + '</span><h3>' + esc(title) + '</h3></div>' +
        '<span class="watch-group-count">' + items.length + ' 只</span></div>' +
        '<div class="watch-grid">' + items.map(cardHtml).join('') + '</div>' +
        '</div>';
    }
    return '<section class="section">' +
      '<div class="section-head"><div><div class="section-kicker">Watchlist · 重点盯盘</div><h2 class="section-title">我的持仓与择机跟踪</h2></div>' +
      '<button type="button" class="section-link" data-action="go-tab" data-tab-target="stocks">查看每只股票详情 →</button></div>' +
      (held.length ? groupHtml('持仓 · 每天重点看', '持仓', held, 'is-holding') : '') +
      (tracking.length ? groupHtml('择机买入 · 密切跟踪', '择机跟踪', tracking, 'is-tracking') : '') +
      (!held.length && !tracking.length ? '<div class="card empty"><strong>还没有自选股</strong>请在 config/stocks.json 中添加股票后重新运行更新脚本。</div>' : '') +
      '</section>';
  }

  function evidenceBlock(basis) {
    const b = basis;
    if (!b) {
      return '<div class="evidence"><span class="evidence-meta">本条暂未附原文链接，请以公司公告及数据源原文为准。</span></div>';
    }
    const href = safeUrl(b.url);
    const metaParts = [b.source || '来源未标注', fmtPublished(b)];
    if (b.category_label) metaParts.push(b.category_label);
    if (b.competitor) metaParts.push('对手：' + b.competitor);
    return '<div class="evidence">' +
      '<a href="' + href + '" target="_blank" rel="noopener noreferrer">' + esc(b.title || '查看原文') + ' ↗</a>' +
      '<span class="evidence-meta">' + esc(metaParts.join(' · ')) + '</span>' +
      '</div>';
  }

  function factorItemsHtml(factors, kind, opts) {
    const list = factors || [];
    if (!list.length) {
      const emptyText = kind === 'positive' ? '当前规则未识别出潜在利好线索。' : (kind === 'negative' ? '当前规则未识别出潜在利空线索。' : '当前没有额外需要持续关注的事项。');
      return '<p class="col-empty">' + emptyText + '</p>';
    }
    return list.map(function (f) {
      const stockLine = (opts && opts.showStock && f.stock_name)
        ? '<span class="chip chip-stock">' + esc(f.stock_name) + '</span>'
        : '';
      return '<div class="factor-item">' +
        '<div class="factor-item-top">' + stockLine + '<span class="strength">力度：' + esc(f.strength || '一般') + '</span></div>' +
        '<p class="factor-text">' + esc(f.text || '') + '</p>' +
        evidenceBlock((f.basis && f.basis[0]) || null) +
        '</div>';
    }).join('');
  }

  function renderFactorBlock(title, kind, factors, showStock) {
    const list = factors || [];
    return '<div class="factor-block">' +
      '<div class="factor-block-head"><span class="factor-dot ' + kind + '"></span><h3 class="factor-block-title ' + kind + '">' + esc(title) + '</h3><span class="factor-count">' + list.length + ' 条</span></div>' +
      factorItemsHtml(list, kind, { showStock: showStock }) +
      '</div>';
  }

  function renderFactorsSection(overview) {
    const pos = overview.positive_factors || [];
    const neg = overview.negative_factors || [];
    const os = overview.stats || {};
    const posTotal = Math.max(pos.length, Number(os.positive_factors || 0));
    const negTotal = Math.max(neg.length, Number(os.negative_factors || 0));
    return '<section class="section" id="factors">' +
      '<div class="section-head"><div><div class="section-kicker">Catalysts & Risks</div><h2 class="section-title">潜在利好与利空因素</h2></div>' +
      '<p class="section-note">规则化归纳，每条附判断依据；属于分析判断，不构成买卖指令</p></div>' +
      '<div class="two-col">' +
      '<div class="card factor-section" id="factors-positive"><div class="factor-head"><span class="factor-dot positive"></span><h3 class="factor-title positive">潜在利好因素</h3><span class="factor-count">展示 ' + Math.min(posTotal, 8) + ' / ' + posTotal + ' 条</span></div>' +
      '<p class="factor-sub">根据标题/摘要中的增持回购、分红、业绩增长、订单合作、政策支持等关键词识别。</p>' +
      factorItemsHtml(pos.slice(0, 8), 'positive', { showStock: true }) + '</div>' +
      '<div class="card factor-section" id="factors-negative"><div class="factor-head"><span class="factor-dot negative"></span><h3 class="factor-title negative">潜在利空因素</h3><span class="factor-count">展示 ' + Math.min(negTotal, 8) + ' / ' + negTotal + ' 条</span></div>' +
      '<p class="factor-sub">根据减持、业绩下滑、监管处罚、诉讼、停产、资产减值、质押担保等关键词识别；公告和媒体报道都会扫描。</p>' +
      factorItemsHtml(neg.slice(0, 8), 'negative', { showStock: true }) + '</div>' +
      '</div></section>';
  }

  function renderEventsSection(events, title, kicker) {
    const list = events || [];
    const body = list.map(function (ev) {
      const p = parseDateParts(ev.published_at);
      const dateBadge = p
        ? '<div class="event-date"><b>' + p.m + '月' + p.d + '日</b><small>' + p.y + '</small></div>'
        : '<div class="event-date"><b>日期</b><small>未标注</small></div>';
      const stockChip = ev.stock_name ? '<span class="chip chip-stock">' + esc(ev.stock_name) + '</span>' : '';
      const eventChip = '<span class="chip chip-watch">' + esc(ev.event_label || ev.event_type || '重要事项') + '</span>';
      const url = safeUrl(ev.url || ev.pdf_url);
      return '<div class="event-row">' + dateBadge +
        '<div><a class="event-title" href="' + url + '" target="_blank" rel="noopener noreferrer">' + esc(ev.title || '未命名公告') + '</a>' +
        '<div class="event-meta">' + stockChip + eventChip + '<span>来源：' + esc(ev.source || '未标注') + '</span><span>' + esc(fmtPublished(ev)) + '</span></div>' +
        '</div></div>';
    }).join('');
    return '<section class="section">' +
      '<div class="section-head"><div><div class="section-kicker">' + esc(kicker || 'Watch Next') + '</div><h2 class="section-title">' + esc(title || '值得持续关注的重要事件') + '</h2></div>' +
      '<p class="section-note">来自交易所公告与定期报告，按时间由近到远排列</p></div>' +
      (list.length ? '<div class="card events-card">' + body + '</div>' : '<div class="card empty"><strong>暂无待跟踪事件</strong>最近没有识别到需要持续关注的公告事项。</div>') +
      '</section>';
  }

  function renderDataNotes(data) {
    const status = data.status || {};
    const sources = status.sources || [];
    const issues = status.issues || [];
    const sourceRows = sources.map(function (src) {
      return '<div class="source-row"><span class="source-name"><span class="source-dot ' + (src.ok ? '' : 'off') + '"></span>' + esc(src.name) + '</span>' +
        '<span class="source-time">' + (src.ok ? '本次成功' : '未更新') + (src.last_success_at ? ' · ' + esc(fmtShortDateTime(src.last_success_at)) : '') + '</span></div>';
    }).join('');
    const issuesHtml = issues.length
      ? '<ul class="issues-list">' + issues.slice(0, 12).map(function (issue) {
        return '<li><strong>' + esc(issue.scope || '系统') + ' / ' + esc(issue.source || '') + '：</strong>' + esc(issue.message || '') + '</li>';
      }).join('') + '</ul>' + (issues.length > 12 ? '<p class="small muted">仅展示前 12 项，共 ' + issues.length + ' 项。</p>' : '')
      : '';
    return '<section class="section"><div class="card data-notes">' +
      '<div class="section-kicker">Data & Sources</div><h3>数据从哪里来、怎么看</h3>' +
      '<p class="small muted" style="margin:0;line-height:1.75">行情来自腾讯行情（备用东方财富、Yahoo Finance）；公告与财报来自巨潮资讯网（港交所披露易、SEC EDGAR 作为境外市场通道）；公司新闻来自上市公司官网；媒体报道、行业与政策动态来自东方财富公开资讯搜索，并直达证监会官网、上交所、深交所、北交所、中国投资者网、中国政府网、中证网、上海证券报·中国证券网、证券时报网、财联社、第一财经、每日经济新闻等公开页面。所有资讯均保留发布时间、来源、原文链接与来源网站链接，便于溯源验证。</p>' +
      '<div class="source-grid">' + sourceRows + '</div>' + issuesHtml +
      '<p class="disclaimer-text">' + esc(data.disclaimer || '本网站仅整理公开信息，不构成投资建议。') + '</p>' +
      '<p class="disclaimer-text" style="border-top:0;padding-top:4px;margin-top:4px">更新机制：每天北京时间 08:00、18:00 自动采集；如果某个数据源失败，页面保留最近一次成功数据并标注“沿用上次成功数据”，不会用虚构数据替代。规则分析只基于标题与摘要关键词，不能替代阅读公告原文和专业判断。</p>' +
      '</div></section>';
  }

  function renderOverview() {
    const d = state.data;
    const o = d.overview || {};
    const stats = o.stats || {};
    const ds = o.daily_summary || {};
    const run = d.run || {};
    const dateText = d.report_date_label || fmtFullDateCN(d.report_date) || '';
    const slots = [d.report_date_label ? dateText : '', d.slot || run.slot || ''].filter(Boolean).join(' · ');
    const stocks = d.stocks || [];
    const totalStocks = stats.watch_count != null ? stats.watch_count : stocks.length;
    const heldCount = stats.holding_count != null ? stats.holding_count : stocks.filter(isHolding).length;
    const trackingCount = stats.tracking_count != null ? stats.tracking_count : Math.max(totalStocks - heldCount, 0);
    return '<div class="tab-panel">' +
      '<div class="wrap">' +
      statusBanner(d) +
      '<section class="overview-hero">' +
      '<div class="hero-grid">' +
      '<div><div class="hero-kicker">Daily Briefing · 每日公开信息简报</div>' +
      '<div class="hero-date">' + esc(slots || dateText) + '</div>' +
      '<h1 class="hero-title">今日资讯总览</h1>' +
      '<p class="hero-headline">' + esc(ds.headline || '今日公开信息已整理完成，请查看下方要点。') + '</p>' +
      '<div class="hero-foot"><span>生成时间：' + esc(d.generated_label || '—') + '（北京时间）</span><span>下一次自动更新：每天 08:00 / 18:00</span></div>' +
      '<div class="hero-quick-row">' +
      '<button type="button" class="hero-quick-link" data-action="scroll-to" data-target-id="daily-bullets">先看今日要点 ↓</button>' +
      '<button type="button" class="hero-quick-link" data-action="open-news-all">看全部整理资讯 →</button>' +
      '</div>' +
      '</div>' +
      '<div class="hero-stats">' +
      '<button type="button" class="hero-stat is-clickable is-holding" data-action="open-stocks-role" data-role="holding" aria-label="查看 ' + esc(String(heldCount)) + ' 只持仓股票"><b>' + esc(String(heldCount)) + '</b><span>持仓 · 重点盯（只）</span></button>' +
      '<button type="button" class="hero-stat is-clickable is-tracking" data-action="open-stocks-role" data-role="tracking" aria-label="查看 ' + esc(String(trackingCount)) + ' 只择机跟踪股票"><b>' + esc(String(trackingCount)) + '</b><span>择机跟踪（只）</span></button>' +
      '<button type="button" class="hero-stat is-clickable" data-action="open-news-all" aria-label="查看今日全部整理资讯"><b>' + esc(String(stats.total_items != null ? stats.total_items : 0)) + '</b><span>今日整理资讯（条）</span></button>' +
      '<button type="button" class="hero-stat is-clickable is-up" data-action="scroll-to" data-target-id="factors" data-flash-id="factors-positive" aria-label="查看潜在利好线索"><b>' + esc(String(stats.positive_factors != null ? stats.positive_factors : 0)) + '</b><span>潜在利好线索</span></button>' +
      '<button type="button" class="hero-stat is-clickable is-down" data-action="scroll-to" data-target-id="factors" data-flash-id="factors-negative" aria-label="查看潜在利空线索"><b>' + esc(String(stats.negative_factors != null ? stats.negative_factors : 0)) + '</b><span>潜在利空线索</span></button>' +
      '<button type="button" class="hero-stat is-clickable" data-action="open-stocks-role" data-role="all" aria-label="查看全部 ' + esc(String(totalStocks)) + ' 只自选股"><b>' + esc(String(totalStocks)) + '</b><span>自选股合计（只）</span></button>' +
      '</div>' +
      '</div></section>' +
      renderWatchGrid(d.stocks) +
      renderIndicesSection(d.indices) +
      renderBulletsSection(ds.bullets, '今日重要资讯摘要', 'Today\'s Brief') +
      renderFactorsSection(o) +
      renderEventsSection(o.events, '值得持续关注的重要事件', 'Watch Next') +
      renderDataNotes(d) +
      '</div></div>';
  }

  /* ------------------------------------------------------------------
     Stocks tab
     ------------------------------------------------------------------ */
  function stockNavButton(s, activeSymbol) {
    const q = s.quote || {};
    const dir = dirClass(q.change_pct);
    const hasPrice = isNum(q.price);
    return '<button type="button" class="stock-nav-btn ' + (isHolding(s) ? 'is-holding ' : 'is-tracking ') + (s.symbol === activeSymbol ? 'is-active' : '') + '" data-action="select-stock" data-symbol="' + esc(s.symbol) + '" aria-pressed="' + (s.symbol === activeSymbol ? 'true' : 'false') + '">' +
      '<span class="stock-nav-main"><span class="stock-nav-name">' + esc(s.name) + '</span><span class="stock-nav-code">' + roleBadge(s) + ' ' + esc(s.symbol) + '</span></span>' +
      '<span class="stock-nav-quote"><span class="stock-nav-price ' + dir + '">' + (hasPrice ? fmtPrice(q.price, s) : '—') + '</span><span class="stock-nav-pct ' + dir + '">' + (hasPrice ? fmtPct(q.change_pct) : '暂无') + '</span></span>' +
      '</button>';
  }

  function metricsGrid(s) {
    const q = s.quote || {};
    const ccy = currencyLabel(s.currency);
    const unit = q.volume_unit || (s.market === 'CN' ? '手' : '股');
    const items = [
      ['昨收', isNum(q.prev_close) ? fmtPrice(q.prev_close, s) : '—'],
      ['今开', isNum(q.open) ? fmtPrice(q.open, s) : '—'],
      ['最高', isNum(q.high) ? fmtPrice(q.high, s) : '—'],
      ['最低', isNum(q.low) ? fmtPrice(q.low, s) : '—'],
      ['成交量', isNum(q.volume) ? fmtBig(q.volume) + (unit || '') : '—'],
      ['成交额', isNum(q.amount) ? fmtBig(q.amount) + ccy : '—'],
      ['换手率', isNum(q.turnover_pct) ? Number(q.turnover_pct).toFixed(2) + '%' : '—'],
      ['振幅', (isNum(q.high) && isNum(q.low) && isNum(q.prev_close) && Number(q.prev_close) !== 0)
        ? ((Number(q.high) - Number(q.low)) / Number(q.prev_close) * 100).toFixed(2) + '%' : '—'],
      ['市盈率', isNum(q.pe) ? fmtNum(q.pe) : '—'],
      ['市净率', isNum(q.pb) ? fmtNum(q.pb) : '—'],
      ['总市值', isNum(q.market_cap) ? fmtBig(q.market_cap) + ccy : '—'],
      ['市场', s.asset_type === 'etf' ? 'A股ETF' : s.market === 'CN' ? 'A股' : s.market === 'HK' ? '港股' : s.market === 'US' ? '美股' : (s.market || '—')],
    ];
    return '<div class="metrics-grid">' + items.map(function (m) {
      return '<div class="metric"><span>' + esc(m[0]) + '</span><b>' + esc(m[1]) + '</b></div>';
    }).join('') + '</div>';
  }

  function renderStockQuote(s) {
    const q = s.quote || {};
    const ccy = currencyLabel(s.currency);
    if (!isNum(q.price)) {
      return '<div class="quote-price muted" style="font-size:1.6rem">暂无行情</div><div class="quote-asof">本次行情获取失败，暂无历史成功数据</div>';
    }
    const dir = dirClass(q.change_pct);
    const staleText = q.stale ? ' · 展示上次成功行情（' + fmtDateTime(q.last_success_at || q.last_attempt_at) + '）' : '';
    return '<div class="quote-price ' + dir + '">' + fmtPrice(q.price, s) + '<small>' + esc(ccy) + '</small></div>' +
      '<div class="quote-change ' + dir + '">' + fmtSigned(q.change, priceDigits(s)) + ' ' + esc(ccy) + ' · ' + fmtPct(q.change_pct) + '</div>' +
      '<div class="quote-asof">行情时间：' + esc(fmtDateTime(q.as_of)) + esc(staleText) + '</div>';
  }

  /* ------------------------------------------------------------------
     Technical analysis card (Dow Theory + Elliott Wave helper)
     ------------------------------------------------------------------ */
  function technicalChartSvg(t, s) {
    const rows = t.rows.slice(-60);
    if (rows.length < 2) return '';
    const offset = t.rows.length - rows.length;
    const ma20 = t.ma20Series.slice(offset);
    const ma60 = t.ma60Series.slice(offset);
    const compact = typeof window !== 'undefined' && !!(window.matchMedia && window.matchMedia('(max-width: 720px)').matches);
    const w = compact ? 430 : 640;
    const h = compact ? 300 : 260;
    const padL = compact ? 8 : 10;
    const padR = compact ? 104 : 82;
    const padT = 18, padB = 24;
    const labelOffset = compact ? 17 : 18;
    const labelFont = compact ? 12.5 : 10.5;
    const pivotR = compact ? 9.5 : 9;
    const pivotFont = compact ? 12.5 : 10.5;
    const strokePrice = compact ? 2.7 : 2.1;
    const strokeMa20 = compact ? 2.3 : 1.9;
    const strokeMa60 = compact ? 2.1 : 1.8;
    const plotW = w - padL - padR;
    const plotH = h - padT - padB;
    const baseY = padT + plotH;
    const price = t.price;
    const digits = priceDigits(s);
    const plotLevels = [];
    if (t.levels.supports[0]) plotLevels.push({ price: t.levels.supports[0].price, label: 'S1' });
    if (t.levels.resistances[0]) plotLevels.push({ price: t.levels.resistances[0].price, label: 'R1' });
    const visibleLevels = plotLevels.filter(function (lv) { return lv.price >= price * 0.8 && lv.price <= price * 1.2; });
    const vals = rows.map(function (r) { return r.close; })
      .concat(ma20.filter(isNum), ma60.filter(isNum), visibleLevels.map(function (lv) { return lv.price; }));
    let min = Math.min.apply(null, vals);
    let max = Math.max.apply(null, vals);
    const pad = (max - min || max * 0.02 || 1) * 0.08;
    min -= pad;
    max += pad;
    const range = max - min || 1;
    function xAt(i) { return padL + (rows.length === 1 ? 0 : (i / (rows.length - 1)) * plotW); }
    function yAt(v) { return padT + ((max - v) / range) * plotH; }
    function pathOf(values) {
      let d = '';
      let started = false;
      values.forEach(function (v, i) {
        if (isNum(v)) {
          d += (started ? ' L' : 'M') + xAt(i).toFixed(1) + ' ' + yAt(Number(v)).toFixed(1);
          started = true;
        } else {
          started = false;
        }
      });
      return d;
    }
    const priceVals = rows.map(function (r) { return r.close; });
    const priceLine = pathOf(priceVals);
    const ma20Line = pathOf(ma20);
    const ma60Line = pathOf(ma60);
    const area = priceLine + ' L' + xAt(rows.length - 1).toFixed(1) + ' ' + baseY.toFixed(1) + ' L' + xAt(0).toFixed(1) + ' ' + baseY.toFixed(1) + ' Z';
    let grid = '';
    const levelYs = visibleLevels.map(function (lv) { return yAt(lv.price); });
    for (let i = 0; i <= 3; i += 1) {
      const y = padT + (i / 3) * plotH;
      const val = max - (i / 3) * range;
      const collide = levelYs.some(function (ly) { return Math.abs(y - ly) < 15; });
      grid += '<line x1="' + padL + '" y1="' + y.toFixed(1) + '" x2="' + (w - padR) + '" y2="' + y.toFixed(1) + '" stroke="#e6dfd1" stroke-width="1"></line>' +
        (collide ? '' : '<text x="' + (w - padR + labelOffset) + '" y="' + (y + (compact ? 4.2 : 3.5)).toFixed(1) + '" fill="#6f7b75" font-size="' + labelFont + '">' + esc(fmtNum(val, digits)) + '</text>');
    }
    const levelSvg = visibleLevels.map(function (lv) {
      const yy = yAt(lv.price);
      return '<line x1="' + padL + '" y1="' + yy.toFixed(1) + '" x2="' + (w - padR) + '" y2="' + yy.toFixed(1) + '" stroke="#a9854a" stroke-width="1.1" stroke-dasharray="4 4"></line>' +
        '<text x="' + (w - padR + labelOffset) + '" y="' + (yy + (compact ? 4.2 : 3.5)).toFixed(1) + '" fill="#98763b" font-size="' + labelFont + '" font-weight="700" paint-order="stroke" stroke="#f8f3e9" stroke-width="3">' + lv.label + ' ' + esc(fmtNum(lv.price, digits)) + '</text>';
    }).join('');
    const pivotSvg = (t.wave.points || []).map(function (p) {
      const i = p.index - offset;
      if (i < 0 || i >= rows.length) return '';
      const cx = xAt(i);
      const cy = yAt(p.price);
      const fill = p.type === 'H' ? '#b8372a' : '#177553';
      return '<g class="tech-pivot">' +
        '<circle cx="' + cx.toFixed(1) + '" cy="' + cy.toFixed(1) + '" r="' + pivotR + '" fill="' + fill + '" stroke="#fffdf8" stroke-width="1.5"></circle>' +
        '<text x="' + cx.toFixed(1) + '" y="' + (cy + 0.5).toFixed(1) + '" text-anchor="middle" dominant-baseline="central" font-size="' + pivotFont + '" font-weight="700" fill="#fff">' + p.label + '</text>' +
        '</g>';
    }).join('');
    return '<svg class="tech-chart-svg" viewBox="0 0 ' + w + ' ' + h + '" role="img" aria-label="技术面标注图：收盘价、MA20、MA60、波段高低点和支撑压力位">' +
      '<defs><linearGradient id="techAreaFill" x1="0" y1="0" x2="0" y2="1">' +
      '<stop offset="0%" stop-color="#2d6f5d" stop-opacity="0.16"></stop>' +
      '<stop offset="100%" stop-color="#2d6f5d" stop-opacity="0.01"></stop>' +
      '</linearGradient></defs>' +
      grid +
      '<path d="' + area + '" fill="url(#techAreaFill)"></path>' +
      (ma60Line ? '<path class="tech-line tech-line-ma60" d="' + ma60Line + '" pathLength="1" fill="none" stroke="#a9854a" stroke-width="' + strokeMa60 + '" stroke-linecap="round" stroke-linejoin="round"></path>' : '') +
      (ma20Line ? '<path class="tech-line tech-line-ma20" d="' + ma20Line + '" pathLength="1" fill="none" stroke="#2d6f5d" stroke-width="' + strokeMa20 + '" stroke-linecap="round" stroke-linejoin="round"></path>' : '') +
      '<path class="tech-line tech-line-price" d="' + priceLine + '" pathLength="1" fill="none" stroke="#1d2a26" stroke-width="' + strokePrice + '" stroke-linecap="round" stroke-linejoin="round"></path>' +
      levelSvg +
      '<line x1="' + padL + '" y1="' + yAt(price).toFixed(1) + '" x2="' + (w - padR) + '" y2="' + yAt(price).toFixed(1) + '" stroke="#1d2a26" stroke-opacity="0.38" stroke-width="1" stroke-dasharray="2 4"></line>' +
      pivotSvg +
      '</svg>';
  }

  function buildTechnicalConclusion(t, pfmt) {
    const dow = t.dow;
    const wave = t.wave;
    const fib = wave.fib;
    const dowText = '道氏理论：当前主要趋势为「' + dow.label + '」' + (dow.qualifier ? '（' + dow.qualifier + '）' : '') + '，' + dow.sub + '。' + dow.summary;
    let waveText = '波浪理论（ZigZag ' + t.zigPct + '% 自动划分，近 ' + t.bars + ' 个交易日）：' + wave.label + '。' + wave.position;
    if (fib) {
      waveText += '斐波那契：以 60 日' + (fib.direction === 'up' ? '低点 ' + pfmt(fib.low.price) + '（' + String(fib.low.date).slice(5) + '）到高点 ' + pfmt(fib.high.price) + '（' + String(fib.high.date).slice(5) + '）' : '高点 ' + pfmt(fib.high.price) + '（' + String(fib.high.date).slice(5) + '）到低点 ' + pfmt(fib.low.price) + '（' + String(fib.low.date).slice(5) + '）') + '为基准，现价处于' + fib.zone + '（' + (fib.ratio * 100).toFixed(1) + '% 位置）。';
    }
    if (wave.ruleNote) waveText += wave.ruleNote;
    const s1 = t.levels.supports[0];
    const r1 = t.levels.resistances[0];
    const levelBits = [];
    if (s1) levelBits.push('下方最近支撑 ' + pfmt(s1.price) + '（' + s1.label + '，距现价 ' + fmtPct((s1.price / t.price - 1) * 100) + '）');
    if (r1) levelBits.push('上方最近压力 ' + pfmt(r1.price) + '（' + r1.label + '，距现价 ' + fmtPct((r1.price / t.price - 1) * 100) + '）');
    if (!levelBits.length) levelBits.push('现价处于近期高低点之间，暂无明显近端支撑/压力');
    const indText = '指标与量价：9 项技术条件中 ' + t.signals.bull + ' 项偏多、' + t.signals.bear + ' 项偏空、' + t.signals.neutral + ' 项中性（综合：' + t.signals.label + '）。' + levelBits.join('；') + '。';
    return { dow: dowText, wave: waveText, ind: indText };
  }

  function renderFactorMapCard(s) {
    if (!window.ZhTechnical || typeof window.ZhTechnical.calcTechnical !== 'function' || typeof window.ZhTechnical.buildFactorMap !== 'function') return '';
    const t = window.ZhTechnical.calcTechnical(s.history, s.quote, { asset_type: s.asset_type });
    const fm = window.ZhTechnical.buildFactorMap(t, s.quote);
    const factors = (fm && fm.factors) ? fm.factors.slice() : [];
    const analysis = s.analysis || {};
    const items = s.items || [];
    function countBias(key, fallbackField) {
      if (s[fallbackField] != null) return Number(s[fallbackField]) || 0;
      return items.filter(function (i) { return i.bias === key; }).length;
    }
    const posCount = countBias('positive', 'positive_count');
    const negCount = countBias('negative', 'negative_count');
    const watchCount = countBias('watch', 'watch_count');
    const stance = analysis.stance || '中性';
    const newsTone = stance === '偏积极' ? 'up' : stance === '偏谨慎' ? 'down' : 'flat';
    factors.push({
      key: 'news', no: '06', title: '消息与基本面', en: 'News & Facts',
      tone: newsTone,
      headline: stance, badge: '规则归类 · 非投资建议',
      rows: [
        { label: '潜在利好 / 潜在利空', value: posCount + ' 条 / ' + negCount + ' 条' },
        { label: '待观察事项', value: watchCount + ' 条' },
        { label: '公开资讯总数', value: items.length + ' 条' },
        { label: '所属行业', value: s.industry || '未标注' },
      ],
      ask: '这些消息是刚出现还是已经兑现？利好利空和当前价格走势是否一致？',
    });
    if (!factors.length) return '';
    const cards = factors.map(function (f) {
      const rows = (f.rows || []).map(function (row) {
        return '<div><dt>' + esc(row.label) + '</dt><dd>' + esc(row.value) + '</dd></div>';
      }).join('');
      return '<article class="factor-map-item factor-map-' + esc(f.key) + '">' +
        '<div class="factor-map-item-head">' +
        '<div class="factor-map-item-title"><span class="factor-map-no">' + esc(f.no) + '</span><h4>' + esc(f.title) + '</h4><span class="factor-map-en">' + esc(f.en) + '</span></div>' +
        '<div class="factor-map-big ' + esc(f.tone || 'flat') + '"><b>' + esc(f.headline || '—') + '</b><span>' + esc(f.badge || '') + '</span></div>' +
        '</div>' +
        '<dl class="factor-map-rows">' + rows + '</dl>' +
        '<p class="factor-map-ask"><b>自己判断：</b>' + esc(f.ask || '') + '</p>' +
        '</article>';
    }).join('');
    return '<div class="card factor-map-card" id="factor-map-card">' +
      '<div class="factor-map-head"><div>' +
      '<div class="tech-kicker">Factor Map · 关联因子</div>' +
      '<h3 class="tech-title">影响涨跌的关联因子</h3>' +
      '<p class="tech-sub">先把影响股价的因子拆成六类摆出来：价格、成交量、形态、位置、结构、消息。这里只整理当前数据里的真实读数，不预测涨跌、不替你下结论；哪条因子有效、有没有验证通过，交给你自己判断。</p>' +
      '</div><span class="analysis-tag">机器摆数据 · 人来判断验证</span></div>' +
      '<div class="factor-map-grid">' + cards + '</div>' +
      '<p class="factor-map-note">提醒：关联因子不是买卖信号。波浪、形态、结构是否成立，需要结合更大级别走势、关键价位、成交量变化和公告原文一起复核；创新、判断、验证由你来做。</p>' +
      '</div>';
  }

  function renderTechnicalCard(s) {
    if (!window.ZhTechnical || typeof window.ZhTechnical.calcTechnical !== 'function') return '';
    const t = window.ZhTechnical.calcTechnical(s.history, s.quote, { asset_type: s.asset_type });
    if (!t || !t.ok) {
      return '<div class="card technical-card"><div class="tech-head"><div><div class="tech-kicker">Technical Analysis</div><h3 class="tech-title">技术面研判</h3></div></div><p class="tech-disclaimer">' + esc((t && t.reason) || '历史行情不足，暂不做技术分析。') + '</p></div>';
    }
    const pfmt = function (v) { return fmtPrice(v, s); };
    const md = function (date) { return String(date || '').slice(5, 10); };
    const biasClass = t.signals.key === 'strong' ? 'up' : t.signals.key === 'weak' ? 'down' : 'flat';
    const dowTone = t.dow.tone === 'up' ? 'up' : t.dow.tone === 'down' ? 'down' : 'flat';
    const waveTone = t.wave.tone === 'up' ? 'up' : t.wave.tone === 'down' ? 'down' : 'flat';
    const s1 = t.levels.supports[0] || null;
    const r1 = t.levels.resistances[0] || null;
    const conclusions = buildTechnicalConclusion(t, pfmt);

    const tileBias = '<div class="tech-tile tech-tile-bias">' +
      '<span class="tech-tile-label">综合技术面</span>' +
      '<b class="tech-tile-big ' + biasClass + '">' + esc(t.signals.label) + '</b>' +
      '<p>' + t.signals.bull + ' 项偏多 · ' + t.signals.bear + ' 项偏空 · ' + t.signals.neutral + ' 项中性（共 ' + t.signals.total + ' 项条件）</p>' +
      '</div>';
    const tileDow = '<div class="tech-tile">' +
      '<span class="tech-tile-label">道氏理论 · 趋势</span>' +
      '<b class="tech-tile-big ' + dowTone + '">' + esc(t.dow.label) + '</b>' +
      '<p>' + esc(t.dow.sub) + (t.dow.qualifier ? ' · ' + esc(t.dow.qualifier) : '') + '</p>' +
      '</div>';
    const tileWave = '<div class="tech-tile tech-tile-wave">' +
      '<span class="tech-tile-label">波浪理论 · 自动波段定位</span>' +
      '<b class="tech-tile-big tech-tile-wave-label ' + waveTone + '">' + esc(t.wave.label) + '</b>' +
      '<p>' + esc(t.wave.ruleNote) + '</p>' +
      '</div>';
    const levelPair = '<div class="tech-tile tech-tile-levels">' +
      '<span class="tech-tile-label">关键价位 · 距现价</span>' +
      '<div class="tech-level-pair">' +
      '<div><span>下方支撑 S1</span><b>' + (s1 ? esc(pfmt(s1.price)) : '—') + '</b><small>' + (s1 ? esc(fmtPct((s1.price / t.price - 1) * 100)) + ' · ' + esc(s1.label) : '暂无近端支撑') + '</small></div>' +
      '<div><span>上方压力 R1</span><b>' + (r1 ? esc(pfmt(r1.price)) : '—') + '</b><small>' + (r1 ? esc(fmtPct((r1.price / t.price - 1) * 100)) + ' · ' + esc(r1.label) : '暂无近端压力') + '</small></div>' +
      '</div></div>';

    const chartHtml = technicalChartSvg(t, s);
    const guide = '<p class="tech-chart-desc"><b>图中线条与标注怎么看：</b>深色粗线是<b>收盘价</b>；绿色线是 <b>MA20</b>（近 20 个交易日平均成本，看短中期趋势）；金色线是 <b>MA60</b>（近 60 个交易日平均成本，看中期趋势）；虚线 <b>S1 / R1</b> 是下方支撑位 / 上方压力位；圆点 <b>①–⑥</b> 是按时间从左到右自动识别的波段高点（红底）和低点（绿底），<b>编号只是先后顺序，不是固定浪号</b>，每个点的含义在下方逐条解释。</p>';
    const legend = '<div class="tech-legend">' +
      '<span><i class="tech-lg tech-lg-price"></i>收盘价</span>' +
      '<span><i class="tech-lg tech-lg-ma20"></i>MA20（20日均线）</span>' +
      '<span><i class="tech-lg tech-lg-ma60"></i>MA60（60日均线）</span>' +
      '<span><i class="tech-lg tech-lg-high"></i>波段高点 ①–⑥</span>' +
      '<span><i class="tech-lg tech-lg-low"></i>波段低点 ①–⑥</span>' +
      '<span><i class="tech-lg tech-lg-level"></i>S1/R1 支撑压力</span>' +
      '</div>';

    const pointItems = (t.wave.points || []).map(function (p) {
      const isLast = p === t.wave.points[t.wave.points.length - 1];
      let extra = '';
      if (isLast) {
        const lastDiff = (t.price / p.price - 1) * 100;
        extra = Math.abs(lastDiff) < 0.005
          ? '；现价 ' + pfmt(t.price) + '，与图中' + p.label + '点基本持平'
          : '；现价 ' + pfmt(t.price) + '（较图中' + p.label + '点 ' + fmtPct(lastDiff) + '）';
      }
      return '<li class="tech-point-item">' +
        '<span class="tech-point-no ' + (p.type === 'H' ? 'is-high' : 'is-low') + '">' + esc(p.label) + '</span>' +
        '<div><b>' + esc(md(p.date)) + ' ' + esc(p.typeLabel) + ' ' + esc(pfmt(p.price)) + '</b>' +
        '<span>' + esc(p.explain) + esc(extra) + '</span></div>' +
        '</li>';
    }).join('');
    const pointsHtml = pointItems
      ? '<div class="tech-points"><h4>图中标注点逐条解释 <span>按时间从左到右 · 编号只是顺序，不是固定浪号</span></h4><ol class="tech-point-list">' + pointItems + '</ol></div>'
      : '';

    const highsText = t.dow.lastHigh ? (md(t.dow.prevHigh ? t.dow.prevHigh.date : t.dow.lastHigh.date) + ' ' + pfmt(t.dow.prevHigh ? t.dow.prevHigh.price : t.dow.lastHigh.price) + ' → ' + md(t.dow.lastHigh.date) + ' ' + pfmt(t.dow.lastHigh.price)) : '样本不足';
    const lowsText = t.dow.lastLow ? (md(t.dow.prevLow ? t.dow.prevLow.date : t.dow.lastLow.date) + ' ' + pfmt(t.dow.prevLow ? t.dow.prevLow.price : t.dow.lastLow.price) + ' → ' + md(t.dow.lastLow.date) + ' ' + pfmt(t.dow.lastLow.price)) : '样本不足';
    const dowBlock = '<div class="tech-detail-block">' +
      '<h4>道氏理论 · 高低点结构</h4>' +
      '<div class="tech-kv-list">' +
      '<div><span>近期高点</span><b>' + esc(highsText) + '</b></div>' +
      '<div><span>近期低点</span><b>' + esc(lowsText) + '</b></div>' +
      '<div><span>高点状态</span><b class="' + (t.dow.hh ? 'up' : t.dow.hh === false ? 'down' : 'flat') + '">' + (t.dow.hh === true ? '高点抬高（HH）' : t.dow.hh === false ? '高点未抬高（LH）' : '样本不足') + '</b></div>' +
      '<div><span>低点状态</span><b class="' + (t.dow.hl ? 'up' : t.dow.hl === false ? 'down' : 'flat') + '">' + (t.dow.hl === true ? '低点抬高（HL）' : t.dow.hl === false ? '低点未抬高（LL）' : '样本不足') + '</b></div>' +
      '<div><span>量价确认</span><b>' + esc(t.dow.summary.split('；量价：').pop() || '—') + '</b></div>' +
      '</div>' +
      '<p class="tech-note">道氏理论用「依次抬高的高点 / 低点」判断趋势：高点、低点同步抬高＝上升趋势；同步降低＝下降趋势；一高一低＝震荡整理。MA60 用来观察中期趋势是否配合。</p>' +
      '</div>';

    let fibBlock = '<div class="tech-detail-block"><h4>波浪理论 · 斐波那契回撤</h4>';
    if (t.wave.fib) {
      const f = t.wave.fib;
      const fibLevels = f.levels.map(function (lv) {
        return '<div class="tech-fib-item"><span>' + esc(lv.label) + '</span><b>' + esc(pfmt(lv.price)) + '</b></div>';
      }).join('');
      const ext = f.extensions && f.extensions.length ? '<div class="tech-fib-ext"><span>' + esc(f.extensions[0].label) + '</span><b>' + esc(pfmt(f.extensions[0].price)) + '</b></div>' : '';
      fibBlock += '<p class="tech-fib-base">基准区间：' + (f.direction === 'up'
        ? '60 日低点 <b>' + esc(pfmt(f.low.price)) + '</b>（' + esc(md(f.low.date)) + '） → 高点 <b>' + esc(pfmt(f.high.price)) + '</b>（' + esc(md(f.high.date)) + '）'
        : '60 日高点 <b>' + esc(pfmt(f.high.price)) + '</b>（' + esc(md(f.high.date)) + '） → 低点 <b>' + esc(pfmt(f.low.price)) + '</b>（' + esc(md(f.low.date)) + '）') + '</p>' +
        '<p class="tech-fib-zone">当前处于 <b>' + esc(f.zone) + '</b>（' + (f.ratio * 100).toFixed(1) + '% 位置）</p>' +
        '<div class="tech-fib-grid">' + fibLevels + ext + '</div>' +
        '<p class="tech-note">' + (f.direction === 'up'
          ? '上涨波段中，回撤越浅（0.236–0.382）代表多头越强；回撤 0.382–0.618 为黄金回撤区；超过 0.786 说明回撤过深、原上升结构偏弱。'
          : '下跌波段中，反弹越弱（0.236 以下）代表空头越强；反弹 0.382–0.618 为黄金反弹区；超过 0.786 说明反弹较强、原下跌结构偏弱。') + '</p>';
    } else {
      fibBlock += '<p class="tech-note">历史数据不足，暂无法计算斐波那契回撤位。</p>';
    }
    fibBlock += '</div>';

    const macdState = t.macd.cross ? t.macd.cross + '，' : '';
    const indGrid = '<div class="tech-ind-grid">' +
      '<div class="tech-ind"><span>均线（MA）</span><b>MA5 ' + esc(fmtNum(t.ma5, priceDigits(s))) + ' · MA10 ' + esc(fmtNum(t.ma10, priceDigits(s))) + '</b><small>MA20 ' + esc(fmtNum(t.ma20, priceDigits(s))) + ' · MA60 ' + esc(fmtNum(t.ma60, priceDigits(s))) + '</small></div>' +
      '<div class="tech-ind"><span>MACD（12,26,9）</span><b>DIF ' + esc(fmtNum(t.macd.dif, 3)) + ' / DEA ' + esc(fmtNum(t.macd.dea, 3)) + '</b><small>' + esc(macdState) + '柱值 ' + esc(fmtNum(t.macd.hist, 3)) + ' · ' + esc(t.macd.state) + '</small></div>' +
      '<div class="tech-ind"><span>RSI（14）</span><b>' + esc(fmtNum(t.rsi, 1)) + '</b><small>' + esc((t.signals.list.find(function (x) { return x.name === 'RSI14'; }) || {}).value || '—') + '</small></div>' +
      '<div class="tech-ind"><span>KDJ（9,3,3）</span><b>K ' + esc(fmtNum(t.kdj.k, 1)) + ' / D ' + esc(fmtNum(t.kdj.d, 1)) + ' / J ' + esc(fmtNum(t.kdj.j, 1)) + '</b><small>' + esc(t.kdj.cross || (t.kdj.k > t.kdj.d ? 'K 在 D 上方' : 'K 在 D 下方')) + '</small></div>' +
      '<div class="tech-ind"><span>BOLL（20,2）</span><b>上 ' + esc(fmtNum(t.boll.upper, priceDigits(s))) + ' / 中 ' + esc(fmtNum(t.boll.mid, priceDigits(s))) + ' / 下 ' + esc(fmtNum(t.boll.lower, priceDigits(s))) + '</b><small>%B ' + (t.boll.pos * 100).toFixed(0) + '%</small></div>' +
      '<div class="tech-ind"><span>ATR（14） / 量能</span><b>ATR ' + esc(fmtNum(t.atr.value, priceDigits(s))) + '（' + t.atr.pct.toFixed(1) + '%）</b><small>成交量 / 20日均量 = ' + (isNum(t.volume.ratio) ? t.volume.ratio.toFixed(2) : '—') + '</small></div>' +
      '</div>';

    const signalRows = t.signals.list.map(function (sig) {
      const cls = sig.state === 'bull' ? 'up' : sig.state === 'bear' ? 'down' : 'flat';
      const label = sig.state === 'bull' ? '偏多' : sig.state === 'bear' ? '偏空' : '中性';
      return '<li class="tech-signal ' + cls + '"><span>' + esc(sig.name) + '</span><b>' + label + '</b><small>' + esc(sig.text) + '</small></li>';
    }).join('');
    const signalBlock = '<div class="tech-signals"><h4>技术条件逐项核对 <span>共 ' + t.signals.total + ' 项 · 仅作规则化参考</span></h4><ul class="tech-signal-grid">' + signalRows + '</ul></div>';

    const supportRows = t.levels.supports.length
      ? t.levels.supports.map(function (lv, i) {
        return '<li><span class="tech-lv-tag">S' + (i + 1) + '</span><b>' + esc(pfmt(lv.price)) + '</b><small>' + esc(fmtPct((lv.price / t.price - 1) * 100)) + ' · ' + esc(lv.label) + '</small></li>';
      }).join('')
      : '<li><span class="tech-lv-tag">S1</span><b>—</b><small>下方暂无近端支撑</small></li>';
    const resistanceRows = t.levels.resistances.length
      ? t.levels.resistances.map(function (lv, i) {
        return '<li><span class="tech-lv-tag">R' + (i + 1) + '</span><b>' + esc(pfmt(lv.price)) + '</b><small>' + esc(fmtPct((lv.price / t.price - 1) * 100)) + ' · ' + esc(lv.label) + '</small></li>';
      }).join('')
      : '<li><span class="tech-lv-tag">R1</span><b>—</b><small>上方暂无近端压力（接近新高）</small></li>';
    const obs = [];
    if (r1) obs.push('<li><b>转强观察：</b>收盘站上 ' + esc(pfmt(r1.price)) + '（R1，' + esc(r1.label) + '），且成交量达到 20 日均量 1.2 倍以上；若只缩量触及，先按压力看待。</li>');
    else obs.push('<li><b>转强观察：</b>当前接近近期新高，观察能否放量站稳前高，避免只看盘中冲高。</li>');
    if (s1) obs.push('<li><b>转弱观察：</b>收盘跌破 ' + esc(pfmt(s1.price)) + '（S1，' + esc(s1.label) + '），则短线技术面转弱，下一支撑看 ' + (t.levels.supports[1] ? esc(pfmt(t.levels.supports[1].price)) : '下方波段低点') + '。</li>');
    else obs.push('<li><b>转弱观察：</b>下方暂无近端波段支撑，若放量回落需重新寻找前低。</li>');
    if (t.rsi >= 70) obs.push('<li><b>超买提醒：</b>RSI14 = ' + t.rsi.toFixed(1) + '，处于超买区，短线追高需谨慎，等待回踩确认。</li>');
    else if (t.rsi <= 30) obs.push('<li><b>超卖提醒：</b>RSI14 = ' + t.rsi.toFixed(1) + '，处于超卖区，可能出现技术性反弹，但需放量止跌确认。</li>');
    if (t.wave.fib && t.wave.fib.ratio > 0.786 && t.wave.fib.direction === 'up') obs.push('<li><b>结构提醒：</b>回撤已超过 0.786，原上升浪型偏弱，若跌破 ' + esc(pfmt(t.wave.fib.low.price)) + ' 则推动结构失效。</li>');
    if (t.wave.tone === 'up' && t.wave.upLegs >= 4) obs.push('<li><b>浪型提醒：</b>自动波段计数已到第 ' + t.wave.upLegs + ' 段上升，按五浪推动框架属于后段/延伸段，注意量价背离与高位震荡，浪号需结合更大级别人工判断。</li>');
    if (t.wave.tone === 'down' && t.wave.downLegs >= 4) obs.push('<li><b>浪型提醒：</b>自动波段计数已到第 ' + t.wave.downLegs + ' 段下跌，按五浪推动框架属于后段/延伸段，关注止跌信号，浪号需结合更大级别人工判断。</li>');

    const detailGrid = '<div class="tech-detail-grid">' +
      dowBlock +
      fibBlock +
      '<div class="tech-detail-block tech-detail-wide"><h4>指标明细与参数</h4>' + indGrid + '</div>' +
      '<div class="tech-detail-block tech-detail-wide"><h4>关键价位与观察条件</h4>' +
      '<div class="tech-levels-grid"><div><h5>下方支撑</h5><ul class="tech-level-list">' + supportRows + '</ul></div><div><h5>上方压力</h5><ul class="tech-level-list">' + resistanceRows + '</ul></div></div>' +
      '<ul class="tech-obs-list">' + obs.join('') + '</ul></div>' +
      '<div class="tech-detail-block tech-detail-wide">' + signalBlock + '</div>' +
      '</div>';

    const conclusionHtml = '<div class="tech-conclusion">' +
      '<div class="tech-conclusion-head"><span class="chip chip-soft">文字结论</span><span class="muted small">按图上线条与标注翻译成人话，方便直接对照</span></div>' +
      '<div class="tech-conclusion-item"><b>道氏结论</b><p>' + esc(conclusions.dow) + '</p></div>' +
      '<div class="tech-conclusion-item"><b>波浪结论</b><p>' + esc(conclusions.wave) + '</p></div>' +
      '<div class="tech-conclusion-item"><b>指标与关键位</b><p>' + esc(conclusions.ind) + '</p></div>' +
      '</div>';

    return '<div class="card technical-card" id="technical-card">' +
      '<div class="tech-head"><div>' +
      '<div class="tech-kicker">Technical Analysis · 波浪理论 / 道氏理论</div>' +
      '<h3 class="tech-title">技术面研判</h3>' +
      '<p class="tech-sub">按近 ' + t.bars + ' 个交易日真实 OHLCV 数据计算（' + esc(t.fromDate) + ' 至 ' + esc(t.toDate) + '）。参数：MA 5/10/20/60 · MACD 12/26/9 · RSI 14 · KDJ 9/3/3 · BOLL 20/2 · ATR 14 · ZigZag ' + t.zigPct + '%（按波动率自动调整）</p>' +
      '</div><span class="analysis-tag">规则计算 · 非投资建议</span></div>' +
      '<div class="tech-tiles">' + tileBias + tileDow + tileWave + levelPair + '</div>' +
      conclusionHtml +
      '<div class="tech-chart-block">' +
      '<div class="tech-chart-head"><h4>技术标注图</h4>' + legend + '</div>' +
      '<div class="tech-chart-wrap">' + chartHtml + '</div>' +
      guide +
      pointsHtml +
      '</div>' +
      detailGrid +
      '<p class="tech-disclaimer">说明：波浪理论与道氏理论都是基于历史价格和成交量的技术分析框架，存在主观性、滞后性；本页的波段划分由 ZigZag ' + t.zigPct + '% 自动识别，起点、级别不同会得到不同浪型，所有结论仅作技术面参考，不构成投资建议，也不作为买卖指令。</p>' +
      '</div>';
  }

  function renderStockDetail(s) {
    const q = s.quote || {};
    const analysis = s.analysis || {};
    const counts = s.counts || {};
    const items = s.items || [];
    const filtered = state.stockFilter === 'all' ? items : items.filter(function (i) { return i.category === state.stockFilter; });
    const catChips = ['all'].concat(STOCK_CATEGORY_ORDER).filter(function (cat) {
      return cat === 'all' || (counts[cat] || 0) > 0;
    }).map(function (cat) {
      const label = cat === 'all' ? '全部（' + items.length + '）' : (CATEGORY_LABELS[cat] || cat) + '（' + (counts[cat] || 0) + '）';
      return '<button type="button" class="filter-chip ' + (state.stockFilter === cat ? 'is-active' : '') + '" data-action="stock-cat" data-value="' + cat + '">' + esc(label) + '</button>';
    }).join('');
    const channels = (s.official_channels || []).map(function (ch) {
      return '<a class="channel-btn" href="' + safeUrl(ch.url) + '" target="_blank" rel="noopener noreferrer">' + esc(ch.label || '官方链接') + ' ↗</a>';
    }).join('');
    const eventsHtml = (s.events && s.events.length) ? renderEventsSection(s.events, '值得持续关注的事件', 'Watch Next') : '';
    const itemsHtml = filtered.length
      ? '<div class="card item-list-card">' + filtered.map(function (item) { return renderNewsItem(item, { showStock: false }); }).join('') + '</div>'
      : '<div class="card empty"><strong>当前分类暂无资讯</strong>可以切换上方分类，或查看其他自选股。</div>';
    return '' +
      '<div class="card stock-hero">' +
      '<div class="stock-head">' +
      '<div>' +
      '<div class="stock-title-row"><h2 class="stock-title">' + esc(s.name) + '</h2><span class="stock-code">' + esc(s.symbol) + (s.exchange ? ' · ' + esc(s.exchange) : '') + '</span></div>' +
      '<div class="stock-badges">' + roleBadge(s) + '<span class="chip chip-cat">' + esc(s.industry || '行业未标注') + '</span>' +
      '<button type="button" class="tech-jump-btn" data-action="scroll-to" data-target-id="factor-map-card">看关联因子 ↓</button>' +
      '<button type="button" class="tech-jump-btn" data-action="scroll-to" data-target-id="technical-card">看技术面研判 ↓</button>' +
      staleChip(!!q.stale, '行情沿用上次成功数据') + staleChip(!!s.history_stale, '走势图沿用上次成功数据') +
      '<button type="button" class="watch-remove-btn" data-action="watch-remove" data-symbol="' + esc(s.symbol) + '" title="从本机自选股隐藏这只股票，可恢复显示">从自选股删除</button>' +
      '</div>' +
      (s.profile ? '<p class="stock-profile">' + esc(s.profile) + '</p>' : '') +
      '</div>' +
      '<div class="stock-quote">' + renderStockQuote(s) + '</div>' +
      '</div>' +
      metricsGrid(s) +
      '</div>' +

      '<div class="card chart-card">' +
      '<div class="chart-head"><h3 class="chart-title">近 60 个交易日走势</h3><span class="chart-sub">收盘价 · 单位：' + esc(currencyLabel(s.currency)) + (s.history_stale ? ' · 历史数据沿用上次成功结果' : '') + '</span></div>' +
      '<div class="chart-wrap">' + priceChartSvg(s.history) + '</div>' +
      chartStats(s.history, s) +
      '</div>' +

      renderFactorMapCard(s) +

      renderTechnicalCard(s) +

      '<div class="card facts-card">' +
      '<div class="facts-head"><span class="chip chip-soft">客观事实</span><h3 class="facts-title">行情与信息概览</h3></div>' +
      '<p class="facts-text">' + esc(s.facts_summary || '暂无客观事实摘要。') + '</p>' +
      '</div>' +

      '<div class="card analysis-card">' +
      '<div class="analysis-head"><h3 class="analysis-title">规则分析</h3><span class="analysis-tag">分析判断 · 非投资建议</span><span class="muted small">规则观点：</span>' + chipStance(analysis.stance || '中性') + '</div>' +
      '<p class="analysis-summary">' + esc(analysis.summary || '暂无规则分析结果。') + '</p>' +
      '<p class="analysis-disclaimer">' + esc(analysis.disclaimer || '以上为基于公开信息标题与摘要的规则化归纳，不构成投资建议，也不作为买卖指令。') + '</p>' +
      renderFactorBlock('潜在利好因素', 'positive', analysis.positive || [], false) +
      renderFactorBlock('潜在利空因素', 'negative', analysis.negative || [], false) +
      renderFactorBlock('待观察事项', 'watch', analysis.watch || [], false) +
      '</div>' +

      '<div class="card facts-card">' +
      '<div class="facts-head"><h3 class="facts-title">官方渠道</h3><span class="small muted">到公司官网、投资者关系或公告页核对原文</span></div>' +
      (channels ? '<div class="channels-row">' + channels + '</div>' : '<p class="small muted" style="margin:0">暂未配置官方渠道链接。</p>') +
      (s.official_note ? '<p class="official-note">官网新闻说明：' + esc(s.official_note) + '</p>' : '') +
      '</div>' +

      eventsHtml +

      '<section class="section" style="margin-top:6px">' +
      '<div class="section-head"><div><div class="section-kicker">All Coverage</div><h2 class="section-title">全部资讯（' + items.length + ' 条）</h2></div>' +
      '<p class="section-note">按发布时间由新到旧 · 点击标题查看原文</p></div>' +
      '<div class="chips-row">' + catChips + '</div>' +
      itemsHtml +
      '</section>';
  }

  function renderStocks() {
    const allStocks = (state.data && state.data.stocks) || [];
    const localWatch = state.localWatchlist || [];
    if (!allStocks.length && !localWatch.length) {
      return '<div class="tab-panel"><div class="wrap">' + statusBanner(state.data) +
        '<div class="card empty" style="margin-top:20px"><strong>还没有可展示的自选股</strong>请检查 config/stocks.json，并在数据更新成功后刷新页面。</div></div></div>';
    }
    const visibleAllStocks = allStocks.filter(function (s) { return !isServerStockHidden(s.symbol); });
    const roleFilter = (state.roleFilter === 'holding' || state.roleFilter === 'tracking') ? state.roleFilter : 'all';
    state.roleFilter = roleFilter;
    const stocks = visibleAllStocks.filter(function (s) {
      if (roleFilter === 'holding') return isHolding(s);
      if (roleFilter === 'tracking') return !isHolding(s);
      return true;
    });
    const heldCount = visibleAllStocks.filter(isHolding).length;
    const trackingCount = visibleAllStocks.length - heldCount;
    const allCount = visibleAllStocks.length + localWatch.length;
    const roleChips = [
      ['all', '全部', allCount],
      ['holding', '持仓', heldCount],
      ['tracking', '择机跟踪', trackingCount]
    ].map(function (r) {
      return '<button type="button" class="filter-chip ' + (roleFilter === r[0] ? 'is-active' : '') + '" data-action="stock-role" data-role="' + r[0] + '" aria-pressed="' + (roleFilter === r[0] ? 'true' : 'false') + '">' + esc(r[1]) + '（' + r[2] + '）</button>';
    }).join('');
    let selected = stocks.find(function (s) { return s.symbol === state.selectedStock; });
    if (!selected && stocks.length) {
      selected = stocks[0];
      state.selectedStock = selected.symbol;
    }
    if (!selected) state.selectedStock = null;
    const restoreHtml = state.hiddenSymbols.length
      ? '<div class="watch-restore-row"><span>已从本机自选隐藏 ' + state.hiddenSymbols.length + ' 只股票</span><button type="button" class="watch-restore-btn" data-action="watch-restore-all">恢复显示</button></div>'
      : '';
    const localNav = localWatch.map(function (c, idx) {
      return '<button type="button" class="stock-nav-btn is-local" data-action="lookup-open-local" data-index="' + idx + '">' +
        '<span class="stock-nav-main"><span class="stock-nav-name">' + esc(c.name) + '</span><span class="stock-nav-code"><span class="role-badge local">本机自选</span> ' + esc(c.displayCode) + '</span></span>' +
        '<span class="stock-nav-quote"><span class="stock-nav-market">' + esc(c.marketLabel) + '</span><span class="stock-nav-pct">查看 →</span></span></button>';
    }).join('');
    let emptyDetail;
    if (localWatch.length && !stocks.length) {
      emptyDetail = '<div class="card empty"><strong>点左侧“本机自选”查看行情与相关新闻</strong>也可以在上方搜索框继续查一只新股票。</div>';
    } else if (state.hiddenSymbols.length && !stocks.length) {
      emptyDetail = '<div class="card empty"><strong>当前筛选下没有自选股</strong>可以在上方点“恢复显示”找回已隐藏的自选股，或用搜索框查一只新股票。</div>';
    } else {
      emptyDetail = '<div class="card empty"><strong>还没有可展示的自选股</strong>可以在上方搜索框查一只新股票并加入自选股。</div>';
    }
    return '<div class="tab-panel"><div class="wrap">' +
      statusBanner(state.data) +
      '<div class="tab-head"><h1>持仓与跟踪股票</h1><p>默认持仓在前、择机跟踪在后；点下方按钮可只看“持仓”或“择机跟踪”，点左侧（手机上为上方横向列表）切换股票。每只包含最新行情、60 日走势、技术面研判（道氏理论 / 波浪理论、标注图与文字结论）、客观事实、规则分析、利好利空依据、全部资讯与官方渠道。</p></div>' +
      '<div class="card stock-lookup" role="search">' +
      '<div class="stock-lookup-copy"><label class="stock-lookup-label" for="stock-lookup-input">临时查一只股票</label>' +
      '<p class="stock-lookup-hint">输入股票代码或名称，查任意 A 股、港股、美股的最新行情、近 60 日走势和相关新闻；也可以加入或移出自选股。</p></div>' +
      '<div class="stock-lookup-box">' +
      '<div class="stock-lookup-input-row">' +
      '<input id="stock-lookup-input" class="stock-lookup-input" type="search" autocomplete="off" spellcheck="false" placeholder="例如：600519、贵州茅台、02228、AAPL" value="' + esc(state.lookup.query) + '" aria-label="输入股票代码或名称查询" aria-autocomplete="list" aria-controls="stock-lookup-suggestions">' +
      '<button type="button" class="stock-lookup-btn" data-action="stock-lookup-submit">查询</button>' +
      '</div>' +
      '<div id="stock-lookup-suggestions" class="stock-lookup-suggestions" role="listbox" aria-label="股票搜索结果"></div>' +
      '</div>' +
      '</div>' +
      '<div class="chips-row role-filter-row" role="group" aria-label="按持仓或择机跟踪筛选">' + roleChips + '</div>' +
      restoreHtml +
      '<div class="stock-layout">' +
      '<aside class="stock-nav" aria-label="自选股列表">' + stocks.map(function (s) { return stockNavButton(s, selected ? selected.symbol : null); }).join('') + localNav + '</aside>' +
      '<div class="stock-detail" id="stock-detail">' + (selected ? renderStockDetail(selected) : emptyDetail) + '</div>' +
      '</div></div></div>';
  }

  /* ------------------------------------------------------------------
     Temporary stock lookup (Tencent public quote + kline endpoints)
     ------------------------------------------------------------------ */
  let lookupSearchSeq = 0;
  let lookupSearchTimer = null;
  let lookupModalSeq = 0;
  let lookupNewsSeq = 0;
  const LOCAL_WATCH_KEY = 'zhiheng_local_watchlist_v1';
  const HIDDEN_WATCH_KEY = 'zhiheng_hidden_watchlist_v1';

  function findServerStockForCandidate(c) {
    const code = String(c && c.displayCode || '').toUpperCase();
    return ((state.data && state.data.stocks) || []).find(function (s) {
      return String(s.symbol || '').toUpperCase() === code;
    });
  }

  function isServerStockHidden(symbol) {
    return state.hiddenSymbols.indexOf(String(symbol)) >= 0;
  }

  function findLocalWatchIndex(c) {
    if (!c) return -1;
    return state.localWatchlist.findIndex(function (x) {
      return x.market === c.market && x.displayCode === c.displayCode;
    });
  }

  function saveWatchlistPrefs() {
    try {
      window.localStorage.setItem(LOCAL_WATCH_KEY, JSON.stringify(state.localWatchlist.map(function (c) {
        return { market: c.market, code: c.code, name: c.name, type: c.type };
      })));
      window.localStorage.setItem(HIDDEN_WATCH_KEY, JSON.stringify(state.hiddenSymbols));
    } catch (err) { /* localStorage may be unavailable */ }
  }

  function loadWatchlistPrefs() {
    try {
      const rawWatch = JSON.parse(window.localStorage.getItem(LOCAL_WATCH_KEY) || '[]');
      if (Array.isArray(rawWatch)) {
        const seen = {};
        state.localWatchlist = rawWatch.map(function (c) {
          if (!c || !c.market || !c.code) return null;
          const candidate = makeLookupCandidate(c.market, c.code, c.name || c.code, c.type || 'GP');
          const key = candidate.market + ':' + candidate.displayCode;
          if (seen[key]) return null;
          seen[key] = true;
          return candidate;
        }).filter(Boolean).slice(0, 30);
      }
      const rawHidden = JSON.parse(window.localStorage.getItem(HIDDEN_WATCH_KEY) || '[]');
      if (Array.isArray(rawHidden)) {
        state.hiddenSymbols = rawHidden.map(function (x) { return String(x); }).filter(Boolean);
      }
    } catch (err) { /* ignore broken storage */ }
  }

  function isCNMarket(market) {
    return market === 'sh' || market === 'sz' || market === 'bj';
  }

  function makeLookupCandidate(market, code, name, type) {
    const m = String(market || '').toLowerCase();
    const rawCode = String(code || '').trim();
    const upperType = String(type || '').toUpperCase();
    const isEtf = upperType.indexOf('ETF') === 0;
    let displayCode = rawCode;
    let quoteKey = m + rawCode;
    let klineKey = quoteKey;
    if (m === 'us') {
      displayCode = rawCode.split('.')[0].toUpperCase();
      quoteKey = 'us' + displayCode;
      klineKey = 'us' + rawCode.toUpperCase();
    } else if (m === 'hk') {
      displayCode = rawCode.length < 5 ? rawCode.padStart(5, '0') : rawCode;
      quoteKey = 'hk' + displayCode;
      klineKey = quoteKey;
    }
    return {
      market: m,
      marketLabel: { sh: '上交所', sz: '深交所', bj: '北交所', hk: '港股', us: '美股' }[m] || m.toUpperCase(),
      code: rawCode,
      displayCode: displayCode,
      name: name,
      type: upperType,
      assetLabel: isEtf ? 'ETF' : '股票',
      isEtf: isEtf,
      quoteKey: quoteKey,
      klineKey: klineKey,
    };
  }

  function parseSmartboxHint(raw) {
    if (!raw) return [];
    const seen = {};
    const results = [];
    String(raw).split('^').forEach(function (part) {
      const p = part.split('~');
      if (p.length < 5) return;
      const market = String(p[0] || '').toLowerCase();
      const code = String(p[1] || '').trim();
      const name = String(p[2] || '').trim();
      const type = String(p[4] || '').trim();
      if (!code || !name) return;
      if (['sh', 'sz', 'bj', 'hk', 'us'].indexOf(market) < 0) return;
      if (!(type.indexOf('GP') === 0 || type.indexOf('ETF') === 0)) return;
      const key = market + ':' + code;
      if (seen[key]) return;
      seen[key] = true;
      results.push(makeLookupCandidate(market, code, name, type));
    });
    return results.slice(0, 8);
  }

  function fallbackCandidateFromQuery(query) {
    const q = String(query || '').trim().toUpperCase();
    if (/^\d{6}$/.test(q)) {
      const p2 = q.slice(0, 2);
      const p1 = q.charAt(0);
      let market = 'sz';
      if (p2 === '92' || p1 === '4' || p1 === '8') market = 'bj';
      else if (p1 === '6' || p1 === '5' || p1 === '9') market = 'sh';
      const isEtf = /^(15|16|18|50|51|52|56|58)/.test(q);
      return makeLookupCandidate(market, q, q, isEtf ? 'ETF' : 'GP-A');
    }
    if (/^\d{5}$/.test(q)) return makeLookupCandidate('hk', q, q, 'GP');
    if (/^[A-Z][A-Z.\-]{0,9}$/.test(q)) return makeLookupCandidate('us', q, q, 'GP');
    return null;
  }

  function formatLookupTime(raw) {
    const t = String(raw || '').trim();
    if (!t) return '未标注';
    if (/^\d{14}$/.test(t)) {
      return t.slice(0, 4) + '-' + t.slice(4, 6) + '-' + t.slice(6, 8) + ' ' +
        t.slice(8, 10) + ':' + t.slice(10, 12) + ':' + t.slice(12, 14);
    }
    return t.replace(/\//g, '-');
  }

  function parseLookupQuote(payload, candidate) {
    const f = String(payload || '').split('~');
    if (f.length < 35) return null;
    const num = function (v) {
      if (v === undefined || v === null || v === '') return null;
      const n = Number(v);
      return Number.isFinite(n) ? n : null;
    };
    const price = num(f[3]);
    if (price === null || price <= 0) return null;
    const market = candidate.market;
    const isCN = market === 'sh' || market === 'sz' || market === 'bj';
    const prevClose = num(f[4]);
    let change = num(f[31]);
    let changePct = num(f[32]);
    if (change === null && prevClose !== null) change = price - prevClose;
    if (changePct === null && prevClose) changePct = (price - prevClose) / prevClose * 100;
    const rawVolume = num(f[36]);
    const volume = rawVolume !== null ? rawVolume : num(f[6]);
    const amountRaw = num(f[37]);
    const amount = amountRaw === null ? null : (isCN ? amountRaw * 10000 : amountRaw);
    const turnoverRaw = num(f[38]);
    const peRaw = num(f[39]);
    const marketCapRaw = num(f[45]);
    const high = num(f[33]);
    const low = num(f[34]);
    let amplitude = num(f[43]);
    if (!amplitude && high !== null && low !== null && prevClose) amplitude = (high - low) / prevClose * 100;
    let pb = null;
    if (isCN) {
      const pbRaw = num(f[46]);
      if (pbRaw !== null && pbRaw > 0 && pbRaw <= 500) pb = pbRaw;
    }
    const roundOrNull = function (v, d) { return v === null ? null : Number(v.toFixed(d)); };
    return {
      name: String(f[1] || candidate.name || '').trim(),
      code: String(f[2] || candidate.displayCode || '').trim(),
      price: roundOrNull(price, 4),
      prev_close: roundOrNull(prevClose, 4),
      open: roundOrNull(num(f[5]), 4),
      high: roundOrNull(high, 4),
      low: roundOrNull(low, 4),
      change: roundOrNull(change, 4),
      change_pct: roundOrNull(changePct, 2),
      volume: volume,
      volume_unit: isCN ? '手' : '股',
      amount: amount,
      turnover_pct: turnoverRaw && turnoverRaw > 0 ? roundOrNull(turnoverRaw, 2) : null,
      amplitude_pct: amplitude && amplitude > 0 ? roundOrNull(amplitude, 2) : null,
      pe: peRaw && peRaw > 0 ? roundOrNull(peRaw, 2) : null,
      pb: roundOrNull(pb, 2),
      market_cap: marketCapRaw && marketCapRaw > 0 ? marketCapRaw * 1e8 : null,
      currency: isCN ? 'CNY' : (market === 'hk' ? 'HKD' : 'USD'),
      as_of: formatLookupTime(f[30]),
      source: '腾讯行情',
      source_url: 'https://gu.qq.com/' + candidate.quoteKey,
    };
  }

  async function fetchLookupQuote(candidate) {
    const url = 'https://qt.gtimg.cn/q=' + encodeURIComponent(candidate.quoteKey) + '&_=' + Date.now();
    const res = await fetch(url, { cache: 'no-store' });
    if (!res.ok) throw new Error('HTTP ' + res.status);
    const buf = await res.arrayBuffer();
    let text = '';
    try {
      text = new TextDecoder('gbk').decode(buf);
    } catch (err) {
      text = new TextDecoder('utf-8').decode(buf);
    }
    const match = text.match(/v_[A-Za-z0-9_.]+="([^"]*)"/);
    if (!match || !match[1]) throw new Error('行情接口未返回数据');
    const quote = parseLookupQuote(match[1], candidate);
    if (!quote) throw new Error('行情解析失败');
    return quote;
  }

  async function fetchLookupKline(candidate) {
    const keys = [];
    if (candidate.market === 'us') {
      if (candidate.klineKey) keys.push(candidate.klineKey);
      ['OQ', 'N', 'A', 'P'].forEach(function (suffix) {
        const k = candidate.quoteKey + '.' + suffix;
        if (keys.indexOf(k) < 0) keys.push(k);
      });
      if (keys.indexOf(candidate.quoteKey) < 0) keys.push(candidate.quoteKey);
    } else {
      keys.push(candidate.klineKey);
    }
    for (let i = 0; i < keys.length; i += 1) {
      const key = keys[i];
      try {
        const url = 'https://proxy.finance.qq.com/ifzqgtimg/appstock/app/newfqkline/get?param=' +
          encodeURIComponent(key + ',day,,,60,qfq') + '&_=' + Date.now();
        const res = await fetch(url, { cache: 'no-store' });
        if (!res.ok) continue;
        const json = await res.json();
        const data = json && json.data;
        let node = data && data[key];
        if (!node && data) {
          const firstKey = Object.keys(data)[0];
          node = firstKey ? data[firstKey] : null;
        }
        const rows = (node && (node.qfqday || node.day)) || [];
        const history = [];
        rows.forEach(function (row) {
          if (!Array.isArray(row) || row.length < 3) return;
          const close = Number(row[2]);
          if (row[0] && Number.isFinite(close) && close > 0) history.push({ date: String(row[0]), close: close });
        });
        if (history.length >= 2) return history;
      } catch (err) { /* try the next possible US exchange suffix */ }
    }
    return [];
  }

  function paintLookupSuggestions() {
    const box = document.getElementById('stock-lookup-suggestions');
    if (!box) return;
    const st = state.lookup.suggestionState;
    if (st === 'loading') {
      box.innerHTML = '<div class="lookup-suggestion-hint">正在搜索股票…</div>';
      box.classList.add('is-open');
      return;
    }
    if (st === 'error' || st === 'empty') {
      box.innerHTML = '<div class="lookup-suggestion-hint">' + esc(state.lookup.suggestionMessage || '没有找到匹配的股票。') + '</div>';
      box.classList.add('is-open');
      return;
    }
    if (st !== 'done' || !state.lookup.suggestions.length) {
      box.innerHTML = '';
      box.classList.remove('is-open');
      return;
    }
    box.innerHTML = state.lookup.suggestions.map(function (c, i) {
      return '<button type="button" class="lookup-suggestion" role="option" data-action="lookup-pick" data-index="' + i + '">' +
        '<span class="lookup-suggestion-main"><b>' + esc(c.name) + '</b><small>' + esc(c.marketLabel + ' · ' + c.displayCode + ' · ' + c.assetLabel) + '</small></span>' +
        '<span class="lookup-suggestion-go">查看 →</span></button>';
    }).join('');
    box.classList.add('is-open');
  }

  function clearLookupSuggestions() {
    lookupSearchSeq += 1;
    window.clearTimeout(lookupSearchTimer);
    lookupSearchTimer = null;
    if (state.lookup.suggestions.length || state.lookup.suggestionState !== 'idle') {
      state.lookup.suggestions = [];
      state.lookup.suggestionState = 'idle';
      state.lookup.suggestionMessage = '';
      state.lookup.lastLoadedQuery = '';
      paintLookupSuggestions();
    }
  }

  function onLookupInput(value) {
    const q = String(value || '').trim();
    state.lookup.query = value;
    window.clearTimeout(lookupSearchTimer);
    lookupSearchSeq += 1;
    state.lookup.suggestions = [];
    state.lookup.lastLoadedQuery = '';
    if (!q) {
      state.lookup.suggestionState = 'idle';
      state.lookup.suggestionMessage = '';
      paintLookupSuggestions();
      return;
    }
    state.lookup.suggestionState = 'loading';
    state.lookup.suggestionMessage = '';
    paintLookupSuggestions();
    lookupSearchTimer = window.setTimeout(function () {
      performLookupSearch(q, false);
    }, 260);
  }

  function performLookupSearch(query, submit) {
    const q = String(query || '').trim();
    const seq = ++lookupSearchSeq;
    state.lookup.suggestionState = 'loading';
    state.lookup.suggestionMessage = '';
    state.lookup.suggestions = [];
    state.lookup.lastLoadedQuery = '';
    paintLookupSuggestions();
    window.v_hint = '';
    const script = document.createElement('script');
    let finished = false;
    const timer = window.setTimeout(function () { finish(null, true); }, 8000);
    function finish(raw, failed) {
      if (finished) return;
      finished = true;
      window.clearTimeout(timer);
      script.remove();
      if (seq !== lookupSearchSeq) return;
      const items = failed ? [] : parseSmartboxHint(raw);
      if (!items.length) {
        if (submit) {
          const fallback = fallbackCandidateFromQuery(q);
          if (fallback) {
            state.lookup.suggestionState = 'idle';
            paintLookupSuggestions();
            openLookupModal(fallback);
            return;
          }
        }
        state.lookup.suggestionState = failed ? 'error' : 'empty';
        state.lookup.suggestionMessage = failed
          ? '搜索服务暂时连不上，可以直接输入 6 位 A 股代码或 5 位港股代码再试。'
          : '没找到匹配的股票或 ETF，换个名称或代码试试（例如 600519、贵州茅台、02228、AAPL）。';
        paintLookupSuggestions();
        return;
      }
      state.lookup.suggestions = items;
      state.lookup.lastLoadedQuery = q;
      if (submit) {
        state.lookup.suggestionState = 'idle';
        state.lookup.suggestions = [];
        paintLookupSuggestions();
        pickLookupCandidate(items[0]);
      } else {
        state.lookup.suggestionState = 'done';
        paintLookupSuggestions();
      }
    }
    script.src = 'https://smartbox.gtimg.cn/s3/?q=' + encodeURIComponent(q) + '&t=all&_=' + Date.now();
    script.async = true;
    script.onload = function () { finish(window.v_hint || '', false); };
    script.onerror = function () { finish(null, true); };
    document.head.appendChild(script);
  }

  function submitLookupSearch() {
    const input = document.getElementById('stock-lookup-input');
    const q = String((input ? input.value : state.lookup.query) || '').trim();
    if (!q) {
      state.lookup.suggestionState = 'error';
      state.lookup.suggestionMessage = '先输入股票代码或名称，比如 600519、贵州茅台、02228、AAPL。';
      paintLookupSuggestions();
      if (input) input.focus();
      return;
    }
    state.lookup.query = q;
    if (state.lookup.lastLoadedQuery === q && state.lookup.suggestions.length) {
      pickLookupCandidate(state.lookup.suggestions[0]);
      return;
    }
    performLookupSearch(q, true);
  }

  function pickLookupCandidate(candidate) {
    if (!candidate) return;
    state.lookup.query = candidate.name + '（' + candidate.displayCode + '）';
    const input = document.getElementById('stock-lookup-input');
    if (input) input.value = state.lookup.query;
    lookupSearchSeq += 1;
    window.clearTimeout(lookupSearchTimer);
    state.lookup.suggestions = [];
    state.lookup.suggestionState = 'idle';
    state.lookup.suggestionMessage = '';
    state.lookup.lastLoadedQuery = '';
    paintLookupSuggestions();
    openLookupModal(candidate);
  }

  function fetchLookupNews(candidate) {
    return new Promise(function (resolve) {
      const cbName = '__zhLookupNews' + Date.now() + '_' + (++lookupNewsSeq);
      let finished = false;
      const name = String(candidate.name || '').replace(/公司$/, '');
      const keyword = candidate.market === 'us'
        ? (name + '公司')
        : (candidate.name + ' ' + candidate.displayCode);
      const param = {
        uid: '',
        keyword: keyword,
        type: ['cmsArticleWebOld'],
        client: 'web',
        clientType: 'web',
        clientVersion: 'curr',
        param: {
          cmsArticleWebOld: {
            searchScope: 'default',
            sort: 'default',
            pageIndex: 1,
            pageSize: 10,
            preTag: '',
            postTag: '',
          },
        },
      };
      const script = document.createElement('script');
      const finish = function (payload) {
        if (finished) return;
        finished = true;
        window.clearTimeout(timer);
        try { delete window[cbName]; } catch (err) { window[cbName] = undefined; }
        script.remove();
        if (!payload) {
          resolve({ ok: false, items: [] });
          return;
        }
        const list = payload && payload.result && payload.result.cmsArticleWebOld;
        if (!Array.isArray(list)) {
          resolve({ ok: true, items: [] });
          return;
        }
        const items = [];
        const seen = {};
        list.forEach(function (it) {
          const title = String(it.title || '').replace(/\s+/g, ' ').trim();
          const url = safeUrl(it.url || '');
          if (!title || url === '#' || seen[title]) return;
          seen[title] = true;
          const rawDate = String(it.date || '').trim();
          const snippet = truncateText(String(it.content || '').replace(/\s+/g, ' ').trim(), 120);
          items.push({
            title: title,
            url: url,
            source: String(it.mediaName || '东方财富资讯').trim(),
            snippet: snippet,
            sortDate: rawDate,
            published_at: rawDate ? rawDate.replace(' ', 'T') : '',
          });
        });
        items.sort(function (a, b) { return String(b.sortDate).localeCompare(String(a.sortDate)); });
        resolve({ ok: true, items: items.slice(0, 8) });
      };
      const timer = window.setTimeout(function () { finish(null); }, 8000);
      window[cbName] = finish;
      script.src = 'https://search-api-web.eastmoney.com/search/jsonp?cb=' + cbName +
        '&param=' + encodeURIComponent(JSON.stringify(param));
      script.async = true;
      script.onerror = function () { finish(null); };
      document.head.appendChild(script);
    });
  }

  async function openLookupModal(candidate) {
    const token = ++lookupModalSeq;
    state.lookup.modal = {
      candidate: candidate,
      status: 'loading',
      quote: null,
      history: [],
      error: '',
      newsStatus: 'loading',
      news: [],
    };
    paintLookupModal();
    document.body.classList.add('lookup-open');
    window.setTimeout(function () {
      const closeBtn = document.querySelector('.lookup-modal-close');
      if (closeBtn) closeBtn.focus();
    }, 30);

    fetchLookupNews(candidate).then(function (res) {
      if (token !== lookupModalSeq || !state.lookup.modal) return;
      if (res && res.ok) {
        state.lookup.modal.news = res.items;
        state.lookup.modal.newsStatus = 'done';
      } else {
        state.lookup.modal.newsStatus = 'error';
      }
      paintLookupModal();
    });
    try {
      const results = await Promise.all([
        fetchLookupQuote(candidate).catch(function (err) { return { __error: err }; }),
        fetchLookupKline(candidate).catch(function () { return []; }),
      ]);
      if (token !== lookupModalSeq || !state.lookup.modal) return;
      const quoteResult = results[0];
      const history = Array.isArray(results[1]) ? results[1] : [];
      if (quoteResult && !quoteResult.__error) {
        state.lookup.modal.quote = quoteResult;
        state.lookup.modal.status = 'done';
        state.lookup.modal.error = '';
        if (quoteResult.name) state.lookup.modal.candidate.name = quoteResult.name;
      } else {
        state.lookup.modal.status = 'error';
        state.lookup.modal.error = '行情获取失败，可能是网络暂时不通或数据源没有返回这只股票。';
      }
      state.lookup.modal.history = history;
      paintLookupModal();
    } catch (err) {
      if (token !== lookupModalSeq || !state.lookup.modal) return;
      state.lookup.modal.status = 'error';
      state.lookup.modal.error = '行情获取失败，请稍后重试。';
      paintLookupModal();
    }
  }

  function closeLookupModal() {
    if (!state.lookup.modal) return;
    lookupModalSeq += 1;
    state.lookup.modal = null;
    if (lookupRoot) lookupRoot.innerHTML = '';
    document.body.classList.remove('lookup-open');
    const input = document.getElementById('stock-lookup-input');
    if (input && state.tab === 'stocks') {
      try { input.focus({ preventScroll: true }); } catch (err) { input.focus(); }
    }
  }

  function lookupNewsItemHtml(item) {
    return '<article class="lookup-news-item">' +
      '<a class="lookup-news-title" href="' + safeUrl(item.url) + '" target="_blank" rel="noopener noreferrer">' + esc(item.title) + ' ↗</a>' +
      (item.snippet ? '<p class="lookup-news-snippet">' + esc(item.snippet) + '</p>' : '') +
      '<div class="lookup-news-meta"><span>来源：' + esc(item.source || '未标注') + '</span>' +
      (item.tag ? '<span>' + esc(item.tag) + '</span>' : '') +
      '<span>' + esc(fmtPublished(item)) + '</span></div>' +
      '</article>';
  }

  function renderLookupNewsSection(m) {
    let html = '<h3 class="lookup-section-title">相关新闻与公告' +
      (m.newsStatus === 'done' ? '<span class="lookup-count">' + (m.news || []).length + ' 条</span>' : '') + '</h3>';
    if (m.newsStatus === 'loading') {
      html += '<p class="lookup-inline-hint">正在读取相关新闻与公告…</p>';
    } else if (m.newsStatus === 'error') {
      html += '<p class="lookup-inline-hint">相关新闻暂时没有读取出来，可以关闭后重新查询。</p>';
    } else if (!m.news || !m.news.length) {
      html += '<p class="lookup-inline-hint">暂时没有搜到这只股票的相关新闻。</p>';
    } else {
      html += '<div class="lookup-news-list">' + m.news.map(lookupNewsItemHtml).join('') + '</div>';
    }
    return html;
  }

  function renderLookupModal() {
    const m = state.lookup.modal;
    if (!m) return '';
    const c = m.candidate;
    const serverStock = findServerStockForCandidate(c);
    const hidden = serverStock ? isServerStockHidden(serverStock.symbol) : false;
    const inLocal = findLocalWatchIndex(c) >= 0;
    const inWatchlist = serverStock ? !hidden : inLocal;
    let bodyHtml = '';
    if (m.status === 'loading') {
      bodyHtml = '<div class="lookup-loading"><div class="loading-ring" aria-hidden="true"></div><p>正在读取最新行情、走势和相关新闻…</p></div>';
    } else if (m.status === 'error') {
      bodyHtml = '<div class="lookup-error"><strong>行情暂时没有查出来</strong><p>' + esc(m.error || '请检查网络后重试。') + '</p>' +
        '<button type="button" class="lookup-retry-btn" data-action="lookup-retry">重新查询</button></div>';
    } else if (m.quote) {
      const q = m.quote;
      const ccy = currencyLabel(q.currency);
      const digits = (c.isEtf || (isNum(q.price) && Math.abs(Number(q.price)) < 10)) ? 3 : 2;
      const dir = dirClass(q.change_pct);
      const chartS = c.isEtf ? 'etf' : 'stock';
      const metrics = [
        ['昨收', isNum(q.prev_close) ? fmtNum(q.prev_close, digits) : '—'],
        ['今开', isNum(q.open) ? fmtNum(q.open, digits) : '—'],
        ['最高', isNum(q.high) ? fmtNum(q.high, digits) : '—'],
        ['最低', isNum(q.low) ? fmtNum(q.low, digits) : '—'],
        ['成交量', isNum(q.volume) ? fmtBig(q.volume) + (q.volume_unit || '') : '—'],
        ['成交额', isNum(q.amount) ? fmtBig(q.amount) + ccy : '—'],
        ['换手率', isNum(q.turnover_pct) ? Number(q.turnover_pct).toFixed(2) + '%' : '—'],
        ['振幅', isNum(q.amplitude_pct) ? Number(q.amplitude_pct).toFixed(2) + '%' : '—'],
        ['市盈率', isNum(q.pe) ? fmtNum(q.pe) : '—'],
        ['市净率', isNum(q.pb) ? fmtNum(q.pb) : '—'],
        ['总市值', isNum(q.market_cap) ? fmtBig(q.market_cap) + ccy : '—'],
        ['市场', c.marketLabel + (c.isEtf ? ' · ETF' : '')],
      ];
      const metricsHtml = '<div class="metrics-grid lookup-metrics">' + metrics.map(function (pair) {
        return '<div class="metric"><span>' + esc(pair[0]) + '</span><b>' + esc(pair[1]) + '</b></div>';
      }).join('') + '</div>';
      let chartHtml = '';
      if (m.history && m.history.length >= 2) {
        chartHtml = '<h3 class="lookup-section-title">近 60 个交易日走势</h3>' +
          '<div class="lookup-chart-wrap">' + priceChartSvg(m.history, 'lookupAreaFill') + '</div>' +
          chartStats(m.history, { asset_type: chartS, quote: { price: q.price } });
      } else {
        chartHtml = '<h3 class="lookup-section-title">近 60 个交易日走势</h3><p class="lookup-inline-hint">这只股票暂时没有可用走势数据，最新行情仍可查看。</p>';
      }
      bodyHtml = '<div class="lookup-quote-block">' +
        '<div class="lookup-price ' + dir + '">' + fmtNum(q.price, digits) + '<small>' + esc(ccy) + '</small></div>' +
        '<div class="lookup-change ' + dir + '">' + fmtSigned(q.change, digits) + ' ' + esc(ccy) + ' · ' + fmtPct(q.change_pct) + '</div>' +
        '<div class="lookup-asof">行情时间：' + esc(q.as_of || '未标注') + ' · 来源：腾讯行情</div>' +
        '</div>' + metricsHtml + chartHtml +
        renderLookupNewsSection(m) +
        '<div class="lookup-foot"><p>行情与走势来自腾讯行情公开接口，新闻与公告来自东方财富公开搜索接口，可能有延迟或口径差异，仅作信息参考，不构成投资建议。</p>' +
        '<a href="' + safeUrl(q.source_url) + '" target="_blank" rel="noopener noreferrer">查看腾讯行情页面 ↗</a></div>';
    }
    const actionParts = [];
    if (serverStock && !hidden) {
      actionParts.push('<button type="button" class="lookup-open-watched-btn" data-action="lookup-open-watched" data-symbol="' + esc(serverStock.symbol) + '">查看完整自选股详情 →</button>');
    }
    actionParts.push('<button type="button" class="lookup-watch-btn ' + (inWatchlist ? 'is-remove' : 'is-add') + '" data-action="' + (inWatchlist ? 'lookup-watch-remove' : 'lookup-watch-add') + '">' +
      (inWatchlist ? '从自选股删除' : '＋ 加入自选股') + '</button>');
    const actionsHtml = '<div class="lookup-actions">' + actionParts.join('') + '</div>';
    let noteText;
    if (serverStock) {
      noteText = hidden
        ? '已从本机自选股隐藏；点“＋ 加入自选股”即可恢复显示。'
        : '这只股票已在自选股里，可以点“查看完整自选股详情”看它的完整日报与全部资讯；也可以从自选股删除。';
    } else if (inLocal) {
      noteText = '已加入本机自选；点左侧“本机自选”可随时打开。自选保存在当前浏览器，换设备不会同步。';
    } else {
      noteText = '加入自选股后会出现在左侧“本机自选”里，随时打开看行情和新闻；保存在当前浏览器，换设备不会同步。';
    }
    return '<div class="lookup-overlay" data-action="lookup-overlay" role="presentation">' +
      '<div class="lookup-dialog" role="dialog" aria-modal="true" aria-labelledby="lookup-dialog-title">' +
      '<button type="button" class="lookup-modal-close" data-action="lookup-close" aria-label="关闭查询结果">×</button>' +
      '<div class="lookup-head">' +
      '<div class="lookup-title-wrap">' +
      '<div class="lookup-kicker">行情与相关资讯</div>' +
      '<h2 class="lookup-title" id="lookup-dialog-title">' + esc(c.name) + '</h2>' +
      '<div class="lookup-code-line"><span>' + esc(c.marketLabel + ' · ' + c.displayCode + ' · ' + c.assetLabel) + '</span>' +
      (inWatchlist ? '<span class="lookup-watched-chip">已在自选股</span>' : '') +
      (serverStock && hidden ? '<span class="lookup-watched-chip is-hidden">已从自选股隐藏</span>' : '') +
      '</div>' +
      '</div>' +
      '</div>' +
      '<div class="lookup-body">' + bodyHtml + '</div>' +
      actionsHtml +
      '<p class="lookup-note">' + esc(noteText) + '</p>' +
      '</div></div>';
  }

  function paintLookupModal() {
    if (!lookupRoot) return;
    if (!state.lookup.modal) {
      lookupRoot.innerHTML = '';
      document.body.classList.remove('lookup-open');
      return;
    }
    lookupRoot.innerHTML = renderLookupModal();
  }

  /* ------------------------------------------------------------------
     News item & News tab
     ------------------------------------------------------------------ */
  function formatSourceName(item) {
    const source = item.source || '未标注';
    const site = item.source_site;
    if (!site || site === '其他财经媒体' || site === source || source.indexOf(site) >= 0 || site.indexOf(source) >= 0) return source;
    return source + '（' + site + '）';
  }

  function renderNewsItem(item, opts) {
    const options = opts || {};
    const originalUrl = safeUrl(item.url || item.pdf_url);
    const pageUrl = safeUrl(item.source_page_url || item.url || item.pdf_url);
    const sourceHome = safeUrl(item.source_home || '');
    const pagesDiffer = pageUrl !== originalUrl && pageUrl !== '#';
    const isPdf = /\.pdf(?:$|[?#])/i.test(String(item.url || item.pdf_url || '')) || (item.pdf_url && item.pdf_url === item.url);
    const stockNames = options.showStock ? (item._allStocks && item._allStocks.length ? item._allStocks : (item.stock_name ? [item.stock_name] : [])) : [];
    const stockChip = stockNames.map(function (n) { return '<span class="chip chip-stock">' + esc(n) + '</span>'; }).join('');
    const catChip = '<span class="chip chip-cat">' + esc(item.category_label || CATEGORY_LABELS[item.category] || '资讯') + '</span>';
    const bias = item.bias ? chipBias(item.bias, item.bias_label) : '';
    const gov = item.source_type === 'government' ? '<span class="chip chip-gov">政府/监管来源</span>' : '';
    const competitor = item.competitor ? '<span class="chip chip-soft">对手：' + esc(item.competitor) + '</span>' : '';
    const stale = item.is_stale ? '<span class="stale-mark">沿用上次成功数据</span>' : '';
    const pdf = item.pdf_url && item.pdf_url !== item.url
      ? '<a class="pdf-link" href="' + safeUrl(item.pdf_url) + '" target="_blank" rel="noopener noreferrer">PDF 公告 ↗</a>'
      : '';
    const snippet = item.snippet ? '<p class="news-snippet">' + esc(truncateText(item.snippet, 180)) + '</p>' : '';
    const sourceLabel = formatSourceName(item);
    const links = [];
    const originalLabel = isPdf ? '公告 PDF ↗' : '查看原文 ↗';
    links.push('<a href="' + originalUrl + '" target="_blank" rel="noopener noreferrer">' + originalLabel + '</a>');
    if (pagesDiffer) {
      links.push('<a href="' + pageUrl + '" target="_blank" rel="noopener noreferrer">' + (isPdf ? '公告页面 ↗' : '查看页面 ↗') + '</a>');
    }
    if (item.source_site !== '其他财经媒体' && sourceHome !== '#' && sourceHome !== pageUrl && sourceHome !== originalUrl) {
      links.push('<a href="' + sourceHome + '" target="_blank" rel="noopener noreferrer">来源网站 ↗</a>');
    }
    return '<article class="news-item">' +
      '<div class="news-top">' + stockChip + catChip + bias + gov + competitor + stale + '</div>' +
      '<a class="news-title" href="' + pageUrl + '" target="_blank" rel="noopener noreferrer">' + esc(item.title || '未命名资讯') + '</a>' +
      snippet +
      '<div class="news-meta">' +
      '<span class="news-source">来源：' + esc(sourceLabel) + '</span>' +
      '<span>' + esc(fmtPublished(item)) + '</span>' +
      links.join('') + pdf +
      '</div>' +
      '</article>';
  }

  function collectAllItems() {
    const all = [];
    ((state.data && state.data.stocks) || []).forEach(function (s) {
      (s.items || []).forEach(function (item) {
        all.push(Object.assign({}, item, { stock_symbol: s.symbol, stock_name: s.name }));
      });
    });
    all.sort(function (a, b) {
      const ta = Number(a.published_ts) || Date.parse(a.published_at) || 0;
      const tb = Number(b.published_ts) || Date.parse(b.published_at) || 0;
      return tb - ta;
    });
    return all;
  }

  function dedupeNewsItems(items) {
    // When viewing "all stocks", the same policy/industry story can be tagged to
    // several holdings. Show it once, but keep every related stock name visible.
    const seen = {};
    const result = [];
    items.forEach(function (item) {
      const key = item.canonical_url || item.url || item.title;
      const existing = seen[key];
      if (existing) {
        if (item.stock_name) {
          if (!existing._allStocks) existing._allStocks = existing.stock_name ? [existing.stock_name] : [];
          if (existing._allStocks.indexOf(item.stock_name) === -1) existing._allStocks.push(item.stock_name);
        }
        return;
      }
      const copy = Object.assign({}, item);
      copy._allStocks = copy.stock_name ? [copy.stock_name] : [];
      seen[key] = copy;
      result.push(copy);
    });
    return result;
  }

  function renderNews() {
    // 股票是基础范围；分类只决定列表展示，不参与来源/分类计数，避免点分类后其他数字变 0。
    const baseNewsItems = dedupeNewsItems(collectAllItems().filter(function (i) {
      return NEWS_CATEGORY_ORDER.includes(i.category);
    }));
    const stocks = (state.data && state.data.stocks) || [];
    if (state.newsStock !== 'all' && !stocks.some(function (s) { return String(s.symbol) === String(state.newsStock); })) {
      state.newsStock = 'all';
    }
    const stockScoped = baseNewsItems.filter(function (i) {
      return state.newsStock === 'all' || String(i.stock_symbol) === String(state.newsStock);
    });
    const stockNewsCounts = { all: baseNewsItems.length };
    baseNewsItems.forEach(function (i) {
      const sym = String(i.stock_symbol || '');
      if (sym) stockNewsCounts[sym] = (stockNewsCounts[sym] || 0) + 1;
    });

    // First-level source filter: 监管·证券官方 / 证券权威媒体 / 快讯·综合财经 / 上市公司官网.
    const groupCounts = {};
    stockScoped.forEach(function (i) {
      const g = i.source_group || 'fast';
      groupCounts[g] = (groupCounts[g] || 0) + 1;
    });
    let activeGroup = state.newsSourceGroup && state.newsSourceGroup !== 'all' ? state.newsSourceGroup : 'all';
    if (activeGroup !== 'all' && !groupCounts[activeGroup]) activeGroup = 'all';
    state.newsSourceGroup = activeGroup;
    const groupFiltered = activeGroup === 'all' ? stockScoped : stockScoped.filter(function (i) { return (i.source_group || 'fast') === activeGroup; });

    // Second-level source filter: concrete websites inside the selected group.
    const siteCounts = {};
    groupFiltered.forEach(function (i) {
      const site = i.source_site || i.source || '其他财经媒体';
      siteCounts[site] = (siteCounts[site] || 0) + 1;
    });
    let activeSite = state.newsSourceSite && state.newsSourceSite !== 'all' ? state.newsSourceSite : 'all';
    if (activeGroup === 'all' || (activeSite !== 'all' && !siteCounts[activeSite])) activeSite = 'all';
    state.newsSourceSite = activeSite;
    const sourceFiltered = activeSite === 'all' ? groupFiltered : groupFiltered.filter(function (i) {
      return (i.source_site || i.source || '其他财经媒体') === activeSite;
    });

    // 分类计数基于“股票 + 来源”筛选后的结果，不受当前选中分类影响。
    const counts = {};
    NEWS_CATEGORY_ORDER.forEach(function (cat) {
      counts[cat] = sourceFiltered.filter(function (i) { return i.category === cat; }).length;
    });
    const categoryFiltered = state.newsCategory === 'all' ? sourceFiltered : sourceFiltered.filter(function (i) {
      return i.category === state.newsCategory;
    });
    // 倾向筛选：按规则识别出的利好 / 利空 / 待观察 / 中性再筛一层，方便直接只看利空。
    const biasCounts = { all: categoryFiltered.length, positive: 0, negative: 0, watch: 0, neutral: 0 };
    categoryFiltered.forEach(function (i) {
      const b = ['positive', 'negative', 'watch', 'neutral'].includes(i.bias) ? i.bias : 'neutral';
      biasCounts[b] += 1;
    });
    if (state.newsBias && !['all', 'positive', 'negative', 'watch', 'neutral'].includes(state.newsBias)) {
      state.newsBias = 'all';
    }
    const activeBias = state.newsBias || 'all';
    const biasFiltered = activeBias === 'all' ? categoryFiltered : categoryFiltered.filter(function (i) {
      const b = ['positive', 'negative', 'watch', 'neutral'].includes(i.bias) ? i.bias : 'neutral';
      return b === activeBias;
    });
    const shown = biasFiltered.slice(0, state.newsLimit);
    const biasOptions = [['all', '全部倾向'], ['negative', '潜在利空'], ['positive', '潜在利好'], ['watch', '待观察'], ['neutral', '中性']];
    const biasChips = biasOptions.map(function (pair) {
      const value = pair[0];
      return '<button type="button" class="filter-chip bias-chip' + (activeBias === value ? ' is-active' : '') + '" data-action="news-bias" data-value="' + value + '">' + pair[1] + '（' + (biasCounts[value] || 0) + '）</button>';
    }).join('');
    const catChips = ['all'].concat(NEWS_CATEGORY_ORDER).map(function (cat) {
      const label = cat === 'all' ? '全部（' + sourceFiltered.length + '）' : (CATEGORY_LABELS[cat] || cat) + '（' + (counts[cat] || 0) + '）';
      return '<button type="button" class="filter-chip ' + (state.newsCategory === cat ? 'is-active' : '') + '" data-action="news-cat" data-value="' + cat + '">' + esc(label) + '</button>';
    }).join('');
    const selectedStock = stocks.find(function (s) { return String(s.symbol) === String(state.newsStock); }) || null;
    const selectedStockName = selectedStock ? selectedStock.name : '全部自选股';
    const selectedStockTone = selectedStock ? (isHolding(selectedStock) ? 'is-holding' : 'is-tracking') : 'is-all';
    const pickerOptions = [{ value: 'all', name: '全部自选股', code: 'ALL', count: stockNewsCounts.all || 0, tone: 'is-all' }].concat(stocks.map(function (s) {
      return {
        value: s.symbol,
        name: s.name,
        code: s.symbol,
        count: stockNewsCounts[String(s.symbol)] || 0,
        tone: isHolding(s) ? 'is-holding' : 'is-tracking',
      };
    })).map(function (o) {
      const active = String(state.newsStock) === String(o.value);
      return '<button type="button" class="stock-picker-option' + (active ? ' is-active' : '') + '" role="option" aria-selected="' + (active ? 'true' : 'false') + '" data-action="news-stock-pick" data-value="' + esc(o.value) + '">' +
        '<span class="stock-picker-option-main"><span class="stock-picker-dot ' + o.tone + '"></span><span class="stock-picker-option-name">' + esc(o.name) + '</span></span>' +
        '<span class="stock-picker-option-meta"><span class="stock-picker-option-code">' + esc(o.code) + '</span><span class="stock-picker-option-count">' + o.count + '</span></span>' +
        '<svg class="stock-picker-check" width="14" height="14" viewBox="0 0 16 16" fill="none" aria-hidden="true"><path d="M3.2 8.3l3.2 3.2 6.4-6.6" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"/></svg>' +
        '</button>';
    }).join('');
    const stockPickerHtml = '<div class="stock-picker">' +
      '<button type="button" class="stock-picker-trigger" data-action="news-stock-toggle" aria-haspopup="listbox" aria-expanded="false" aria-controls="news-stock-menu">' +
      '<span class="stock-picker-eyebrow">只看股票</span>' +
      '<span class="stock-picker-current"><span class="stock-picker-dot ' + selectedStockTone + '"></span><span class="stock-picker-current-text">' + esc(selectedStockName) + '</span></span>' +
      '<span class="stock-picker-caret" aria-hidden="true"><svg viewBox="0 0 12 8" width="11" height="8" fill="none"><path d="M1.2 1.6L6 6.4l4.8-4.8" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"/></svg></span>' +
      '</button>' +
      '<div class="stock-picker-menu" id="news-stock-menu" role="listbox" aria-label="只看股票" hidden>' +
      '<div class="stock-picker-menu-head"><span>自选股</span><span>代码 · 资讯数</span><span></span></div>' +
      '<div class="stock-picker-options">' + pickerOptions + '</div>' +
      '</div>' +
      '</div>';

    const groupLabelMap = {};
    stockScoped.forEach(function (i) { if (i.source_group) groupLabelMap[i.source_group] = i.source_group_label || SOURCE_GROUP_LABELS[i.source_group] || i.source_group; });
    const groupChips = ['<button type="button" class="filter-chip source-group-chip ' + (activeGroup === 'all' ? 'is-active' : '') + '" data-action="news-source-group" data-value="all">全部来源（' + stockScoped.length + '）</button>'];
    SOURCE_GROUP_ORDER.forEach(function (g) {
      if (!groupCounts[g]) return;
      groupChips.push('<button type="button" class="filter-chip source-group-chip ' + (activeGroup === g ? 'is-active' : '') + '" data-action="news-source-group" data-value="' + esc(g) + '">' +
        esc(groupLabelMap[g] || SOURCE_GROUP_LABELS[g] || g) + '（' + groupCounts[g] + '）</button>');
    });
    let siteRow = '';
    if (activeGroup === 'all') {
      siteRow = '<div class="source-filter-row is-sub is-hint">' +
        '<div class="source-filter-label"><b>二级筛选</b><span>具体网站</span></div>' +
        '<p class="source-filter-hint">先点上面的一级来源，再选具体网站，例如“监管·证券官方”→“巨潮资讯网”。</p>' +
        '</div>';
    } else {
      const siteChips = ['<button type="button" class="filter-chip source-site-chip ' + (activeSite === 'all' ? 'is-active' : '') + '" data-action="news-source-site" data-value="all">全部网站（' + groupFiltered.length + '）</button>'];
      Object.keys(siteCounts).sort(function (a, b) { return (siteCounts[b] - siteCounts[a]) || a.localeCompare(b, 'zh'); }).forEach(function (site) {
        siteChips.push('<button type="button" class="filter-chip source-site-chip ' + (activeSite === site ? 'is-active' : '') + '" data-action="news-source-site" data-value="' + esc(site) + '">' + esc(site) + '（' + siteCounts[site] + '）</button>');
      });
      siteRow = '<div class="source-filter-row is-sub">' +
        '<div class="source-filter-label"><b>二级筛选</b><span>具体网站</span></div>' +
        '<div class="chips-row source-chips">' + siteChips.join('') + '</div>' +
        '</div>';
    }
    const activeFilterText = activeGroup === 'all'
      ? ''
      : ' 当前来源：' + (groupLabelMap[activeGroup] || SOURCE_GROUP_LABELS[activeGroup] || activeGroup) + (activeSite !== 'all' ? ' / ' + activeSite : ' / 全部网站') + '。';

    let listHtml = '';
    if (!categoryFiltered.length) {
      listHtml = '<div class="card empty" style="margin-top:16px"><strong>当前筛选下暂无资讯</strong>可以切换分类、股票、倾向，或换一个来源级别 / 具体网站看看。</div>';
    } else {
      const groups = [];
      const seenDates = {};
      shown.forEach(function (item) {
        const p = parseDateParts(item.published_at);
        const date = p ? p.date : '日期未标注';
        if (!seenDates[date]) {
          seenDates[date] = { date: date, items: [] };
          groups.push(seenDates[date]);
        }
        seenDates[date].items.push(item);
      });
      listHtml = groups.map(function (g) {
        return '<div class="date-divider">' + esc(g.date === '日期未标注' ? g.date : fmtFullDateCN(g.date)) + '</div>' +
          '<div class="card item-list-card">' + g.items.map(function (item) { return renderNewsItem(item, { showStock: true }); }).join('') + '</div>';
      }).join('');
      if (biasFiltered.length > shown.length) {
        listHtml += '<button type="button" class="load-more" data-action="news-more">显示更多（还有 ' + (biasFiltered.length - shown.length) + ' 条）</button>';
      }
    }

    return '<div class="tab-panel"><div class="wrap">' +
      statusBanner(state.data) +
      '<div class="tab-head"><h1>全部整理资讯</h1><p>按发布时间由新到旧汇总自选股的交易所公告、定期报告、公司官网新闻、监管与权威财经媒体报道，以及行业、政策与竞争对手动态。可先按“股票”和“来源级别”筛选，再点具体网站（如巨潮资讯网）做二级筛选；每条都附原文和来源网站链接，方便溯源核对。</p></div>' +
      '<div class="filter-bar">' +
      '<div class="chips-row" style="margin:0">' + catChips + '</div>' +
      stockPickerHtml +
      '</div>' +
      '<div class="card source-filter" role="group" aria-label="按来源级别与具体网站筛选">' +
      '<div class="source-filter-row">' +
      '<div class="source-filter-label"><b>一级筛选</b><span>来源级别</span></div>' +
      '<div class="chips-row source-chips">' + groupChips.join('') + '</div>' +
      '</div>' +
      siteRow +
      '<div class="source-filter-row is-bias">' +
      '<div class="source-filter-label"><b>倾向筛选</b><span>利好 / 利空</span></div>' +
      '<div class="chips-row source-chips">' + biasChips + '</div>' +
      '</div>' +
      '</div>' +
      '<p class="small muted" style="margin:10px 0 0">当前筛选共 ' + biasFiltered.length + ' 条，已展示 ' + shown.length + ' 条。' + esc(activeFilterText) + ' 红色为潜在利好、绿色为潜在利空（分析判断），灰色为中性事实。</p>' +
      listHtml +
      '</div></div>';
  }

  /* ------------------------------------------------------------------
     Industry tab
     ------------------------------------------------------------------ */
  function miniNewsItem(item, showStock) {
    const originalUrl = safeUrl(item.url || item.pdf_url);
    const url = safeUrl(item.source_page_url || item.url || item.pdf_url);
    const sourceHome = safeUrl(item.source_home || '');
    const stockChip = showStock && item.stock_name ? '<span class="chip chip-stock">' + esc(item.stock_name) + '</span>' : '';
    const gov = item.source_type === 'government' ? '<span class="chip chip-gov">政府/监管</span>' : '';
    const competitor = item.competitor ? '<span class="chip chip-soft">' + esc(item.competitor) + '</span>' : '';
    const bias = item.bias && item.bias !== 'neutral' ? chipBias(item.bias, item.bias_label) : '';
    const stale = item.is_stale ? '<span class="stale-mark">沿用上次成功数据</span>' : '';
    return '<div class="mini-news">' +
      '<a href="' + url + '" target="_blank" rel="noopener noreferrer">' + esc(item.title || '未命名资讯') + '</a>' +
      '<div class="mini-meta">' + stockChip + competitor + bias + gov + stale + '</div>' +
      (item.snippet ? '<p class="mini-snippet">' + esc(truncateText(item.snippet, 100)) + '</p>' : '') +
      '<div class="mini-meta"><span>' + esc(formatSourceName(item)) + ' · ' + esc(fmtPublished(item)) + '</span>' +
      (originalUrl !== url ? '<a href="' + originalUrl + '" target="_blank" rel="noopener noreferrer">原文 ↗</a><a href="' + url + '" target="_blank" rel="noopener noreferrer">页面 ↗</a>' : '<a href="' + originalUrl + '" target="_blank" rel="noopener noreferrer">原文 ↗</a>') +
      (item.source_site !== '其他财经媒体' && sourceHome !== '#' && sourceHome !== url && sourceHome !== originalUrl ? '<a href="' + sourceHome + '" target="_blank" rel="noopener noreferrer">来源网站 ↗</a>' : '') + '</div>' +
      '</div>';
  }

  function renderIndustryColumn(title, items, emptyText, showStock) {
    const list = items || [];
    return '<div class="industry-col"><h4>' + esc(title) + '<span class="col-count">' + list.length + ' 条</span></h4>' +
      (list.length ? list.map(function (item) { return miniNewsItem(item, showStock); }).join('') : '<p class="col-empty">' + esc(emptyText) + '</p>') +
      '</div>';
  }

  function renderIndustry() {
    const groups = (state.data && state.data.industry_groups) || [];
    if (!groups.length) {
      return '<div class="tab-panel"><div class="wrap">' + statusBanner(state.data) +
        '<div class="tab-head"><h1>行业动态</h1><p>行业新闻、政策变化与竞争对手动态。</p></div>' +
        '<div class="card empty"><strong>暂无行业动态</strong>本次未获取到行业分组数据，请查看历史日报或稍后再试。</div></div></div>';
    }
    let group = groups.find(function (g) { return g.key === state.industryGroup; });
    if (!group) {
      group = groups[0];
      state.industryGroup = group.key;
    }
    const chips = groups.map(function (g) {
      return '<button type="button" class="group-chip ' + (g.key === group.key ? 'is-active' : '') + '" data-action="industry-group" data-value="' + esc(g.key) + '">' + esc(g.name) + '</button>';
    }).join('');
    const stockChips = (group.stocks || []).map(function (s) {
      return '<span class="chip chip-stock">' + esc(s.name) + ' · ' + esc(s.industry || s.symbol) + '</span>';
    }).join('');
    const profile = (group.stocks || []).map(function (s) { return s.profile; }).filter(Boolean)[0] || '';
    return '<div class="tab-panel"><div class="wrap">' +
      statusBanner(state.data) +
      '<div class="tab-head"><h1>行业动态</h1><p>按行业分组整理自选股相关的行业报道、政策变化与竞争对手动态。行业与政策信息用于理解经营环境；竞争对手动态仅作参照，不直接判定为本公司利好或利空。</p></div>' +
      '<div class="group-chips" role="tablist" aria-label="行业分组">' + chips + '</div>' +
      '<div class="card group-card">' +
      '<div class="group-head"><h2 class="group-title">' + esc(group.name) + '</h2><div class="group-stocks">' + stockChips + '</div></div>' +
      (profile ? '<p class="group-profile">' + esc(profile) + '</p>' : '') +
      '<div class="industry-columns">' +
      renderIndustryColumn('行业动态', group.news, '本次未采集到该行业的动态。', true) +
      renderIndustryColumn('政策动态', group.policies, '本次未采集到相关政策动态。', true) +
      renderIndustryColumn('竞争对手动态', group.competitors, '本次未搜索到相关竞争对手动态。', false) +
      '</div>' +
      '<p class="disclaimer-text">说明：行业、政策与竞争对手资讯来自公开搜索并按关键词筛选，可能不完整；点开原文可核对上下文。政策类信息请以政府或监管部门正式文件为准。</p>' +
      '</div></div></div>';
  }

  /* ------------------------------------------------------------------
     History tab
     ------------------------------------------------------------------ */
  function renderHistoryReport(snapshot) {
    const o = snapshot.overview || {};
    const stats = o.stats || {};
    const run = snapshot.run || {};
    const ds = o.daily_summary || {};
    return '<div class="history-report">' +
      '<div class="card report-top">' +
      '<div class="report-top-row"><div><h2 class="report-date">' + esc((snapshot.report_date_label || fmtFullDateCN(snapshot.report_date)) + ' · ' + (snapshot.slot || run.slot || '')) + '</h2>' +
      '<p class="report-sub">生成时间：' + esc(snapshot.generated_label || '—') + '（北京时间） · 数据状态：' + esc(runStatusText(run.status)) + '</p></div>' +
      (run.status === 'partial' ? '<span class="chip chip-watch">部分数据源未更新</span>' : '') +
      '</div>' +
      '<div class="report-stats">' +
      '<span class="chip chip-soft">自选股 ' + esc(String(stats.watch_count != null ? stats.watch_count : (snapshot.stocks || []).length)) + ' 只</span>' +
      '<span class="chip chip-soft">资讯 ' + esc(String(stats.total_items != null ? stats.total_items : 0)) + ' 条</span>' +
      '<span class="chip chip-positive">潜在利好线索 ' + esc(String(stats.positive_factors != null ? stats.positive_factors : 0)) + '</span>' +
      '<span class="chip chip-negative">潜在利空线索 ' + esc(String(stats.negative_factors != null ? stats.negative_factors : 0)) + '</span>' +
      '<span class="chip chip-watch">关注事件 ' + esc(String(stats.events != null ? stats.events : 0)) + '</span>' +
      '</div></div>' +
      renderIndicesSection(snapshot.indices) +
      renderBulletsSection(ds.bullets, '当日重要资讯摘要', 'Archived Brief') +
      renderFactorsSection(o) +
      renderEventsSection(o.events, '当日值得持续关注的重要事件', 'Archived Watch') +
      '<div class="card data-notes"><p class="disclaimer-text" style="border-top:0;padding-top:0;margin-top:0">' + esc(snapshot.disclaimer || '本网站仅整理公开信息，不构成投资建议。') + '</p></div>' +
      '</div>';
  }

  function loadHistory(date) {
    if (!date || state.historyCache[date]) {
      render();
      return;
    }
    if (state.historyLoading) return;
    state.historyLoading = true;
    state.historyError = null;
    render();
    const url = 'data/history/' + encodeURIComponent(date) + '.json?ts=' + Date.now();
    fetch(url, { cache: 'no-store' })
      .then(function (res) {
        if (!res.ok) throw new Error('HTTP ' + res.status);
        return res.json();
      })
      .then(function (json) {
        if (!json || !json.overview) throw new Error('bad data');
        state.historyCache[date] = json;
      })
      .catch(function () {
        state.historyError = '该日日报暂时无法读取，请稍后重试。';
      })
      .then(function () {
        state.historyLoading = false;
        if (state.tab === 'history' && state.historyDate === date) render();
      });
  }

  function renderHistory() {
    const entries = ((state.historyIndex && state.historyIndex.entries) || []).slice().sort(function (a, b) {
      return String(b.date).localeCompare(String(a.date));
    });
    if (!entries.length) {
      return '<div class="tab-panel"><div class="wrap">' + statusBanner(state.data) +
        '<div class="tab-head"><h1>历史每日资讯报告</h1><p>每天 08:00 和 18:00 的更新会按日期归档；同一天下午的更新覆盖当天上午版本，保留当天最新一版。</p></div>' +
        '<div class="card empty"><strong>暂无历史日报</strong>首次自动更新成功后，这里会自动按日期保存并展示历史报告。</div></div></div>';
    }
    let date = state.historyDate;
    if (!date || !entries.some(function (e) { return e.date === date; })) {
      date = entries[0].date;
      state.historyDate = date;
    }
    const listHtml = entries.map(function (e) {
      return '<button type="button" class="history-btn ' + (e.date === date ? 'is-active' : '') + '" data-action="history-select" data-date="' + esc(e.date) + '">' +
        '<span class="history-date">' + esc(fmtFullDateCN(e.date)) + '</span>' +
        '<span class="history-meta">' + esc(e.slot || '') + ' · 更新时间 ' + esc(e.generated_label || '—') + '</span>' +
        '<span class="history-headline">' + esc(truncateText(e.headline || '点击查看当日报告', 32)) + '</span>' +
        '</button>';
    }).join('');
    let detailHtml;
    if (state.historyCache[date]) {
      detailHtml = renderHistoryReport(state.historyCache[date]);
    } else if (state.historyError) {
      detailHtml = '<div class="card empty"><strong>日报读取失败</strong>' + esc(state.historyError) +
        '<div style="margin-top:14px"><button type="button" class="load-more" data-action="history-retry">重新读取</button></div></div>';
    } else {
      if (!state.historyLoading) {
        window.setTimeout(function () { loadHistory(date); }, 0);
      }
      detailHtml = '<div class="card loading-box" style="margin:10px auto"><div class="loading-ring" aria-hidden="true"></div><p>正在读取 ' + esc(fmtFullDateCN(date)) + ' 的日报…</p></div>';
    }
    return '<div class="tab-panel"><div class="wrap">' +
      statusBanner(state.data) +
      '<div class="tab-head"><h1>历史每日资讯报告</h1><p>每天 08:00 和 18:00 的更新会按日期归档；同一天下午的更新覆盖当天上午版本，保留当天最新一版。点击左侧日期可回看当天报告。</p></div>' +
      '<div class="history-layout">' +
      '<aside class="history-list" aria-label="历史日报列表">' + listHtml + '</aside>' +
      '<div id="history-detail" class="history-detail">' + detailHtml + '</div>' +
      '</div></div></div>';
  }

  /* ------------------------------------------------------------------
     Render & navigation
     ------------------------------------------------------------------ */
  function syncTabs() {
    document.querySelectorAll('.tab-btn').forEach(function (btn) {
      const active = btn.dataset.tab === state.tab;
      btn.classList.toggle('is-active', active);
      btn.setAttribute('aria-selected', active ? 'true' : 'false');
    });
  }

  function render() {
    if (!state.data) return;
    const prevTab = state.lastRenderedTab;
    const prevStock = state.lastRenderedStock;
    syncTabs();
    updateHeader();
    let html;
    if (state.tab === 'stocks') html = renderStocks();
    else if (state.tab === 'news') html = renderNews();
    else if (state.tab === 'industry') html = renderIndustry();
    else if (state.tab === 'history') html = renderHistory();
    else html = renderOverview();
    appEl.innerHTML = html;
    if (prevTab && prevTab !== state.tab) {
      const panel = appEl.querySelector('.tab-panel');
      if (panel) panel.classList.add('is-tab-enter');
    }
    state.lastRenderedTab = state.tab;
    if (state.tab === 'stocks') {
      const detail = document.getElementById('stock-detail');
      if (detail && prevStock && state.selectedStock && prevStock !== state.selectedStock) {
        detail.classList.add('is-stock-enter');
      }
      state.lastRenderedStock = state.selectedStock || '';
    }
    if (state.tab === 'stocks' && (state.lookup.suggestions.length || state.lookup.suggestionState !== 'idle')) {
      paintLookupSuggestions();
    }
  }

  function switchTab(tab, opts) {
    const target = TABS.includes(tab) ? tab : 'overview';
    if (state.lookup.modal) closeLookupModal();
    if (target !== 'stocks') clearLookupSuggestions();
    state.tab = target;
    if (!(opts && opts.keepHash)) {
      try { window.history.replaceState(null, '', '#' + target); } catch (err) { /* ignore */ }
    }
    syncTabs();
    render();
    if (!(opts && opts.keepScroll)) window.scrollTo({ top: 0, behavior: 'auto' });
  }

  function applyFont(size) {
    const allowed = ['normal', 'large', 'xlarge'];
    const value = allowed.includes(size) ? size : 'large';
    document.documentElement.setAttribute('data-font', value);
    try { window.localStorage.setItem(FONT_KEY, value); } catch (err) { /* ignore */ }
    document.querySelectorAll('.font-btn').forEach(function (btn) {
      btn.classList.toggle('is-active', btn.dataset.fontSize === value);
    });
  }

  function initFont() {
    let saved = 'large';
    try { saved = window.localStorage.getItem(FONT_KEY) || 'large'; } catch (err) { /* ignore */ }
    applyFont(saved);
  }

  function showFatal(message) {
    updateHeaderText('数据加载失败');
    headerUpdate.classList.add('is-failed');
    appEl.innerHTML = '<div class="wrap"><div class="fatal-box" style="margin:36px auto">' +
      '<h1>数据暂时无法加载</h1><p>' + esc(message || '未能读取 data/latest.json，请稍后重试。') + '</p>' +
      '<p class="small muted">本站不使用虚构数据；若自动更新失败，会保留并展示最近一次成功报告。请检查网络后重试。</p>' +
      '<button type="button" class="load-more" data-action="reload">重新加载</button></div></div>';
  }

  function updateHeaderText(text) {
    if (headerUpdateText) headerUpdateText.textContent = text;
  }

  /* ------------------------------------------------------------------
     Event handling
     ------------------------------------------------------------------ */
  function stickyOffset() {
    const header = document.querySelector('.site-header');
    const nav = document.querySelector('.tabs-nav');
    const bottom = Math.max(
      header ? header.getBoundingClientRect().bottom : 0,
      nav ? nav.getBoundingClientRect().bottom : 0
    );
    return bottom + 16;
  }

  function closeNewsStockPicker(picker) {
    if (!picker) return;
    picker.classList.remove('is-open');
    const trigger = picker.querySelector('.stock-picker-trigger');
    if (trigger) trigger.setAttribute('aria-expanded', 'false');
    const menu = picker.querySelector('.stock-picker-menu');
    if (menu) menu.hidden = true;
  }

  function onDocumentClick(event) {
    if (!event.target || typeof event.target.closest !== 'function') return;
    const insideOpenPicker = event.target.closest('.stock-picker.is-open');
    document.querySelectorAll('.stock-picker.is-open').forEach(function (picker) {
      if (picker !== insideOpenPicker) closeNewsStockPicker(picker);
    });
    if (!event.target.closest('.stock-lookup') && (state.lookup.suggestions.length || state.lookup.suggestionState !== 'idle')) {
      clearLookupSuggestions();
    }
    const tabBtn = event.target.closest('.tab-btn[data-tab]');
    if (tabBtn) {
      switchTab(tabBtn.dataset.tab);
      return;
    }
    const fontBtn = event.target.closest('.font-btn[data-font-size]');
    if (fontBtn) {
      applyFont(fontBtn.dataset.fontSize);
      return;
    }
    const target = event.target.closest('[data-action]');
    if (!target) return;
    const action = target.dataset.action;
    if (action === 'go-tab') {
      switchTab(target.dataset.tabTarget || 'overview');
    } else if (action === 'open-stocks-role') {
      const role = target.dataset.role || 'all';
      state.roleFilter = (role === 'holding' || role === 'tracking') ? role : 'all';
      const allStocks = (state.data && state.data.stocks) || [];
      const scoped = allStocks.filter(function (s) {
        if (state.roleFilter === 'holding') return isHolding(s);
        if (state.roleFilter === 'tracking') return !isHolding(s);
        return true;
      });
      state.selectedStock = scoped.length ? scoped[0].symbol : null;
      state.stockFilter = 'all';
      switchTab('stocks');
    } else if (action === 'open-news-all') {
      state.newsCategory = 'all';
      state.newsStock = 'all';
      state.newsSourceGroup = 'all';
      state.newsSourceSite = 'all';
      state.newsBias = 'all';
      state.newsLimit = NEWS_PAGE_SIZE;
      switchTab('news');
    } else if (action === 'scroll-to') {
      const targetId = target.dataset.targetId || '';
      let el = document.getElementById(targetId);
      if (targetId === 'factors' && window.matchMedia('(max-width: 980px)').matches && target.dataset.flashId) {
        // On narrow screens the positive and negative columns are stacked: jump directly to the chosen one.
        el = document.getElementById(target.dataset.flashId) || el;
      }
      const flashEl = document.getElementById(target.dataset.flashId || targetId) || el;
      if (el) {
        const top = el.getBoundingClientRect().top + window.scrollY - stickyOffset();
        window.scrollTo({ top: Math.max(0, top), behavior: 'smooth' });
        if (flashEl) {
          flashEl.classList.remove('is-flash');
          void flashEl.offsetWidth;
          flashEl.classList.add('is-flash');
          window.setTimeout(function () { flashEl.classList.remove('is-flash'); }, 2200);
        }
      }
    } else if (action === 'stock-role') {
      state.roleFilter = target.dataset.role || 'all';
      const allStocks = (state.data && state.data.stocks) || [];
      const scoped = allStocks.filter(function (s) {
        if (state.roleFilter === 'holding') return isHolding(s);
        if (state.roleFilter === 'tracking') return !isHolding(s);
        return true;
      });
      state.selectedStock = scoped.length ? scoped[0].symbol : null;
      state.stockFilter = 'all';
      render();
      const layout = document.querySelector('.role-filter-row');
      if (layout) {
        const top = layout.getBoundingClientRect().top + window.scrollY - stickyOffset();
        window.scrollTo({ top: Math.max(0, top), behavior: 'auto' });
      }
    } else if (action === 'open-stock') {
      state.selectedStock = target.dataset.symbol;
      state.stockFilter = 'all';
      state.roleFilter = 'all';
      switchTab('stocks');
    } else if (action === 'select-stock') {
      state.selectedStock = target.dataset.symbol;
      state.stockFilter = 'all';
      render();
      const detail = document.getElementById('stock-detail');
      if (detail && window.innerWidth <= 900) {
        // Keep the newly selected stock detail visible without yanking the page on desktop.
        const top = detail.getBoundingClientRect().top + window.scrollY - 128;
        window.scrollTo({ top: Math.max(0, top), behavior: 'auto' });
      }
    } else if (action === 'stock-cat') {
      state.stockFilter = target.dataset.value || 'all';
      render();
    } else if (action === 'stock-lookup-submit') {
      submitLookupSearch();
    } else if (action === 'lookup-open-local') {
      const localIndex = Number(target.dataset.index);
      const candidate = state.localWatchlist[localIndex];
      if (candidate) openLookupModal(candidate);
    } else if (action === 'lookup-watch-add') {
      const modalState = state.lookup.modal;
      if (!modalState) return;
      const candidate = modalState.candidate;
      const serverStock = findServerStockForCandidate(candidate);
      if (serverStock) {
        state.hiddenSymbols = state.hiddenSymbols.filter(function (x) { return x !== String(serverStock.symbol); });
      } else if (findLocalWatchIndex(candidate) < 0) {
        state.localWatchlist.push(candidate);
      }
      saveWatchlistPrefs();
      if (state.tab === 'stocks') render();
      paintLookupModal();
    } else if (action === 'lookup-watch-remove') {
      const modalState = state.lookup.modal;
      if (!modalState) return;
      const candidate = modalState.candidate;
      const serverStock = findServerStockForCandidate(candidate);
      if (serverStock) {
        if (!isServerStockHidden(serverStock.symbol)) state.hiddenSymbols.push(String(serverStock.symbol));
      } else {
        state.localWatchlist = state.localWatchlist.filter(function (x) {
          return !(x.market === candidate.market && x.displayCode === candidate.displayCode);
        });
      }
      saveWatchlistPrefs();
      if (state.tab === 'stocks') render();
      paintLookupModal();
    } else if (action === 'watch-remove') {
      const symbol = target.dataset.symbol;
      if (symbol && !isServerStockHidden(symbol)) state.hiddenSymbols.push(String(symbol));
      saveWatchlistPrefs();
      render();
    } else if (action === 'watch-restore-all') {
      state.hiddenSymbols = [];
      saveWatchlistPrefs();
      render();
    } else if (action === 'lookup-pick') {
      const index = Number(target.dataset.index);
      const candidate = state.lookup.suggestions[index];
      if (candidate) pickLookupCandidate(candidate);
    } else if (action === 'lookup-close') {
      closeLookupModal();
    } else if (action === 'lookup-overlay') {
      if (event.target === target) closeLookupModal();
    } else if (action === 'lookup-retry') {
      const modalState = state.lookup.modal;
      if (modalState && modalState.candidate) openLookupModal(modalState.candidate);
    } else if (action === 'lookup-open-watched') {
      const symbol = target.dataset.symbol;
      closeLookupModal();
      if (symbol) {
        state.roleFilter = 'all';
        state.selectedStock = symbol;
        state.stockFilter = 'all';
        render();
        const detail = document.getElementById('stock-detail');
        if (detail) {
          const top = detail.getBoundingClientRect().top + window.scrollY - stickyOffset();
          window.scrollTo({ top: Math.max(0, top), behavior: 'smooth' });
        }
      }
    } else if (action === 'news-stock-toggle') {
      const picker = target.closest('.stock-picker');
      if (picker) {
        const willOpen = !picker.classList.contains('is-open');
        if (willOpen) {
          picker.classList.add('is-open');
          target.setAttribute('aria-expanded', 'true');
          const menu = picker.querySelector('.stock-picker-menu');
          if (menu) menu.hidden = false;
        } else {
          closeNewsStockPicker(picker);
        }
      }
    } else if (action === 'news-stock-pick') {
      const picker = target.closest('.stock-picker');
      if (picker) closeNewsStockPicker(picker);
      state.newsStock = target.dataset.value || 'all';
      state.newsLimit = NEWS_PAGE_SIZE;
      render();
    } else if (action === 'news-cat') {
      state.newsCategory = target.dataset.value || 'all';
      state.newsLimit = NEWS_PAGE_SIZE;
      render();
    } else if (action === 'news-bias') {
      state.newsBias = target.dataset.value || 'all';
      state.newsLimit = NEWS_PAGE_SIZE;
      render();
    } else if (action === 'news-source-group') {
      state.newsSourceGroup = target.dataset.value || 'all';
      state.newsSourceSite = 'all';
      state.newsLimit = NEWS_PAGE_SIZE;
      render();
    } else if (action === 'news-source-site') {
      state.newsSourceSite = target.dataset.value || 'all';
      state.newsLimit = NEWS_PAGE_SIZE;
      render();
    } else if (action === 'news-more') {
      state.newsLimit += NEWS_PAGE_SIZE;
      render();
    } else if (action === 'industry-group') {
      state.industryGroup = target.dataset.value;
      render();
    } else if (action === 'history-select') {
      state.historyDate = target.dataset.date;
      state.historyError = null;
      if (state.historyCache[state.historyDate]) {
        render();
      } else {
        loadHistory(state.historyDate);
      }
    } else if (action === 'history-retry') {
      const date = state.historyDate;
      state.historyError = null;
      state.historyLoading = false;
      loadHistory(date);
    } else if (action === 'reload') {
      window.location.reload();
    }
  }

  function onHashChange() {
    const tab = window.location.hash.replace('#', '');
    if (TABS.includes(tab) && tab !== state.tab && state.data) {
      if (state.lookup.modal) closeLookupModal();
      if (tab !== 'stocks') clearLookupSuggestions();
      state.tab = tab;
      syncTabs();
      render();
      window.scrollTo({ top: 0, behavior: 'auto' });
    }
  }

  function onDocumentInput(event) {
    if (event.target && event.target.id === 'stock-lookup-input') {
      onLookupInput(event.target.value);
    }
  }

  function onDocumentKeydown(event) {
    if (event.key === 'Escape') {
      if (state.lookup.modal) { closeLookupModal(); return; }
      const openPicker = document.querySelector('.stock-picker.is-open');
      if (openPicker) {
        const pickerTrigger = openPicker.querySelector('.stock-picker-trigger');
        closeNewsStockPicker(openPicker);
        if (pickerTrigger) pickerTrigger.focus();
        return;
      }
      if (state.lookup.suggestions.length || state.lookup.suggestionState !== 'idle') { clearLookupSuggestions(); return; }
    }
    if (event.key === 'Enter' && event.target && event.target.id === 'stock-lookup-input') {
      event.preventDefault();
      submitLookupSearch();
      return;
    }
    if ((event.key === 'ArrowDown' || event.key === 'ArrowUp') && event.target && event.target.closest && event.target.closest('.lookup-suggestion')) {
      const buttons = Array.prototype.slice.call(document.querySelectorAll('.lookup-suggestion'));
      const index = buttons.indexOf(event.target.closest('.lookup-suggestion'));
      if (index >= 0 && buttons.length) {
        event.preventDefault();
        const nextIndex = (index + (event.key === 'ArrowDown' ? 1 : -1) + buttons.length) % buttons.length;
        buttons[nextIndex].focus();
      }
    }
  }

  /* ------------------------------------------------------------------
     Boot
     ------------------------------------------------------------------ */
  async function loadIndexOnly() {
    try {
      const res = await fetch('data/index.json?ts=' + Date.now(), { cache: 'no-store' });
      if (!res.ok) return { entries: [] };
      const json = await res.json();
      return json && Array.isArray(json.entries) ? json : { entries: [] };
    } catch (err) {
      return { entries: [] };
    }
  }

  async function init() {
    initFont();
    loadWatchlistPrefs();
    document.addEventListener('click', onDocumentClick);
    document.addEventListener('input', onDocumentInput);
    document.addEventListener('keydown', onDocumentKeydown);
    window.addEventListener('hashchange', onHashChange);

    const initialHash = window.location.hash.replace('#', '');
    if (TABS.includes(initialHash)) state.tab = initialHash;
    syncTabs();

    try {
      const latestRes = await fetch('data/latest.json?ts=' + Date.now(), { cache: 'no-store' });
      if (!latestRes.ok) throw new Error('读取最新数据失败（HTTP ' + latestRes.status + '）');
      const data = await latestRes.json();
      if (!data || typeof data !== 'object' || !Array.isArray(data.stocks)) {
        throw new Error('数据格式不正确');
      }
      state.data = data;
      state.historyIndex = await loadIndexOnly();
      const firstStock = data.stocks[0];
      if (firstStock) state.selectedStock = firstStock.symbol;
      render();
    } catch (err) {
      showFatal(err && err.message ? err.message : '读取最新数据失败');
    }
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', init);
  } else {
    init();
  }
})();