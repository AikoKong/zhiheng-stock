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
    newsSourceGroup: 'all',
    newsSourceSite: 'all',
    newsLimit: NEWS_PAGE_SIZE,
    industryGroup: null,
    historyDate: null,
    historyLoading: false,
    historyError: null,
    historyCache: {},
  };

  const appEl = document.getElementById('app');
  const headerUpdate = document.getElementById('header-update');
  const headerUpdateText = document.getElementById('header-update-text');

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

  function priceChartSvg(history) {
    const rows = (history || []).filter(function (r) { return r && isNum(r.close) && r.date; }).slice(-60);
    if (rows.length < 2) {
      return '<div class="empty"><strong>暂无可用历史行情</strong>历史行情本次获取失败，且暂无缓存数据。</div>';
    }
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
      '<defs><linearGradient id="priceAreaFill" x1="0" y1="0" x2="0" y2="1">' +
      '<stop offset="0%" stop-color="' + color + '" stop-opacity="0.22"></stop>' +
      '<stop offset="100%" stop-color="' + color + '" stop-opacity="0.015"></stop>' +
      '</linearGradient></defs>' +
      grid +
      '<path d="' + area + '" fill="url(#priceAreaFill)"></path>' +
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
    return '<section class="section" id="factors">' +
      '<div class="section-head"><div><div class="section-kicker">Catalysts & Risks</div><h2 class="section-title">潜在利好与利空因素</h2></div>' +
      '<p class="section-note">规则化归纳，每条附判断依据；属于分析判断，不构成买卖指令</p></div>' +
      '<div class="two-col">' +
      '<div class="card factor-section" id="factors-positive"><div class="factor-head"><span class="factor-dot positive"></span><h3 class="factor-title positive">潜在利好因素</h3><span class="factor-count">展示 ' + Math.min(pos.length, 6) + ' / ' + pos.length + ' 条</span></div>' +
      '<p class="factor-sub">根据标题/摘要中的增持回购、分红、业绩增长、订单合作、政策支持等关键词识别。</p>' +
      factorItemsHtml(pos.slice(0, 6), 'positive', { showStock: true }) + '</div>' +
      '<div class="card factor-section" id="factors-negative"><div class="factor-head"><span class="factor-dot negative"></span><h3 class="factor-title negative">潜在利空因素</h3><span class="factor-count">展示 ' + Math.min(neg.length, 6) + ' / ' + neg.length + ' 条</span></div>' +
      '<p class="factor-sub">根据减持、业绩下滑、监管处罚、诉讼、停产、解禁质押等关键词识别。</p>' +
      factorItemsHtml(neg.slice(0, 6), 'negative', { showStock: true }) + '</div>' +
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
      staleChip(!!q.stale, '行情沿用上次成功数据') + staleChip(!!s.history_stale, '走势图沿用上次成功数据') +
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
    if (!allStocks.length) {
      return '<div class="tab-panel"><div class="wrap">' + statusBanner(state.data) +
        '<div class="card empty" style="margin-top:20px"><strong>还没有可展示的自选股</strong>请检查 config/stocks.json，并在数据更新成功后刷新页面。</div></div></div>';
    }
    const roleFilter = (state.roleFilter === 'holding' || state.roleFilter === 'tracking') ? state.roleFilter : 'all';
    state.roleFilter = roleFilter;
    const stocks = allStocks.filter(function (s) {
      if (roleFilter === 'holding') return isHolding(s);
      if (roleFilter === 'tracking') return !isHolding(s);
      return true;
    });
    const heldCount = allStocks.filter(isHolding).length;
    const trackingCount = allStocks.length - heldCount;
    const roleChips = [
      ['all', '全部', allStocks.length],
      ['holding', '持仓', heldCount],
      ['tracking', '择机跟踪', trackingCount]
    ].map(function (r) {
      return '<button type="button" class="filter-chip ' + (roleFilter === r[0] ? 'is-active' : '') + '" data-action="stock-role" data-role="' + r[0] + '" aria-pressed="' + (roleFilter === r[0] ? 'true' : 'false') + '">' + esc(r[1]) + '（' + r[2] + '）</button>';
    }).join('');
    let selected = stocks.find(function (s) { return s.symbol === state.selectedStock; });
    if (!selected) {
      selected = stocks[0];
      state.selectedStock = selected.symbol;
    }
    return '<div class="tab-panel"><div class="wrap">' +
      statusBanner(state.data) +
      '<div class="tab-head"><h1>持仓与跟踪股票</h1><p>默认持仓在前、择机跟踪在后；点下方按钮可只看“持仓”或“择机跟踪”，点左侧（手机上为上方横向列表）切换股票，每只包含最新行情、60 日走势、客观事实、规则分析、利好利空依据、全部资讯与官方渠道。</p></div>' +
      '<div class="chips-row role-filter-row" role="group" aria-label="按持仓或择机跟踪筛选">' + roleChips + '</div>' +
      '<div class="stock-layout">' +
      '<aside class="stock-nav" aria-label="自选股列表">' + stocks.map(function (s) { return stockNavButton(s, selected.symbol); }).join('') + '</aside>' +
      '<div class="stock-detail" id="stock-detail">' + renderStockDetail(selected) + '</div>' +
      '</div></div></div>';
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
    const allScoped = collectAllItems().filter(function (i) {
      if (!NEWS_CATEGORY_ORDER.includes(i.category)) return false;
      if (state.newsCategory !== 'all' && i.category !== state.newsCategory) return false;
      if (state.newsStock !== 'all' && String(i.stock_symbol) !== String(state.newsStock)) return false;
      return true;
    });
    const all = dedupeNewsItems(allScoped);
    const stocks = (state.data && state.data.stocks) || [];

    // First-level source filter: 监管·证券官方 / 证券权威媒体 / 快讯·综合财经 / 上市公司官网.
    const groupCounts = {};
    all.forEach(function (i) {
      const g = i.source_group || 'fast';
      groupCounts[g] = (groupCounts[g] || 0) + 1;
    });
    let activeGroup = state.newsSourceGroup && state.newsSourceGroup !== 'all' ? state.newsSourceGroup : 'all';
    if (activeGroup !== 'all' && !groupCounts[activeGroup]) activeGroup = 'all';
    state.newsSourceGroup = activeGroup;
    const groupFiltered = activeGroup === 'all' ? all : all.filter(function (i) { return (i.source_group || 'fast') === activeGroup; });

    // Second-level source filter: concrete websites inside the selected group.
    const siteCounts = {};
    groupFiltered.forEach(function (i) {
      const site = i.source_site || i.source || '其他财经媒体';
      siteCounts[site] = (siteCounts[site] || 0) + 1;
    });
    let activeSite = state.newsSourceSite && state.newsSourceSite !== 'all' ? state.newsSourceSite : 'all';
    if (activeGroup === 'all' || (activeSite !== 'all' && !siteCounts[activeSite])) activeSite = 'all';
    state.newsSourceSite = activeSite;
    const categoryFiltered = activeSite === 'all' ? groupFiltered : groupFiltered.filter(function (i) {
      return (i.source_site || i.source || '其他财经媒体') === activeSite;
    });

    const shown = categoryFiltered.slice(0, state.newsLimit);
    const counts = {};
    NEWS_CATEGORY_ORDER.forEach(function (cat) { counts[cat] = allScoped.filter(function (i) { return i.category === cat; }).length; });
    const catChips = ['all'].concat(NEWS_CATEGORY_ORDER).map(function (cat) {
      const label = cat === 'all' ? '全部（' + allScoped.length + '）' : (CATEGORY_LABELS[cat] || cat) + '（' + (counts[cat] || 0) + '）';
      return '<button type="button" class="filter-chip ' + (state.newsCategory === cat ? 'is-active' : '') + '" data-action="news-cat" data-value="' + cat + '">' + esc(label) + '</button>';
    }).join('');
    const stockOptions = '<option value="all">全部自选股</option>' + stocks.map(function (s) {
      return '<option value="' + esc(s.symbol) + '"' + (String(state.newsStock) === String(s.symbol) ? ' selected' : '') + '>' + esc(s.name) + '（' + esc(s.symbol) + '）</option>';
    }).join('');

    const groupLabelMap = {};
    all.forEach(function (i) { if (i.source_group) groupLabelMap[i.source_group] = i.source_group_label || SOURCE_GROUP_LABELS[i.source_group] || i.source_group; });
    const groupChips = ['<button type="button" class="filter-chip source-group-chip ' + (activeGroup === 'all' ? 'is-active' : '') + '" data-action="news-source-group" data-value="all">全部来源（' + all.length + '）</button>'];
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
      listHtml = '<div class="card empty" style="margin-top:16px"><strong>当前筛选下暂无资讯</strong>可以切换分类、股票，或换一个来源级别 / 具体网站看看。</div>';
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
      if (categoryFiltered.length > shown.length) {
        listHtml += '<button type="button" class="load-more" data-action="news-more">显示更多（还有 ' + (categoryFiltered.length - shown.length) + ' 条）</button>';
      }
    }

    return '<div class="tab-panel"><div class="wrap">' +
      statusBanner(state.data) +
      '<div class="tab-head"><h1>全部整理资讯</h1><p>按发布时间由新到旧汇总自选股的交易所公告、定期报告、公司官网新闻、监管与权威财经媒体报道，以及行业、政策与竞争对手动态。可先按“股票”和“来源级别”筛选，再点具体网站（如巨潮资讯网）做二级筛选；每条都附原文和来源网站链接，方便溯源核对。</p></div>' +
      '<div class="filter-bar">' +
      '<div class="chips-row" style="margin:0">' + catChips + '</div>' +
      '<label class="select-control" for="news-stock-select"><span>只看股票</span><select id="news-stock-select">' + stockOptions + '</select></label>' +
      '</div>' +
      '<div class="card source-filter" role="group" aria-label="按来源级别与具体网站筛选">' +
      '<div class="source-filter-row">' +
      '<div class="source-filter-label"><b>一级筛选</b><span>来源级别</span></div>' +
      '<div class="chips-row source-chips">' + groupChips.join('') + '</div>' +
      '</div>' +
      siteRow +
      '</div>' +
      '<p class="small muted" style="margin:10px 0 0">当前筛选共 ' + categoryFiltered.length + ' 条，已展示 ' + shown.length + ' 条。' + esc(activeFilterText) + ' 红色为潜在利好、绿色为潜在利空（分析判断），灰色为中性事实。</p>' +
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
    syncTabs();
    updateHeader();
    let html;
    if (state.tab === 'stocks') html = renderStocks();
    else if (state.tab === 'news') html = renderNews();
    else if (state.tab === 'industry') html = renderIndustry();
    else if (state.tab === 'history') html = renderHistory();
    else html = renderOverview();
    appEl.innerHTML = html;
  }

  function switchTab(tab, opts) {
    const target = TABS.includes(tab) ? tab : 'overview';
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

  function onDocumentClick(event) {
    if (!event.target || typeof event.target.closest !== 'function') return;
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
    } else if (action === 'news-cat') {
      state.newsCategory = target.dataset.value || 'all';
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

  function onDocumentChange(event) {
    if (event.target && event.target.id === 'news-stock-select') {
      state.newsStock = event.target.value || 'all';
      state.newsLimit = NEWS_PAGE_SIZE;
      render();
    }
  }

  function onHashChange() {
    const tab = window.location.hash.replace('#', '');
    if (TABS.includes(tab) && tab !== state.tab && state.data) {
      state.tab = tab;
      syncTabs();
      render();
      window.scrollTo({ top: 0, behavior: 'auto' });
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
    document.addEventListener('click', onDocumentClick);
    document.addEventListener('change', onDocumentChange);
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